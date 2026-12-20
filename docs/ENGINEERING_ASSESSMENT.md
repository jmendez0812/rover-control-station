# Engineering assessment (baseline, 2026-10-26)

## 1. What existed
The project folder was **empty**: no source code, photos, schematics or
firmware. On the machine: Node 24.14.1, npm 11.11, Arduino IDE 2 with bundled
arduino-cli 1.4.1 and the AVR core 1.8.7. No ESP32 core, no host C/C++
compiler. No serial devices were attached.

## 2. What worked / was verified
Only the toolchain. No hardware behaviour could be observed.

## 3. Incomplete / broken
Everything had to be built from scratch.

## 4. Hardware: known vs unverified
See `docs/HARDWARE.md` §1. In short: the MCU type is known. Motor driver,
pin map, sensors, ESP32-CAM variant, firmware and endpoint are all unverified
vendor-reference assumptions.

## 5. Recommended architecture
Electron + React + TypeScript + Vite (electron-vite). Safety-critical logic in
the main process. Typed transport abstraction with a firmware-twin simulator. A
new UNO firmware with a compact, checksummed, versioned protocol, watchdogs,
arming and an e-stop latch. Camera read-only over HTTP, separate from control.
Details: `docs/ARCHITECTURE.md`.

## 6. Plan and major risks

| Risk | Mitigation |
|---|---|
| Wrong motor pin map drives unexpected pins or motion | Firmware compiles motor code out until `MOTOR_PINMAP_VERIFIED` is set after a documented check; arming refused; app shows the state |
| ESP32 shares the UNO UART | Documented isolation step; checksum makes collisions safe; handshake failure message points to it |
| Brownout resets under motor load | Restart detection (CRITICAL log, re-disarm, cfg re-push); acceleration ramp; `MAX_PWM` |
| App or link failure while moving | Main-side intent timeout, firmware command watchdog, firmware link timeout with disarm, focus-loss stops |
| Simulated data mistaken for real | Persistent banner, per-sample origin, badges, history cleared on origin change, explicit simulated-camera source |
| Unverified camera endpoint | User-configurable, "Live" only after real JPEG frames, actionable errors |

Version choices: TypeScript pinned to 6.0.x because typescript-eslint 8.72
supports `< 6.1` (TS 7.0 is the new native compiler). Electron 45, Vite 8,
electron-vite 6, Vitest 5, React 19.3, zod 4, serialport 13 (N-API prebuilds,
no native rebuild needed).
