# Firmware

## `uno_controller/`: Arduino UNO R3 controller (Rover Link v1)

| File | Purpose |
|---|---|
| `config.h` | **All** pins, safety flags and limits. The only file you should need to edit. |
| `protocol.h/.cpp` | Checksummed flat-JSON frame parser and streaming writer (no JSON library) |
| `motors.h/.cpp` | TB6612FNG driver. Compiled to no-ops while `MOTOR_PINMAP_VERIFIED` is 0. |
| `sensors.h/.cpp` | Non-blocking ultrasonic (pin-change interrupt), MPU-6050 probe/read |
| `uno_controller.ino` | State machine, command watchdog, link timeout, e-stop latch, telemetry |

Resource use (verified with arduino-cli 1.4.1, AVR core 1.8.7):
29 % flash, 44 % RAM as shipped; 31 % flash, 44 % RAM with motors enabled.

### Compile

```bash
npm run firmware:compile
```

or directly:

```bash
arduino-cli compile --fqbn arduino:avr:uno --warnings all firmware/uno_controller
```

The script finds `arduino-cli` on PATH, in `$ARDUINO_CLI`, or bundled with
Arduino IDE 2 (`%LOCALAPPDATA%\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe`).
In the Arduino IDE you can also open `uno_controller/uno_controller.ino` and pick
*Arduino Uno*.

### Upload

1. Robot on a stand, wheels off the ground.
2. Close the Rover app and any Serial Monitor.
3. Disconnect the ESP32-CAM serial link (docs/HARDWARE.md §4).
4. Find the port: `arduino-cli board list` (or Device Manager → Ports).
5. Run:

```bash
npm run firmware:upload -- COM5
```

### Safety-relevant configuration

| Setting | Default | Notes |
|---|---|---|
| `MOTOR_PINMAP_VERIFIED` | 0 | Motion disabled until you verify the pin map (docs/HARDWARE.md §3) |
| `MAX_PWM` | 255 | Absolute output ceiling |
| `DEFAULT_WATCHDOG_MS` | 300 | Runtime range 100–1000 ms. Cannot be disabled. |
| `LINK_TIMEOUT_MS` | 1000 | No valid frame → motors off + disarm |
| `ENABLE_AVR_WDT` | 0 | Hardware watchdog that resets the MCU if `loop()` hangs. Enable once you've confirmed your board runs Optiboot (genuine/Elegoo UNO R3 normally does); old bootloaders can reset-loop. |

### What was not verified

* Upload and behaviour on real hardware: no board was connected during development.
* The C++ state machine was checked by review and by an identical TypeScript
  twin (`src/main/sim/virtualFirmware.ts`) that has unit tests. Run
  `ROBOT_PORT=COMx npm run test:hardware` against a real board to check the C++
  itself. It never arms the motors.

## ESP32-CAM

`esp32_bridge/` is the Wi-Fi bridge firmware: TCP relay to the UNO, camera stream,
and auto-detection of the camera and UART pins. It compiles but has not yet been
flashed. Flashing needs a 3.3 V USB-serial adapter, because the camera board has no
USB port. See `esp32_bridge/README.md`.

`motor_probe/` is the time-limited motor pin test used to verify the motor wiring
(wheels off the ground only).
