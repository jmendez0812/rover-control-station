# Architecture

```
┌──────────────────────────── Renderer (sandboxed, no Node) ────────────────────────────┐
│  screens/*  ──► components/* (design system)                                         │
│  lib/store.ts      snapshot mirror · bounded telemetry history · logs                 │
│  lib/useDriveInput keyboard / pointer / gamepad ──► DriveInputCore (arbitration,      │
│                    keepalive 100 ms)                                                   │
└──────────────── window.rover (preload/index.ts: typed, narrow API) ───────────────────┘
                                   │ IPC (validated in main/ipc.ts, sender-checked)
┌──────────────────────────────── Main process ─────────────────────────────────────────┐
│ AppController (composition root, no Electron imports → integration-testable)          │
│   ├─ SettingsStore     zod-validated JSON, per-section recovery, atomic writes         │
│   ├─ EventLog          ring buffer 1000 + rotating JSONL (INFO+), export JSON/CSV      │
│   ├─ RobotSession      lifecycle · handshake · heartbeat/latency · freshness ·         │
│   │                    bounded reconnect · ack correlation · restart detection          │
│   │     └─ Transport   SerialTransport (serialport) | SimTransport (VirtualFirmware)   │
│   ├─ DriveController   ONLY emitter of motion: arming, e-stop latch, 20 Hz drv loop,   │
│   │                    intent timeout, slew, focus-loss stop                           │
│   └─ Camera            CameraClient (MJPEG/snapshot over HTTP) | SimCamera              │
│ index.ts: window security, blur/minimise/crash/suspend hooks, graceful shutdown        │
└────────────────────────────────────────────────────────────────────────────────────────┘
                  │ USB serial — Rover Link v1 (docs/PROTOCOL.md)        │ HTTP (video only)
          ┌───────▼────────┐                                    ┌────────▼───────┐
          │ UNO firmware   │ state machine, watchdog, link       │ ESP32-CAM      │
          │                │ timeout, e-stop latch, guard        │ (existing FW)  │
          └────────────────┘                                    └────────────────┘
```

## Layers (as required)

| Layer | Where |
|---|---|
| Presentation | `src/renderer/src/screens`, `components`, `styles` |
| Application | `src/main/appController.ts`, `robot/driveController.ts`, `src/shared/drive.ts` |
| Robot communication | `src/main/robot/session.ts`, `src/main/transports/*`, `src/shared/protocol/*` |
| Camera | `src/main/camera/*`, `src/renderer/src/components/CameraView.tsx` |
| Persistence | `src/main/settings/settingsStore.ts`, `src/main/logging/eventLog.ts` |
| Hardware firmware | `firmware/uno_controller/*` |

Hardware-specific details live in exactly two places: `firmware/uno_controller/config.h`
(pins and limits) and `src/shared/metrics.ts` (what each reading means). No
serial strings, pins or camera URLs appear in UI components.

## Key design decisions

* **Safety logic lives in main, not the UI.** The renderer submits *intents*.
  Main zeroes any intent not refreshed within 300 ms, so a frozen or crashed UI
  stops the robot. Window blur, minimise, hide, screen lock, suspend and
  renderer crash all stop motion from main.
* **Defence in depth.** UI ceiling → host mixing clamp → firmware `mx` cap →
  `MAX_PWM`. Host intent timeout → firmware command watchdog (300 ms) →
  firmware link timeout (1 s, disarms).
* **Arming.** The firmware boots DISARMED and returns to DISARMED after a link
  timeout, reboot or e-stop reset. A deliberate hold-to-arm is always needed.
* **Honest e-stop states.** requested → acknowledged (firmware ack, or telemetry
  `st=E`) → never "confirmed": the hardware has no current or wheel sensing.
  Unreachable is reported as such.
* **Protocol with a checksum.** Flat JSON stays human-readable and UNO-friendly;
  the XOR checksum rejects corrupted digits that would otherwise still parse.
* **Simulator = twin of the firmware.** It runs behind the same transport
  interface and is identified everywhere (banner, badges, telemetry origin, and
  history cleared on origin change). The app never falls back to it silently.
* **Video separated from control.** Frames are parsed in main (async I/O plus a
  linear scan, bounded buffers) and forwarded only while a view is visible. The
  renderer decodes latest-frame-wins, so no backlog builds up.
* **Electron hardening.** `contextIsolation`, `sandbox`, no `nodeIntegration`,
  strict CSP in production (`connect-src 'none'`), navigation/new-window/webview
  blocked, all permissions denied except element fullscreen, IPC sender
  checks plus zod validation, single-instance lock (one owner per COM port).
