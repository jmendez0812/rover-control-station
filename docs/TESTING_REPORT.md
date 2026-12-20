# Testing report

Environment: Windows 11 Pro 10.0.26200 · Node 24.14.1 · npm 11.11 · Electron 45.0.0 ·
arduino-cli 1.4.1 with arduino:avr 1.8.7. **No robot hardware was connected.**

## Commands run and results (final run)

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 (TypeScript 6.0, strict; main, preload, shared, renderer) |
| `npm run lint` | exit 0, 0 problems |
| `npm test` | **10 files, 173 tests passed** |
| `npm run test:hardware` (no `ROBOT_PORT`) | 7 tests **skipped**: needs a real controller |
| `npm run firmware:compile` | exit 0, no warnings (`--warnings all`); 9,422 B flash (29 %), 903 B RAM (44 %) |
| Firmware compile with `MOTOR_PINMAP_VERIFIED 1`, `ENABLE_AVR_WDT 1`, `MOTOR_SWAP_SIDES 1` (scratch copy) | exit 0; 10,142 B flash (31 %), 910 B RAM (44 %) |
| `npm run build` | exit 0 (main, preload, renderer bundles) |
| `npm run smoke` (real Electron app vs simulator, real key events) | 13 screens captured, **4/4 end-to-end checks passed**, 0 renderer console errors |
| `npm run package:win` | exit 0 → `release/Rover-Control-Station-Setup-0.1.0.exe` (unsigned NSIS, ~130 MB) |
| Packaged runtime check: `serialport` loaded via `ELECTRON_RUN_AS_NODE` from `app.asar` | OK under Electron 45.0.0 (only the win32-x64 prebuild shipped) |
| Packaged GUI launch (`release/win-unpacked`) | Window "Rover Control Station" opened; main process logged startup |

## What the automated tests cover

| Area | File | Highlights |
|---|---|---|
| Protocol codec | `tests/unit/protocol.test.ts` | Checksum, framing, all decode failure classes, corrupted-digit rejection, conformance vectors (literal bytes), strict firmware-parser port (whitespace, dupes, lengths, floats, escapes), line framer overflow and resync |
| Drive math | `tests/unit/drive.test.ts` | Opposing-key cancellation, mixing limits, NaN/∞/huge inputs cannot exceed the ceiling, slew limiter never ramps stops |
| Settings | `tests/unit/settings.test.ts` | Conservative defaults, corrupt file → defaults plus backup, per-section reset, strict patch validation, camera-URL validation |
| Event log | `tests/unit/eventLog.test.ts` | Bounded ring, throttling, secret scrubbing, CSV escaping, rotation |
| Firmware state machine (TS twin) | `tests/unit/virtualFirmware.test.ts` | Boot disarmed, arm required, `mot` refusal, cap, range rejection, command watchdog, link-timeout disarm, no resume after timeout, e-stop latch, clr → DISARMED, collision guard, malformed rate limiting, hung-MCU model |
| Renderer input | `tests/unit/driveInput.test.ts` | Change-only sends, keepalive cadence, arbitration (not summing), releaseAll |
| Session (integration) | `tests/integration/session.test.ts` | Connected only after handshake, no double connect, degraded/recovery, malformed burst, unplug → bounded reconnect, frozen controller detection, give-up after N attempts with no stray timers, restart detection and cfg re-push, protocol mismatch, handshake timeout, timer cleanup |
| Drive safety (integration) | `tests/integration/driveSafety.test.ts` | No motion while disarmed; speed ceiling; normal stop; renderer-hang timeout; focus loss; e-stop latch, retry under latency, unreachable, wrong confirmation, reset needs released inputs; latch re-asserted after reboot; e-stop during arming; firmware-level stop when host commands stop; re-arm required after reconnect; never claims an unacknowledged e-stop |
| Camera (integration, real sockets) | `tests/integration/camera.test.ts` | Fragmented MJPEG reassembly, measured fps, stall detection, wrong content type hint, HTTP errors with bounded retry, auth refused, unreachable host, unbounded-frame memory guard, stop() closes cleanly, snapshot mode, non-JPEG rejection |
| Composition (integration) | `tests/integration/appController.test.ts` | Telemetry labelled `simulation`, cfg pushed (mx/gd), full arm→drive→e-stop→reset, disconnect leaves controller disarmed, serial without port, settings persistence, never moving on launch, simulated camera gating, fault injection refused outside sim, log export, dispose clears all timers |

## Bugs found by testing and fixed

1. **False "controller restarted" CRITICAL on every connect.** The UNO resets
   on port open and sends `hello` then `evt boot`. The trailing boot event was
   treated as an unexpected restart. Fixed: the post-handshake boot event is
   expected, and a bare `hello` is never treated as a restart.
2. **Ack race.** `request()` registered the pending-ack entry after writing, so a
   synchronous reply was lost. Fixed: registration happens before any byte is written.
3. **Spurious "telemetry stale" after every reconnect** (timestamps carried over
   from the previous link). Fixed: freshness resets per connection.
4. **Keyboard driving broken on the Drive screen.** The keyboard effect
   depended on the settings object, which changes with every snapshot (~20/s),
   so its cleanup released held keys. The robot stopped (failing safe) while W
   was held. Found from a telemetry chart in the smoke screenshots. Fixed with
   refs. The smoke check fails on the old code (0 moving samples / 13
   interruptions) and passes on the fix (13 / 0).
5. UI: an `.estop` class collision collapsed the arm box; the camera canvas
   wasn't letterboxed; the status bar clipped the e-stop chip at minimum width;
   the telemetry age could show negative values.

## Not tested (requires hardware or tools not available)

* Anything on the physical robot: motor directions, watchdog stop on real
  motors, sensor readings, brownout behaviour, ESP32-CAM stream.
* The C++ firmware's runtime behaviour. It is compiled, and its logic mirrors
  the tested TypeScript twin. Run on a board:
  `ROBOT_PORT=COM5 npm run test:hardware` (never arms the motors).
* Gamepad input with a physical controller (logic is unit tested; device untested).
* Code signing of the installer (no certificate). Windows SmartScreen will warn.
* Camera end-to-end latency (not measured; frame rate and bandwidth are).
