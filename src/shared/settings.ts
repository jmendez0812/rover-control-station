/**
 * User settings schema. Every field has a safe default; persisted files are
 * validated section-by-section on load (see main/settings/settingsStore.ts).
 * Nothing in here can make the robot move on startup.
 */
import { z } from 'zod';
import { CFG_RANGES } from './protocol/constants';

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;

/** Bare hostname (labels of letters/digits/hyphens) or dotted IPv4. No scheme, port, path or spaces. */
export function isValidHost(h: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h.split('.').every((o) => Number(o) <= 255);
  return /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(h);
}

const keyList = z.array(z.string().min(1).max(32)).max(4);

export const ConnectionSettingsSchema = z.object({
  method: z.enum(['serial', 'elegoo', 'wifi', 'simulator']).default('serial'),
  /** Stock Elegoo ESP32-CAM relay (robot's own hotspot). Measured: 192.168.4.1:100, 9600 baud to the UNO. */
  elegooHost: z
    .string()
    .max(253)
    .refine((h) => h === '' || isValidHost(h), 'must be a hostname or IPv4 address')
    .default('192.168.4.1'),
  elegooPort: z.number().int().min(1).max(65535).default(100),
  serialPath: z.string().max(128).nullable().default(null),
  baudRate: z
    .number()
    .int()
    .refine((b) => (BAUD_RATES as readonly number[]).includes(b), 'unsupported baud rate')
    .default(115200),
  /** Wi-Fi bridge (firmware/esp32_bridge): hostname or IPv4 address, no scheme or path. */
  wifiHost: z
    .string()
    .max(253)
    .refine((h) => h === '' || isValidHost(h), 'must be a hostname or IPv4 address')
    .default('rover.local'),
  wifiPort: z.number().int().min(1).max(65535).default(2323),
  handshakeTimeoutMs: z.number().int().min(1000).max(15000).default(4000),
  autoReconnect: z.boolean().default(true),
  maxReconnectAttempts: z.number().int().min(0).max(20).default(5)
});

export const CameraSettingsSchema = z.object({
  /** 'simulated' renders the simulator world; it must be chosen explicitly, never as a fallback. */
  source: z.enum(['network', 'simulated']).default('network'),
  url: z.string().max(512).default(''),
  mode: z.enum(['mjpeg', 'snapshot']).default('mjpeg'),
  snapshotIntervalMs: z.number().int().min(100).max(5000).default(250),
  mirror: z.boolean().default(false),
  rotate180: z.boolean().default(false),
  autoReconnect: z.boolean().default(true)
});

export const KeyBindingsSchema = z.object({
  forward: keyList.default(['KeyW', 'ArrowUp']),
  backward: keyList.default(['KeyS', 'ArrowDown']),
  left: keyList.default(['KeyA', 'ArrowLeft']),
  right: keyList.default(['KeyD', 'ArrowRight']),
  stop: keyList.default(['KeyX']),
  emergencyStop: keyList.default(['Space']),
  speedUp: keyList.default(['Equal', 'NumpadAdd']),
  speedDown: keyList.default(['Minus', 'NumpadSubtract'])
});

export const GamepadSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  deadZone: z.number().min(0).max(0.5).default(0.12),
  expo: z.number().min(0).max(1).default(0.3),
  throttleAxis: z.number().int().min(0).max(7).default(1),
  turnAxis: z.number().int().min(0).max(7).default(0),
  invertThrottle: z.boolean().default(true),
  /** 'triggers': RT forward / LT reverse (pressure-sensitive) with stick steering. */
  throttleMode: z.enum(['stick', 'triggers']).default('stick'),
  /** Vibrate on arm, collision-guard block, e-stop and weak link (controllers that support it). */
  rumble: z.boolean().default(true),
  /** Button index that triggers emergency stop. Standard mapping: 1 = B / Circle. */
  emergencyStopButton: z.number().int().min(0).max(31).default(1)
});

export const DriveSettingsSchema = z.object({
  keyboardEnabled: z.boolean().default(true),
  keyBindings: KeyBindingsSchema.default(KeyBindingsSchema.parse({})),
  gamepad: GamepadSettingsSchema.default(GamepadSettingsSchema.parse({})),
  /** Hard ceiling, % of firmware PWM cap. Also pushed to firmware as `cfg mx`. */
  maxSpeedPct: z.number().int().min(5).max(100).default(50),
  /** Speed the operator starts with each session. Conservative by design. */
  defaultSpeedPct: z.number().int().min(5).max(100).default(30),
  speedPresets: z.array(z.number().int().min(5).max(100)).min(1).max(5).default([20, 35, 50]),
  turnRatePct: z.number().int().min(10).max(100).default(60),
  /** Acceleration ramp in %/s; 0 disables ramping. Stopping is never ramped. */
  rampPctPerSec: z.number().int().min(0).max(1000).default(250),
  stopOnFocusLoss: z.boolean().default(true),
  /** Gyro straight-line assist in firmware (`cfg as`). Limited ±15 % authority, disengages past 30° error. */
  straightAssist: z.boolean().default(false)
});

export const SafetySettingsSchema = z.object({
  /** Firmware command watchdog (`cfg wd`). Cannot be disabled; firmware enforces 100–1000 ms. */
  commandTimeoutMs: z.number().int().min(CFG_RANGES.wd.min).max(CFG_RANGES.wd.max).default(300),
  collisionGuardEnabled: z.boolean().default(false),
  collisionGuardCm: z.number().int().min(5).max(100).default(20),
  /** Warning threshold for the estimated battery voltage. */
  lowBatteryV: z.number().min(3).max(15).default(7.0),
  /** Main-process intent timeout: if the UI stops refreshing a non-zero intent, command zero. */
  intentTimeoutMs: z.number().int().min(100).max(1000).default(300)
});

export const TelemetrySettingsSchema = z.object({
  /** Volts per ADC count on A3. Default from Elegoo reference code (0.0375 × 1.08); calibrate with a multimeter. */
  batteryScaleVPerCount: z.number().min(0.001).max(0.2).default(0.0405),
  batteryCalibrated: z.boolean().default(false),
  telemetryPeriodMs: z.number().int().min(CFG_RANGES.tp.min).max(CFG_RANGES.tp.max).default(100),
  historySeconds: z.number().int().min(10).max(600).default(120)
});

export const DisplaySettingsSchema = z.object({
  theme: z.enum(['dark', 'light']).default('dark'),
  distanceUnit: z.enum(['cm', 'in']).default('cm'),
  showRawValues: z.boolean().default(false)
});

export const SettingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  connection: ConnectionSettingsSchema.default(ConnectionSettingsSchema.parse({})),
  camera: CameraSettingsSchema.default(CameraSettingsSchema.parse({})),
  drive: DriveSettingsSchema.default(DriveSettingsSchema.parse({})),
  safety: SafetySettingsSchema.default(SafetySettingsSchema.parse({})),
  telemetry: TelemetrySettingsSchema.default(TelemetrySettingsSchema.parse({})),
  display: DisplaySettingsSchema.default(DisplaySettingsSchema.parse({}))
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsSection = Exclude<keyof Settings, 'schemaVersion'>;
export const SETTINGS_SECTIONS: SettingsSection[] = ['connection', 'camera', 'drive', 'safety', 'telemetry', 'display'];

export const SECTION_SCHEMAS = {
  connection: ConnectionSettingsSchema,
  camera: CameraSettingsSchema,
  drive: DriveSettingsSchema,
  safety: SafetySettingsSchema,
  telemetry: TelemetrySettingsSchema,
  display: DisplaySettingsSchema
} as const;

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

/** Deep partial used by the renderer to request changes; validated in main before applying. */
export type SettingsPatch = { [K in SettingsSection]?: Partial<Settings[K]> };

/** Camera URLs must be plain http(s) with no credentials embedded. */
export function validateCameraUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const s = raw.trim();
  if (s === '') return { ok: false, error: 'No camera endpoint configured.' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: 'Not a valid URL.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Only http:// and https:// endpoints are supported.' };
  if (u.username || u.password) return { ok: false, error: 'Credentials in the URL are not allowed.' };
  if (!u.hostname) return { ok: false, error: 'URL has no host.' };
  return { ok: true, url: u.toString() };
}
