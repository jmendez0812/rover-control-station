/**
 * Typed message definitions and validators for both directions.
 * Host→robot validation mirrors the firmware parser exactly, so the simulator
 * rejects the same inputs the real controller would.
 */
import { z } from 'zod';
import { CFG_RANGES, MAX_HOST_PAYLOAD, MOTOR_PCT_MAX, MOTOR_PCT_MIN, SEQ_MODULO, type CfgKey } from './constants';
import { encodeFrame, encodeFrameBraced, type FlatRecord, type Framing } from './codec';

// ---------------------------------------------------------------- host → robot

export type HostMessage =
  | { t: 'hi'; s: number }
  | { t: 'png'; s: number }
  | { t: 'arm'; s: number }
  | { t: 'dis'; s: number }
  | { t: 'drv'; s: number; l: number; r: number }
  | { t: 'stp'; s: number }
  | { t: 'est'; s: number }
  | { t: 'clr'; s: number }
  | { t: 'scn'; s: number }
  | { t: 'cfg'; s: number; k: CfgKey; v: number };

export type HostMessageType = HostMessage['t'];

export function encodeHostMessage(msg: HostMessage, framing: Framing = 'line'): string {
  const rec = msg as unknown as FlatRecord;
  return framing === 'braced' ? encodeFrameBraced(rec, MAX_HOST_PAYLOAD) : encodeFrame(rec, MAX_HOST_PAYLOAD);
}

export type FirmwareErrorCode = 'frame' | 'type' | 'field' | 'range' | 'armed' | 'estop' | 'mot' | 'state';

export type HostParseResult =
  | { ok: true; msg: HostMessage }
  | { ok: false; seq: number; type: string; code: FirmwareErrorCode };

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

/** Validate a decoded host frame the same way the firmware does. */
export function parseHostRecord(rec: FlatRecord): HostParseResult {
  const t = rec.t;
  const s = rec.s;
  if (typeof t !== 'string') return { ok: false, seq: -1, type: '', code: 'field' };
  if (!isInt(s) || s < 0 || s >= SEQ_MODULO) return { ok: false, seq: -1, type: t, code: 'field' };
  const fail = (code: FirmwareErrorCode): HostParseResult => ({ ok: false, seq: s, type: t, code });

  switch (t) {
    case 'hi':
    case 'png':
    case 'arm':
    case 'dis':
    case 'stp':
    case 'est':
    case 'clr':
    case 'scn':
      return { ok: true, msg: { t, s } };
    case 'drv': {
      const { l, r } = rec;
      if (!isInt(l) || !isInt(r)) return fail('field');
      if (l < MOTOR_PCT_MIN || l > MOTOR_PCT_MAX || r < MOTOR_PCT_MIN || r > MOTOR_PCT_MAX) return fail('range');
      return { ok: true, msg: { t, s, l, r } };
    }
    case 'cfg': {
      const { k, v } = rec;
      if (typeof k !== 'string' || !isInt(v)) return fail('field');
      if (!(k in CFG_RANGES)) return fail('range');
      const key = k as CfgKey;
      const range = CFG_RANGES[key];
      if (v < range.min || v > range.max) return fail('range');
      if (key === 'gd' && v > 0 && v < 5) return fail('range');
      return { ok: true, msg: { t, s, k: key, v } };
    }
    default:
      return fail('type');
  }
}

// ---------------------------------------------------------------- robot → host

const int = z.number().int();
const seq = int.min(-1).max(SEQ_MODULO - 1);
const adc = int.min(0).max(1023);
const pct = int.min(MOTOR_PCT_MIN).max(MOTOR_PCT_MAX);
const i16 = int.min(-32768).max(32767);
const u16 = int.min(0).max(65535);

export const HelloSchema = z.object({
  t: z.literal('hello'),
  pv: int,
  fw: z.string().max(16),
  hw: z.string().max(24),
  mot: z.union([z.literal(0), z.literal(1)]),
  imu: z.union([z.literal(0), z.literal(1)]),
  wd: int.min(CFG_RANGES.wd.min).max(CFG_RANGES.wd.max),
  mx: int.min(0).max(100),
  tp: int.min(CFG_RANGES.tp.min).max(CFG_RANGES.tp.max),
  gd: int.min(0).max(100)
});

export const TelemetrySchema = z.object({
  t: z.literal('tel'),
  ms: int.min(0),
  st: z.enum(['D', 'A', 'E']),
  l: pct,
  r: pct,
  ls: u16,
  vb: adc,
  us: int.min(-1).max(500),
  la: adc,
  lm: adc,
  lr: adc,
  gz: i16.optional(),
  ax: i16.optional(),
  ay: i16.optional(),
  az: i16.optional(),
  f: int.min(0).max(255),
  bad: u16,
  wdc: u16,
  /** Gyro heading, degrees, counter-clockwise positive, ±180. Present when the IMU reads OK. */
  hd: int.min(-180).max(180).optional()
});

export const AckSchema = z.object({ t: z.literal('ack'), s: seq, c: z.string().max(4) });
export const ErrSchema = z.object({
  t: z.literal('err'),
  s: seq,
  c: z.string().max(4),
  e: z.enum(['frame', 'type', 'field', 'range', 'armed', 'estop', 'mot', 'state'])
});
export const PongSchema = z.object({ t: z.literal('pong'), s: seq, ms: int.min(0) });
export const EvtSchema = z.object({ t: z.literal('evt'), e: z.string().max(8) });
/** Radar sweep point: servo angle (90 = straight ahead, 150 = left, 30 = right), distance cm (-1 = no echo). a = -1 marks the end of a sweep. */
export const ScanSchema = z.object({ t: z.literal('sc'), a: int.min(-1).max(180), d: int.min(-1).max(500) });

export const RobotMessageSchema = z.discriminatedUnion('t', [
  HelloSchema,
  TelemetrySchema,
  AckSchema,
  ErrSchema,
  PongSchema,
  EvtSchema,
  ScanSchema
]);

export type HelloMessage = z.infer<typeof HelloSchema>;
export type TelemetryMessage = z.infer<typeof TelemetrySchema>;
export type AckMessage = z.infer<typeof AckSchema>;
export type ErrMessage = z.infer<typeof ErrSchema>;
export type PongMessage = z.infer<typeof PongSchema>;
export type EvtMessage = z.infer<typeof EvtSchema>;
export type RobotMessage = z.infer<typeof RobotMessageSchema>;
export type RobotState = TelemetryMessage['st'];

export type RobotParseResult =
  | { ok: true; msg: RobotMessage }
  | { ok: false; reason: 'unknown_type'; type: string }
  | { ok: false; reason: 'invalid_fields'; type: string; detail: string };

const KNOWN_ROBOT_TYPES = new Set(['hello', 'tel', 'ack', 'err', 'pong', 'evt', 'sc']);

/** Validate a decoded robot frame. Unknown extra fields are stripped (forward compatible). */
export function parseRobotRecord(rec: FlatRecord): RobotParseResult {
  const t = typeof rec.t === 'string' ? rec.t : '';
  if (!KNOWN_ROBOT_TYPES.has(t)) return { ok: false, reason: 'unknown_type', type: t };
  const res = RobotMessageSchema.safeParse(rec);
  if (!res.success) {
    const issue = res.error.issues[0];
    const detail = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'invalid';
    return { ok: false, reason: 'invalid_fields', type: t, detail };
  }
  return { ok: true, msg: res.data };
}

export function nextSeq(s: number): number {
  return (s + 1) % SEQ_MODULO;
}
