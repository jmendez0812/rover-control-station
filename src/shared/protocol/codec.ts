/**
 * Frame codec: `<flat-json>*<XOR-hex>\n`. See docs/PROTOCOL.md §1.
 * Pure functions, shared by the main process, simulator and tests.
 */
import { MAX_LINE_BYTES } from './constants';

export type FlatValue = number | string;
export type FlatRecord = Record<string, FlatValue>;

export type DecodeFailure =
  | 'empty'
  | 'too_long'
  | 'non_ascii'
  | 'no_checksum'
  | 'bad_checksum_format'
  | 'checksum_mismatch'
  | 'bad_json'
  | 'not_flat_object';

export type DecodeResult = { ok: true; record: FlatRecord } | { ok: false; reason: DecodeFailure };

export function xorChecksum(payload: string): number {
  let cs = 0;
  for (let i = 0; i < payload.length; i++) cs ^= payload.charCodeAt(i) & 0xff;
  return cs;
}

export function toHex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function isPrintableAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

/** Serialise a flat record into a framed line (including trailing `\n`). Throws on programmer error. */
export function encodeFrame(record: FlatRecord, maxPayload: number): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === 'number') {
      if (!Number.isInteger(v)) throw new Error(`encodeFrame: non-integer value for "${k}"`);
    } else if (typeof v !== 'string') {
      throw new Error(`encodeFrame: unsupported value type for "${k}"`);
    }
    parts.push(`${JSON.stringify(k)}:${JSON.stringify(v)}`);
  }
  const payload = `{${parts.join(',')}}`;
  if (!isPrintableAscii(payload)) throw new Error('encodeFrame: payload must be printable ASCII');
  if (payload.length > maxPayload) throw new Error(`encodeFrame: payload ${payload.length} B exceeds ${maxPayload} B`);
  return `${payload}*${toHex2(xorChecksum(payload))}\n`;
}

/**
 * Framings (docs/PROTOCOL.md §1):
 *  - line:   `{...}*HH\n`        (USB)
 *  - braced: `{...,"x":"HH"}`    (stock Elegoo ESP32 relay, which forwards only the {...} part)
 * The checksum is always over the canonical payload `{...}` without the x field.
 */
export type Framing = 'line' | 'braced';

export const BRACED_SUFFIX = /,"x":"([0-9A-F]{2})"\}$/;

/** Serialise into braced framing. */
export function encodeFrameBraced(record: FlatRecord, maxPayload: number): string {
  const line = encodeFrame(record, maxPayload); // validates; `{...}*HH\n`
  const star = line.lastIndexOf('*');
  const payload = line.slice(0, star);
  return `${payload.slice(0, -1)},"x":"${line.slice(star + 1, star + 3)}"}`;
}

/** Parse one frame in either framing (trailing `\r`/`\n` tolerated). Never throws. */
export function decodeFrame(rawLine: string, maxPayload: number): DecodeResult {
  let line = rawLine.replace(/\r?\n?$/, '').replace(/\r$/, '');
  if (line.length === 0) return { ok: false, reason: 'empty' };
  if (line.length > Math.min(MAX_LINE_BYTES, maxPayload + 10)) return { ok: false, reason: 'too_long' };
  if (!isPrintableAscii(line)) return { ok: false, reason: 'non_ascii' };

  // Braced form → rewrite to the equivalent line form and validate that.
  const braced = BRACED_SUFFIX.exec(line);
  if (braced && line.lastIndexOf('*') !== line.length - 3) {
    line = `${line.slice(0, braced.index)}}*${braced[1]}`;
  }
  if (line.length > maxPayload + 3) return { ok: false, reason: 'too_long' };

  const star = line.lastIndexOf('*');
  if (star < 0) return { ok: false, reason: 'no_checksum' };
  const payload = line.slice(0, star);
  const csText = line.slice(star + 1);
  if (!/^[0-9A-F]{2}$/.test(csText)) return { ok: false, reason: 'bad_checksum_format' };
  if (parseInt(csText, 16) !== xorChecksum(payload)) return { ok: false, reason: 'checksum_mismatch' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, reason: 'bad_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_flat_object' };
  }
  const record: FlatRecord = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) record[k] = v;
    else if (typeof v === 'string') record[k] = v;
    else return { ok: false, reason: 'not_flat_object' };
  }
  return { ok: true, record };
}
