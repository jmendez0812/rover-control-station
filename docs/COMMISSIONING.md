# Safety & commissioning checklist

Work through the stages in order. Do not skip ahead to wheels-on-the-ground
driving. Stop and investigate whenever something doesn't match.

## Stage 0: Before you start

- [ ] Clear, flat test area away from stairs, edges, people and pets.
- [ ] Robot's battery switch identified and reachable at all times.
- [ ] Battery charged. You know its nominal voltage.
- [ ] **Power off** (battery switch off, USB unplugged) for any wiring change.
- [ ] A small stand or box that lifts all four wheels clear of the surface.

## Stage 1: Link only (no motion possible)

Firmware as shipped (`MOTOR_PINMAP_VERIFIED 0`).

- [ ] ESP32 serial link isolated from the UNO UART (docs/HARDWARE.md §4).
- [ ] `npm run firmware:upload -- COMx` succeeds.
- [ ] App: Settings → Connection → USB serial, select the port, baud 115200, Save.
- [ ] Connect. The status bar shows **Connected** only after the handshake. Diagnostics shows `uno-tb6612`, protocol v1, *Motor pin map: NOT verified*.
- [ ] Telemetry streams (~10 Hz), latency under ~50 ms, malformed counters stay at 0.
- [ ] Unplug USB while connected: the app reports *Link lost*, tries a bounded reconnect, and ends in *Error* or reconnects when you plug back in.
- [ ] Optional automated check: `ROBOT_PORT=COMx npm run test:hardware` (never arms; all tests pass).

## Stage 2: Sensors (still no motion)

- [ ] Battery reading calibrated against a multimeter (Settings → Telemetry).
- [ ] Ultrasonic tracks a board at 20 / 50 / 100 cm. Sensor faces forward.
- [ ] Line sensor raw values recorded over floor and tape.
- [ ] IMU detected (or noted as absent).

## Stage 3: Motor pin map

- [ ] Pin map verified against the driver per docs/HARDWARE.md §3.
- [ ] `MOTOR_PINMAP_VERIFIED 1`. Consider lowering `MAX_PWM` for the first test.
- [ ] Re-uploaded. Diagnostics shows *Motor pin map: verified (flag set)*.

## Stage 4: Wheels in the air

Robot **on the stand, wheels off the ground**. Settings → Driving: ceiling ≤ 30 %, starting speed 15–20 %.

- [ ] Arm (hold the button). The state shows **ARMED**.
- [ ] Tap **W**: both sides turn forward. If a side runs backwards, set `MOTOR_INVERT_LEFT/RIGHT`. If A/D steer the wrong way, set `MOTOR_SWAP_SIDES`. Re-upload and repeat.
- [ ] Release W: wheels stop immediately.
- [ ] Hold W, then click another application (window loses focus): wheels stop.
- [ ] Hold W, then press **Space** (e-stop): wheels stop, status reads *E-stop acknowledged*, W does nothing, *Hold to arm* is disabled.
- [ ] Reset the e-stop via the dialog. The robot returns to DISARMED and does not move until re-armed.
- [ ] Hold W, then **unplug USB**: wheels stop within about 0.3 s (firmware watchdog) and the controller disarms (1 s link timeout). Plug back in: it does **not** start moving.
- [ ] Hold W, then press the battery switch: confirm it removes motor power.
- [ ] Gamepad (if used): stick centre gives no motion; the configured e-stop button latches the e-stop; unplugging the gamepad while driving stops.
- [ ] If the controller restarts under load (CRITICAL "Controller restarted"), fix the power supply before continuing.

## Stage 5: On the ground, low speed

- [ ] Ceiling ≤ 30 %, open area, hand near the battery switch.
- [ ] Short forward and reverse runs; turns in place both ways.
- [ ] Collision guard on (Drive screen): approach a wall slowly. Forward motion is blocked at the set distance, and reverse still works.
- [ ] Only then raise the ceiling gradually.

## Ongoing rules

- Never rely on the app alone to stop the robot. The battery switch is the real e-stop.
- After any firmware change, repeat Stage 4.
- Simulator results are **not** evidence that the hardware behaves the same.
