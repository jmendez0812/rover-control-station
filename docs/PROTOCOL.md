# Rover Link Protocol — version 1

Single source of truth for communication between the desktop app and the
Arduino UNO controller firmware. Implementations:

| Side | File |
|---|---|
| Desktop (TypeScript) | `src/shared/protocol/` |
| UNO firmware (C++) | `firmware/uno_controller/protocol.cpp`, `uno_controller.ino` |
| Simulator (TypeScript twin of the firmware) | `src/main/sim/virtualFirmware.ts` |
| Conformance vectors | `src/shared/protocol/vectors.ts` |

If you change anything here, update all four and bump `PROTOCOL_VERSION`.

## 1. Framing

```
<payload>*<CS>\n
```

* `payload` — one **flat** JSON object (no nested objects or arrays), printable
  ASCII only (0x20–0x7E). Values are integers or short strings.
* `CS` — two **uppercase** hex digits: XOR of every byte of `payload`.
* Terminated by `\n` (`\r` before it is tolerated and ignored).
* Max payload length: **host → robot 96 bytes**, **robot → host 220 bytes**.
  Longer lines are discarded whole (the receiver resynchronises on the next `\n`).

Why not plain NDJSON: the UNO has 2 KB of RAM and the same UART may be shared
with the ESP32-CAM. The checksum rejects corrupted digits (for example `30`
becoming `70`) that would otherwise still parse as valid JSON and produce
unintended motion. The flat-object restriction lets the firmware parse
without a JSON library.

Lines that do not start with `{` or fail the checksum are counted as malformed
and ignored. They never cause motion.

## 2. Common fields

| Field | Type | Meaning |
|---|---|---|
| `t` | string | Message type (required on every message) |
| `s` | int 0–65535 | Host sequence number, wraps. Echoed in `ack`/`err`/`pong`. |

## 3. Host → robot

| `t` | Fields | Effect | Reply |
|---|---|---|---|
| `hi` | `s` | Handshake request | `hello` |
| `png` | `s` | Heartbeat / latency probe. Refreshes link timer. | `pong` |
| `arm` | `s` | DISARMED → ARMED. Refused if e-stop latched or motor pin map unverified. | `ack` / `err` |
| `dis` | `s` | Motors to 0, ARMED → DISARMED | `ack` |
| `drv` | `s`, `l`, `r` | Set left/right motor command, **percent −100…100** of the firmware PWM cap. Only accepted when ARMED. | none (see `tel.ls`); `err` if rejected (rate-limited) |
| `stp` | `s` | Normal stop: motors to 0, state unchanged | `ack` |
| `est` | `s` | **Emergency stop**: motors to 0, driver STBY low, state → ESTOP (latched) | `ack` |
| `clr` | `s` | Clear e-stop latch: ESTOP → DISARMED (never directly to ARMED) | `ack` / `err` |
| `cfg` | `s`, `k`, `v` | Set a runtime parameter (table below) | `ack` / `err` |
| `scn` | `s` | Radar sweep: pan the ultrasonic servo (pin 10) 150°→30° in 15° steps. Only from standstill; motors are held at 0 for the whole sweep (~4 s), whatever `drv` says. | `ack`, then `sc` points; `err state` if moving or already scanning |

### `cfg` keys

| `k` | Range | Default | Meaning |
|---|---|---|---|
| `wd` | 100–1000 ms | 300 | Command watchdog. Cannot be disabled. |
| `gd` | 0, or 5–100 cm | 0 | Collision guard distance. 0 = off. |
| `mx` | 0–`MAX_MOTOR_PCT` | `MAX_MOTOR_PCT` | Runtime motor cap (can only lower the compile-time cap) |
| `tp` | 50–1000 ms | 100 | Telemetry period |
| `as` | 0–1 | 0 | Gyro straight assist. When `l == r != 0`, holds the heading captured at the start of the straight segment: `l += c`, `r −= c`, `c = clamp(err × 1.5, ±15)`, err = heading − target (°). Disengages (event `astrip`, `f` bit4) past 30° until the next straight segment. Off at boot. |

## 4. Robot → host

### `hello`
Sent at boot and in response to `hi`.

| Field | Meaning |
|---|---|
| `pv` | Protocol version (must equal host `PROTOCOL_VERSION`) |
| `fw` | Firmware version string |
| `hw` | Hardware profile id, e.g. `uno-tb6612` |
| `mot` | 1 if the motor pin map has been confirmed (`MOTOR_PINMAP_VERIFIED`), else 0. When 0, arming is refused and motor outputs stay disabled. |
| `imu` | 1 if an MPU-6050 answered `WHO_AM_I` at boot |
| `wd`, `mx`, `tp`, `gd` | Current runtime parameters |

### `tel` (every `tp` ms)

| Field | Unit | Source | Notes |
|---|---|---|---|
| `ms` | ms | `millis()` | Controller uptime. A decrease means the controller restarted. |
| `st` | `D`/`A`/`E` | state machine | DISARMED / ARMED / ESTOP |
| `l`, `r` | % −100…100 | firmware | Motor command **currently applied** to the driver (after guard/cap/watchdog). Not measured wheel speed. |
| `ls` | int | firmware | Sequence number of the last accepted `drv` |
| `vb` | ADC counts 0–1023 | A3 | Raw battery divider reading. The host converts it with a user-calibrated scale. |
| `us` | cm, −1 = invalid | HC-SR04 | Forward ultrasonic distance; −1 if there's no echo or a timeout |
| `la`, `lm`, `lr` | ADC counts 0–1023 | A2/A1/A0 | Raw line-sensor outputs (left/middle/right). Polarity is unverified. |
| `gz`, `ax`, `ay`, `az` | raw LSB | MPU-6050 | Present only when `imu=1`. ±250 °/s → 131 LSB/(°/s); ±2 g → 16384 LSB/g |
| `hd` | ° −180…180 | MPU-6050 Z gyro, integrated | Heading since power-on, counter-clockwise positive. Bias learned while stationary; drifts slowly, relative only. Present while the gyro reads OK. |
| `f` | bitmask | firmware | bit0 watchdog tripped since last tel, bit1 guard blocking, bit2 RX overflow, bit3 malformed frame since last tel, bit4 straight assist tripped since last tel |
| `bad` | count | firmware | Total malformed frames received (wraps at 65535) |
| `wdc` | count | firmware | Total watchdog trips |

### `ack`
`{"t":"ack","s":<seq>,"c":"<type acknowledged>"}`

### `err`
`{"t":"err","s":<seq or -1>,"c":"<type>","e":"<code>"}`

| `e` | Meaning |
|---|---|
| `frame` | Bad checksum, oversized line, or unparseable payload (`s` = −1) |
| `type` | Unknown message type |
| `field` | Missing or mistyped required field |
| `range` | Value out of range |
| `armed` | Command needs ARMED state |
| `estop` | Refused because the e-stop is latched |
| `mot` | Motor pin map not verified; motion disabled in firmware |
| `state` | Not valid in the current state (for example `arm` while ARMED) |

### `pong`
`{"t":"pong","s":<seq>,"ms":<uptime>}`

### `sc` (radar point)
`{"t":"sc","a":<servo deg>,"d":<cm or -1>}`: `a` 90 = straight ahead, 150 = 60° left, 30 = 60° right.
`d` −1 = no echo. `{"t":"sc","a":-1,"d":-1}` marks the end of the sweep (sensor facing forward again;
the stale side-facing reading has been discarded so it cannot feed the collision guard).

### `evt`
`{"t":"evt","e":"<code>"}`: `boot`, `wd` (command watchdog stopped motors),
`link` (link timeout → disarmed), `guard` (collision guard engaged),
`astrip` (straight assist gave up: heading error > 30°).

## 5. Timing and safety rules

| Rule | Value | Enforced by |
|---|---|---|
| Host sends `drv` while armed | every 50 ms (20 Hz), including zeros | host drive loop |
| Command watchdog | `wd` (default 300 ms). No valid `drv` within `wd` → motors 0 | **firmware** |
| Link timeout | 1000 ms with no valid frame of any kind → motors 0, ARMED → DISARMED | **firmware** |
| Heartbeat | `png` every 250 ms | host |
| Host telemetry stale | > 1000 ms with no `tel` → link DEGRADED | host |
| Host link lost | > 2500 ms with no valid frame → reconnect | host |
| Boot state | DISARMED, motors 0, driver STBY low | **firmware** |
| E-stop latch | survives link loss; cleared only by `clr` or power cycle | **firmware** |
| `clr` result | DISARMED; a separate `arm` is required | **firmware** |

## 6. Compatibility

* The host refuses to connect unless `hello.pv == PROTOCOL_VERSION`.
* Unknown **robot → host** fields are ignored. Unknown **types** are logged
  and ignored.
* Unknown **host → robot** types get `err`/`type` and never cause motion.
