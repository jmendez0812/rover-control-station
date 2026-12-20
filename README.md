# Rover Control Station

Windows desktop ground station for an Arduino UNO–based Elegoo Smart Robot Car
V4.0: manual driving, live camera, telemetry, diagnostics and safety controls.
Electron + React + TypeScript, with matching UNO firmware.

> **Completion level:** the application, protocol, simulator and firmware are
> implemented and tested **in simulation**; the firmware **compiles**. Nothing
> has been run on the physical robot yet. Motion is disabled in the firmware
> until you verify the motor pin map (docs/HARDWARE.md §3).

## Quick start

```bash
npm install
npm run dev
```

Electron 45 downloads its binary on first use. If `npm run dev` reports a
missing Electron binary, run `node node_modules/electron/install.js` once.

Try it without hardware: **Settings → Connection → Simulator → Save**, then
**Connect**. Optionally set **Settings → Camera → Simulated feed** and connect the camera.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development mode with hot reload |
| `npm run typecheck` | TypeScript (main, preload, shared, renderer) |
| `npm run lint` | ESLint |
| `npm test` | Unit and integration tests (simulator, real local sockets) |
| `npm run test:hardware` | Conformance tests against a real controller. Set `ROBOT_PORT=COM5` first. Never arms. |
| `npm run build` | Typecheck + production bundles in `out/` |
| `npm run smoke` | Launches the built app against the simulator, presses real keys, saves screenshots and a report to `smoke-output/` |
| `npm run package:win` | Windows installer → `release/Rover-Control-Station-Setup-<ver>.exe` (unsigned) |
| `npm run firmware:compile` | Compile the UNO firmware (arduino-cli) |
| `npm run firmware:upload -- COM5` | Compile and upload the UNO firmware |
| `npm run icons` | Regenerate `resources/icon.png` and `icon.ico` |

PowerShell users: set the port first with `$env:ROBOT_PORT='COM5'`, then run
`npm run test:hardware`.

## First time with the real robot

Read **docs/COMMISSIONING.md** and follow it in order. In short:

1. Isolate the ESP32-CAM from the UNO serial pins (docs/HARDWARE.md §4).
2. `npm run firmware:upload -- COMx`, then connect over USB serial in the app. Motion
   stays disabled; check link, telemetry and sensors.
3. Verify the motor pin map, set `MOTOR_PINMAP_VERIFIED 1`, re-upload.
4. First motion tests **with the wheels off the ground**.

## Feature status

| Feature | Status |
|---|---|
| Connection lifecycle, handshake, heartbeat, freshness, bounded reconnect | Implemented, tested in simulation |
| USB serial transport | Implemented; serialport verified to load in the packaged app; **not yet tested with the robot** |
| Rover Link v1 protocol (checksummed, versioned) | Implemented on both sides; conformance vectors tested; C++ side compile-verified only |
| Manual driving: keyboard (rebindable), on-screen pad, gamepad | Implemented, tested in simulation (gamepad logic only; no physical pad tested) |
| Arming, speed ceiling, ramp, release/focus-loss/stale-input stop | Implemented, tested in simulation |
| Emergency stop latch, retry-until-ack, deliberate reset | Implemented, tested in simulation |
| Firmware command watchdog, link timeout, boot disarmed | Implemented in C++ (compiled) and simulator (tested); **not verified on hardware** |
| Motor output | **Blocked by missing hardware information**: disabled until the pin map is verified |
| Camera (MJPEG / snapshot), status, fps, fullscreen, mirror/rotate | Implemented, tested against a local MJPEG server; **ESP32 endpoint unverified** |
| Telemetry: battery (estimated), ultrasonic, line (raw), IMU, latency | Implemented, tested in simulation; sensors **unverified** |
| Collision guard (firmware-enforced) | Implemented, tested in simulation; **not verified on hardware** |
| Diagnostics, event log, JSON/CSV export, copy diagnostics | Implemented, tested |
| Settings with validation, corrupt-file recovery | Implemented, tested |
| Simulator with fault injection | Implemented, tested |
| Line following, obstacle avoidance, playback, waypoints | **Not implemented** (shown in the UI as blocked or unavailable, with reasons) |
| Wireless (Wi-Fi) robot control | **Not implemented**: needs ESP32 bridge firmware |
| Windows installer | Built (unsigned); packaged app launch verified |

## Documentation

* `docs/ENGINEERING_ASSESSMENT.md`: baseline and risks
* `docs/ARCHITECTURE.md`: modules and how they interact
* `docs/PROTOCOL.md`: wire protocol (single source of truth)
* `docs/HARDWARE.md`: confirmed vs unverified hardware, verification procedures
* `docs/COMMISSIONING.md`: safety and commissioning checklist
* `docs/TESTING_REPORT.md`: commands run, results, bugs found
* `firmware/README.md`: compile and upload

## Keyboard

| Key | Action |
|---|---|
| W A S D / arrows | Drive (Drive screen only; release stops) |
| X | Stop |
| `-` / `=` | Speed −5 / +5 % |
| **Space** | **Emergency stop** (any screen, except while typing in a text field) |
| Ctrl+1…7 | Switch screens |

Because Space is reserved for the emergency stop, use **Enter** to activate a
focused button from the keyboard.

## Known limitations

* No physical-hardware verification of anything (see the table above).
* E-stop "acknowledged" means the firmware latched it. There is no sensor that
  confirms the wheels stopped, and the UI says so.
* Battery is an uncalibrated estimate until you calibrate it; no percentage is shown.
* Distance and "speed" are not physical speeds; there are no wheel encoders.
* The camera feed latency is not measured. Authenticated camera streams are not supported.
* The ESP32-CAM and the USB link cannot share the UNO UART at the same time.
* Installer is unsigned (SmartScreen warning). "Dashboard layout" customisation
  and command recording/replay are not implemented.

## Screenshots (simulator)

![Dashboard](docs/screenshots/dashboard.png)
![Drive](docs/screenshots/drive.png)
![E-stop latched](docs/screenshots/estop-latched.png)
