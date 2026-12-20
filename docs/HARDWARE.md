# Hardware integration guide

Robot: Elegoo Smart Robot Car Kit V4.0 · Arduino UNO R3 · Elegoo SmartCar Shield V1.1 · ESP32-CAM.

> **Nothing in this file has been verified on your physical robot.** No photos,
> schematics or existing code were available in the project, and no board was
> connected while this was written. Every pin and behaviour below comes from
> Elegoo's published V4.0 reference material (recalled, not re-checked against
> your board) and must be confirmed with the procedures in §3–§5.

## 1. Status at a glance

| Item | Source of information | Status |
|---|---|---|
| MCU: ATmega328P @ 16 MHz, 2 KB RAM, 32 KB flash | Your description (UNO R3) | Known |
| Firmware compiles for `arduino:avr:uno` | arduino-cli 1.4.1, AVR core 1.8.7 | **Verified (compile only)** |
| Motor driver TB6612FNG on the shield | Elegoo V4.0 reference | **Unverified** |
| Motor pins STBY=D3, PWMA=D5, AIN1=D7, PWMB=D6, BIN1=D8 | Elegoo V4.0 reference | **Unverified** |
| Channel A = right side, B = left side; IN1 HIGH = forward | Elegoo V4.0 reference | **Unverified** |
| HC-SR04 ultrasonic: trig D13, echo D12 | Elegoo V4.0 reference | **Unverified** |
| Line sensors (ITR20001) on A2/A1/A0 (L/M/R) | Elegoo V4.0 reference | **Unverified**; polarity unknown |
| Battery divider on A3, ≈0.0405 V/count | Elegoo reference code (0.0375 × 1.08) | **Unverified**; calibrate |
| MPU-6050 IMU at I²C 0x68 | Elegoo V4.0 reference | Auto-detected at boot via `WHO_AM_I`. Some kit revisions may use a different IMU, which will simply report "not detected". |
| Pan servo D10, IR receiver D9, RGB LED D4, mode button D2 | Elegoo V4.0 reference | **Not used** by this firmware |
| ESP32-CAM board variant and camera sensor | none | **Unknown** |
| ESP32-CAM firmware and stream endpoint | Elegoo docs suggest `http://192.168.4.1:81/stream`, SoftAP | **Unverified** |
| ESP32 ↔ UNO serial link | Elegoo V4.0 design | **Unverified**, but see §4 |

## 2. Communication architecture (as implemented)

```
 ┌───────────────┐   USB serial, 115200 8N1    ┌────────────────────┐
 │ Desktop app   │ ◄─────────────────────────► │ Arduino UNO        │ ── motors, sensors
 │ (Electron)    │   Rover Link v1             │ firmware/uno_ctrl  │
 │               │                             └────────────────────┘
 │               │   Wi-Fi, HTTP MJPEG          ┌────────────────────┐
 │               │ ◄─────────────────────────── │ ESP32-CAM          │ (existing firmware,
 └───────────────┘   (receive only)            │                    │  not modified)
                                               └────────────────────┘
```

* **Motor control and telemetry:** USB serial to the UNO only. The app does
  **not** send control commands over Wi-Fi.
* **Video:** read-only HTTP from the ESP32-CAM, completely separate from control.
* The UNO has no Wi-Fi. Wireless control would need the ESP32 to act as a
  serial bridge, which needs ESP32 firmware that forwards Rover Link frames
  verbatim. That is **not implemented** (see "Next steps" in the README).

## 3. Verifying the motor pin map (required before any motion)

The firmware ships with `MOTOR_PINMAP_VERIFIED 0`
(`firmware/uno_controller/config.h`). In that state:

* motor pins are **never configured as outputs**. They stay high-impedance; the
  TB6612FNG's inputs have internal pull-downs, so the driver stays in standby,
* the firmware refuses `arm` (`err` code `mot`), and the app shows "Motor pin map
  not verified",
* everything else (telemetry, e-stop, protocol, sensors) works, so you can test the
  link safely first.

To verify, **with the battery switched off and USB unplugged**:

1. **Identify the driver chip.** Look for a 24-pin SSOP chip marked `TB6612FNG`
   (or `6612`) on the shield. If it is a different chip (e.g. DRV8835), **stop**:
   the pin logic in `motors.cpp` assumes a TB6612 with an inverter generating
   AIN2/BIN2, and must be rewritten for another driver.
2. **Confirm the pin mapping.** Use Elegoo's published SmartCar Shield V1.1
   schematic or continuity-test with a multimeter from the UNO header pins to
   the driver pins:
   | UNO pin | TB6612 pin |
   |---|---|
   | D3 | STBY (pin 19) |
   | D5 | PWMA (pin 23) |
   | D7 | AIN1 (pin 21), plus AIN2 through an inverter |
   | D6 | PWMB (pin 15) |
   | D8 | BIN1 (pin 17), plus BIN2 through an inverter |
   If any differ, edit `config.h` to match **what you measured**.
3. Make sure nothing else on the shield is wired to D3/D5/D6/D7/D8.
4. Set `#define MOTOR_PINMAP_VERIFIED 1`, compile and upload (see
   `firmware/README.md`).
5. Do the first motion tests per `docs/COMMISSIONING.md`, **wheels off the
   ground**, and set `MOTOR_SWAP_SIDES` / `MOTOR_INVERT_LEFT` /
   `MOTOR_INVERT_RIGHT` if a side spins the wrong way.

## 4. Serial port sharing with the ESP32-CAM

The UNO has **one** hardware UART (D0/D1), shared between the USB chip and the
shield's camera port. In the Elegoo design the ESP32-CAM talks to the UNO over
these same pins. Consequences:

* While the ESP32 is connected and transmitting, its output collides with the
  USB-serial data. You'll see malformed-frame counters rise, handshakes fail
  ("No valid response from the controller"), or uploads fail.
* **For USB control:** disconnect the ESP32's serial link. Elegoo shields
  reportedly have a slide switch for this ("upload" position), or you can unplug
  the camera's 4-pin serial cable while leaving its power connected.
  **Verify** which option your shield has.
* The Rover Link checksum makes collisions safe (corrupted frames are rejected
  and never cause motion) but not reliable.
* The stock Elegoo ESP32 firmware sends `{Heartbeat}` frames on that UART. The
  Rover firmware rejects them as malformed. They are harmless but show up in the counters.

## 5. Sensor verification checklist

| Sensor | How to verify (app → Telemetry) | Unblocks |
|---|---|---|
| Battery divider | Compare the reading to a multimeter at the battery terminals, then use Settings → Telemetry → Calibrate | Trustworthy low-battery warnings |
| Ultrasonic | Hold a flat board at 20 / 50 / 100 cm in front of the sensor; readings should track within a few cm. Confirm the sensor faces **forward** (the pan servo is not driven). | Collision guard |
| Line sensors | Record L/M/R raw values over plain floor and over black tape. Note which direction means "line". | Line following (not implemented) |
| IMU | "Detected" in Diagnostics; yaw rate ≈ 0 at rest and has the right sign when rotated by hand | Heading-based features (not implemented) |

## 6. Power, brownouts and electrical protection

* Motor start-up current can drag the supply down and **reset the UNO**
  (brownout). The app detects controller restarts (uptime reset, `evt boot`),
  logs them as CRITICAL, and leaves the robot DISARMED with defaults re-applied.
  If you see restarts when driving, check battery charge, wiring, and lower
  `rampPctPerSec` (Settings → Driving).
* Power the motors from the battery pack only, never from USB.
* `MAX_PWM` in `config.h` caps motor voltage: `V_motor ≈ V_battery × MAX_PWM / 255`.
  The TT gear motors in these kits are typically rated around 3–6 V. With a
  ~7.4–8.4 V pack, consider `MAX_PWM 180` if the motors run hot. This is
  unverified for your motors.
* **The app is not a physical emergency stop.** Keep the robot's battery switch
  within reach. Consider adding an inline, latching, mushroom-head e-stop switch
  in the battery lead for anything beyond bench testing.

## 7. ESP32-CAM

The camera firmware was not available, so it was **not modified and no ESP32
firmware is provided**. In particular, no camera pin map was guessed: the
ESP32-CAM board variant has to be confirmed first. To integrate the existing camera:

1. Power the robot. If the stock firmware is running, a Wi-Fi network named
   something like `ELEGOO-xxxx` should appear (unverified).
2. Join that network from the computer. The computer then loses its normal
   internet connection on that adapter, which is unrelated to USB control.
3. In the app: Settings → Camera → "Elegoo default" (or enter the real URL),
   choose MJPEG, Save, then Camera → Connect.
4. The app only shows "Live" after it has received real JPEG frames. If the
   endpoint serves single images, it says so and suggests Snapshot mode.

Things to determine and record: board variant (AI-Thinker / WROVER / other),
sensor (OV2640?), SSID/password, IP, port, stream path, and whether
authentication is required (the app does not support authenticated streams).
