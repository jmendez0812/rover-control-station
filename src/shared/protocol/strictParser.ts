/**
 * Line-for-line port of firmware/uno_controller/protocol.cpp `decodeLine`.
 * The host itself uses the more permissive `decodeFrame`; this strict variant
 * exists so the simulator rejects exactly what the real firmware rejects.
 */
import type { FlatRecord } from './codec';

const MAX_PAYLOAD = 96;
const MAX_FIELDS = 6;
const MAX_KEY_LEN = 4;
const MAX_STR_LEN = 7;
const MAX_DIGITS = 6;

function hexVal(c: string): number {
  if (c >= '0' && c <= '9') return c.charCodeAt(0) - 48;
  if (c >= 'A' && c <= 'F') return c.charCodeAt(0) - 55;
  return -1;
}

function parsePayload(p: string): FlatRecord | null {
  const len = p.length;
  let i = 0;
  if (len < 2 || p[i++] !== '{') return null;
  if (p[len - 1] !== '}') return null;
  const out: FlatRecord = {};
  let count = 0;

  for (;;) {
    if (count >= MAX_FIELDS) return null;
    if (i >= len || p[i++] !== '"') return null;
    let key = '';
    while (i < len && p[i] !== '"') {
      const c = p[i++];
      if (key.length >= MAX_KEY_LEN || c < 'a' || c > 'z') return null;
      key += c;
    }
    if (key.length === 0 || i >= len) return null;
    i++;
    if (i >= len || p[i++] !== ':') return null;
    if (Object.prototype.hasOwnProperty.call(out, key)) return null;

    if (i >= len) return null;
    if (p[i] === '"') {
      i++;
      let s = '';
      while (i < len && p[i] !== '"') {
        const c = p[i++];
        const code = c.charCodeAt(0);
        if (s.length >= MAX_STR_LEN || c === '\\' || code < 0x20 || code > 0x7e) return null;
        s += c;
      }
      if (i >= len) return null;
      i++;
      out[key] = s;
    } else {
      let neg = false;
      if (p[i] === '-') {
        neg = true;
        i++;
      }
      let digits = 0;
      let v = 0;
      while (i < len && p[i] >= '0' && p[i] <= '9') {
        if (++digits > MAX_DIGITS) return null;
        v = v * 10 + (p.charCodeAt(i++) - 48);
      }
      if (digits === 0) return null;
      out[key] = neg ? -v : v;
    }
    count++;

    if (i >= len) return null;
    const sep = p[i++];
    if (sep === ',') continue;
    if (sep === '}' && i === len) return out;
    return null;
  }
}

const BRACED_SUFFIX_LEN = 10; // ,"x":"HH"}

/** Port of `hasBracedSuffix`. */
export function firmwareHasBracedSuffix(b: string): boolean {
  if (b.length < BRACED_SUFFIX_LEN + 2) return false;
  const s = b.slice(b.length - BRACED_SUFFIX_LEN);
  return s[0] === ',' && s[1] === '"' && s[2] === 'x' && s[3] === '"' && s[4] === ':' && s[5] === '"' && s[8] === '"' && s[9] === '}';
}

/** Port of `decodeBraced`: `{...,"x":"HH"}`, checksum over the canonical `{...}`. */
export function firmwareDecodeBraced(b: string): FlatRecord | null {
  if (!firmwareHasBracedSuffix(b)) return null;
  const cut = b.length - BRACED_SUFFIX_LEN;
  const canon = b.slice(0, cut) + '}';
  if (canon.length > MAX_PAYLOAD) return null;
  const hi = hexVal(b[cut + 6]);
  const lo = hexVal(b[cut + 7]);
  if (hi < 0 || lo < 0) return null;
  let cs = 0;
  for (let i = 0; i < canon.length; i++) {
    const c = canon.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return null;
    cs ^= c;
  }
  if (cs !== ((hi << 4) | lo)) return null;
  return parsePayload(canon);
}

/** `line` excludes the trailing newline; `\r` must already be stripped (as the firmware does). */
export function firmwareDecodeLine(line: string): FlatRecord | null {
  const len = line.length;
  if (len < 5) return null;
  const star = len - 3;
  if (line[star] !== '*') return null;
  if (star > MAX_PAYLOAD) return null;
  const hi = hexVal(line[star + 1]);
  const lo = hexVal(line[star + 2]);
  if (hi < 0 || lo < 0) return null;
  let cs = 0;
  for (let i = 0; i < star; i++) {
    const c = line.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return null;
    cs ^= c;
  }
  if (cs !== ((hi << 4) | lo)) return null;
  return parsePayload(line.slice(0, star));
}
