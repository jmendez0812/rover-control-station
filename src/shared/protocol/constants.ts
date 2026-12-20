/** Rover Link protocol constants. Must match docs/PROTOCOL.md and firmware/uno_controller/config.h. */
export const PROTOCOL_VERSION = 1;

/** Max payload bytes the UNO will accept (excludes `*CS\n`). */
export const MAX_HOST_PAYLOAD = 96;
/** Max payload bytes the host accepts from the robot. */
export const MAX_ROBOT_PAYLOAD = 220;
/** Absolute line limit applied by the host line framer before any parsing. */
export const MAX_LINE_BYTES = 256;

export const MOTOR_PCT_MIN = -100;
export const MOTOR_PCT_MAX = 100;

export const SEQ_MODULO = 65536;

/** Firmware-enforced ranges for `cfg` keys. */
export const CFG_RANGES = {
  wd: { min: 100, max: 1000, default: 300 },
  gd: { min: 0, max: 100, default: 0 }, // 0 = off; 1..4 rejected by firmware
  mx: { min: 0, max: 100, default: 100 },
  tp: { min: 50, max: 1000, default: 100 },
  as: { min: 0, max: 1, default: 0 } // gyro straight assist off/on
} as const;
export type CfgKey = keyof typeof CFG_RANGES;

/** Timing used by the host (see PROTOCOL.md §5). */
export const TIMING = {
  driveIntervalMs: 50,
  heartbeatIntervalMs: 250,
  firmwareLinkTimeoutMs: 1000,
  telemetryStaleMs: 1000,
  linkLostMs: 2500,
  handshakeRetryMs: 250
} as const;

/** Bits in `tel.f`. */
export const FAULT_BITS = {
  watchdog: 1 << 0,
  guard: 1 << 1,
  rxOverflow: 1 << 2,
  malformed: 1 << 3,
  assistTripped: 1 << 4
} as const;
