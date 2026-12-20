/** Types shared across the IPC boundary. Main is the source of truth; the renderer only displays them. */
import type { Settings, SettingsPatch } from './settings';
import type { MotorCommand } from './drive';

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string };

// ------------------------------------------------------------------ connection

export type ConnectionPhase = 'disconnected' | 'connecting' | 'connected' | 'degraded' | 'reconnecting' | 'error';
export type TransportKind = 'serial' | 'tcp' | 'simulator';

export interface FirmwareInfo {
  protocolVersion: number;
  firmwareVersion: string;
  hardwareProfile: string;
  motorsVerified: boolean;
  imuDetected: boolean;
  watchdogMs: number;
  maxMotorPct: number;
  telemetryPeriodMs: number;
  guardCm: number;
}

export interface ConnectionStatus {
  phase: ConnectionPhase;
  transport: TransportKind | null;
  port: string | null;
  baudRate: number | null;
  error: string | null;
  degradedReason: string | null;
  reconnectAttempt: number;
  maxReconnectAttempts: number;
  connectedAt: number | null;
  lastRxAt: number | null;
  lastTelemetryAt: number | null;
  telemetryFresh: boolean;
  latencyMs: number | null;
  hostMalformedFrames: number;
  hostInvalidMessages: number;
  totalReconnects: number;
  controllerRestarts: number;
  firmware: FirmwareInfo | null;
  lastAck: { type: string; seq: number; at: number } | null;
  lastError: { type: string; code: string; seq: number; at: number } | null;
}

// ----------------------------------------------------------------------- drive

/** Robot-reported state: D = disarmed, A = armed, E = e-stop latched. */
export type RobotReportedState = 'D' | 'A' | 'E';

/**
 * E-stop as seen by the host. We never claim a *physical* stop: the hardware has no
 * current or wheel sensing. 'acknowledged' means the firmware confirmed the latch.
 */
export type EstopStatus = 'clear' | 'requested' | 'acknowledged' | 'unreachable';

/** 'replay' is produced only inside the main process; the renderer may send only the first three. */
export type InputSource = 'keyboard' | 'gamepad' | 'pointer' | 'replay';

// ---------------------------------------------------------------------- routes

export interface RouteSummary {
  id: string;
  name: string;
  createdAt: number;
  durationMs: number;
  speedPct: number;
  steps: number;
}

export interface RoutesStatus {
  routes: RouteSummary[];
  recording: { startedAt: number; steps: number } | null;
  replay: { id: string; name: string; startedAt: number; durationMs: number } | null;
  lastStopReason: string | null;
}

// ----------------------------------------------------------------------- radar

/** One sweep point. angle: servo degrees (90 = ahead, >90 = left, <90 = right). cm null = no echo. */
export interface RadarPoint {
  angle: number;
  cm: number | null;
}

export interface RadarStatus {
  scanning: boolean;
  points: RadarPoint[];
  /** When the last complete sweep finished. */
  lastScanAt: number | null;
  error: string | null;
}

export interface DriveStatus {
  robotState: RobotReportedState | null;
  armed: boolean;
  armPending: boolean;
  estop: EstopStatus;
  estopSince: number | null;
  speedPct: number;
  maxSpeedPct: number;
  turnRatePct: number;
  intent: { throttle: number; turn: number; source: InputSource | null };
  /** Last `drv` command the host sent. */
  commanded: MotorCommand;
  /** Motor command the firmware reports applying (after guard, cap and watchdog). */
  applied: MotorCommand | null;
  /** Human-readable reason driving is currently impossible, or null if allowed. */
  blockReason: string | null;
  guardEnabled: boolean;
  guardCm: number;
  guardBlocking: boolean;
}

// ---------------------------------------------------------------------- camera

export type CameraPhase = 'idle' | 'connecting' | 'streaming' | 'stalled' | 'reconnecting' | 'error';

export interface CameraStatus {
  phase: CameraPhase;
  url: string;
  mode: 'mjpeg' | 'snapshot' | 'simulated';
  error: string | null;
  measuredFps: number | null;
  kbps: number | null;
  frameCount: number;
  lastFrameAt: number | null;
  reconnectAttempt: number;
  contentType: string | null;
}

// ------------------------------------------------------------------ simulation

export type SimFault =
  | { kind: 'dropTelemetry'; enabled: boolean }
  | { kind: 'latency'; ms: number }
  | { kind: 'malformedBurst' }
  | { kind: 'unplug' }
  | { kind: 'reboot' }
  | { kind: 'freezeFirmware'; enabled: boolean }
  | { kind: 'batteryV'; volts: number };

export interface SimStatus {
  active: boolean;
  dropTelemetry: boolean;
  latencyMs: number;
  frozen: boolean;
  batteryV: number;
}

// ------------------------------------------------------------------ telemetry

export type DataOrigin = 'hardware' | 'simulation';

export interface TelemetrySample {
  /** Host receive time (ms since epoch). */
  at: number;
  origin: DataOrigin;
  uptimeMs: number;
  state: RobotReportedState;
  applied: MotorCommand;
  lastSeq: number;
  batteryRaw: number;
  /** Estimated from raw ADC × configured scale. */
  batteryV: number;
  distanceCm: number | null;
  line: [number, number, number];
  imu: { gyroZdps: number; ax: number; ay: number; az: number } | null;
  /** Gyro-integrated heading, degrees, counter-clockwise positive, ±180. Drifts slowly; relative only. */
  headingDeg: number | null;
  faults: number;
  badFrames: number;
  watchdogTrips: number;
}

// --------------------------------------------------------------------- logging

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
export type LogCategory = 'connection' | 'protocol' | 'safety' | 'drive' | 'camera' | 'config' | 'system' | 'telemetry';

export interface LogEvent {
  id: number;
  at: number;
  level: LogLevel;
  category: LogCategory;
  message: string;
  data?: Record<string, string | number | boolean | null>;
}

// -------------------------------------------------------------------- snapshot

export interface AppSnapshot {
  connection: ConnectionStatus;
  drive: DriveStatus;
  camera: CameraStatus;
  sim: SimStatus | null;
  routes: RoutesStatus;
  radar: RadarStatus;
  settings: Settings;
  settingsNotice: string | null;
  appVersion: string;
  logFile: string | null;
}

export interface SerialPortInfo {
  path: string;
  manufacturer: string | null;
  vendorId: string | null;
  productId: string | null;
  /** Heuristic label only (USB VID/PID); does not prove what firmware is running. */
  likelyArduino: boolean;
}

export interface DriveIntentMessage {
  throttle: number;
  turn: number;
  source: InputSource;
}

/** The API exposed on `window.rover` by the preload script. */
export interface RoverApi {
  getSnapshot(): Promise<AppSnapshot>;
  onSnapshot(cb: (s: AppSnapshot) => void): () => void;
  onTelemetry(cb: (s: TelemetrySample) => void): () => void;
  onLog(cb: (e: LogEvent) => void): () => void;
  getLog(): Promise<LogEvent[]>;

  listSerialPorts(): Promise<Result<SerialPortInfo[]>>;
  connect(): Promise<Result>;
  disconnect(): Promise<Result>;

  arm(): Promise<Result>;
  disarm(): Promise<Result>;
  /** Fire-and-forget; main re-validates and times out stale intents. */
  setDriveIntent(intent: DriveIntentMessage): void;
  stop(): Promise<Result>;
  /** Fire-and-forget for the lowest possible latency. */
  emergencyStop(source: string): void;
  resetEmergencyStop(confirmation: string): Promise<Result>;
  setSpeed(pct: number): Promise<Result>;
  setCollisionGuard(enabled: boolean): Promise<Result>;

  updateSettings(patch: SettingsPatch): Promise<Result<Settings>>;
  resetSettings(): Promise<Result<Settings>>;

  cameraConnect(): Promise<Result>;
  cameraDisconnect(): Promise<Result>;
  cameraSetViewing(viewing: boolean): void;
  onCameraFrame(cb: (jpeg: Uint8Array) => void): () => void;

  exportLog(format: 'json' | 'csv'): Promise<Result<string>>;
  copyText(text: string): Promise<Result>;
  simInject(fault: SimFault): Promise<Result>;

  /** Sweep the ultrasonic sensor left→right (robot must be standing still). */
  radarScan(): Promise<Result>;

  routeRecordStart(): Promise<Result>;
  routeRecordStop(name: string): Promise<Result<RouteSummary>>;
  routeRecordCancel(): Promise<Result>;
  routeDelete(id: string): Promise<Result>;
  routeReplay(id: string, confirmation: string): Promise<Result>;
  routeReplayStop(): Promise<Result>;
}
