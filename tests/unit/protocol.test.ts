import { describe, expect, it } from 'vitest';
import {
  LineFramer,
  MAX_HOST_PAYLOAD,
  MAX_ROBOT_PAYLOAD,
  decodeFrame,
  encodeFrame,
  encodeHostMessage,
  parseHostRecord,
  parseRobotRecord,
  xorChecksum
} from '@shared/protocol';
import { firmwareDecodeLine } from '@shared/protocol/strictParser';
import { HOST_VECTORS, ROBOT_VECTORS } from '@shared/protocol/vectors';

describe('codec', () => {
  it('round-trips a frame with an uppercase XOR checksum', () => {
    const line = encodeFrame({ t: 'drv', s: 12, l: 40, r: -40 }, MAX_HOST_PAYLOAD);
    expect(line).toBe('{"t":"drv","s":12,"l":40,"r":-40}*7D\n');
    const dec = decodeFrame(line, MAX_HOST_PAYLOAD);
    expect(dec).toEqual({ ok: true, record: { t: 'drv', s: 12, l: 40, r: -40 } });
  });

  it('computes XOR checksums', () => {
    expect(xorChecksum('')).toBe(0);
    expect(xorChecksum('A')).toBe(0x41);
    expect(xorChecksum('AA')).toBe(0);
  });

  it('refuses to encode non-integers, non-ASCII and oversized payloads', () => {
    expect(() => encodeFrame({ t: 'drv', l: 1.5 }, MAX_HOST_PAYLOAD)).toThrow(/non-integer/);
    expect(() => encodeFrame({ t: 'é' }, MAX_HOST_PAYLOAD)).toThrow(/ASCII/);
    expect(() => encodeFrame({ t: 'x'.repeat(200) }, MAX_HOST_PAYLOAD)).toThrow(/exceeds/);
  });

  it.each([
    ['', 'empty'],
    ['{"t":"tel"}', 'no_checksum'],
    ['{"t":"tel"}*zz', 'bad_checksum_format'],
    ['{"t":"tel"}*7a', 'bad_checksum_format'],
    ['{"t":"tel"}*00', 'checksum_mismatch'],
    ['not json*' + xorChecksum('not json').toString(16).toUpperCase().padStart(2, '0'), 'bad_json'],
    ['[1,2]*' + xorChecksum('[1,2]').toString(16).toUpperCase().padStart(2, '0'), 'not_flat_object'],
    ['{"a":{"b":1}}*' + xorChecksum('{"a":{"b":1}}').toString(16).toUpperCase().padStart(2, '0'), 'not_flat_object'],
    ['{"t":"\u0001"}*00', 'non_ascii'],
    ['x'.repeat(400), 'too_long']
  ])('rejects %j as %s', (line, reason) => {
    const res = decodeFrame(line, MAX_ROBOT_PAYLOAD);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe(reason);
  });

  it('rejects a corrupted digit even though the JSON is still valid', () => {
    expect(decodeFrame('{"t":"drv","s":12,"l":70,"r":-40}*7D', MAX_HOST_PAYLOAD).ok).toBe(false);
  });

  it('tolerates a trailing carriage return', () => {
    expect(decodeFrame('{"t":"evt","e":"wd"}*4F\r', MAX_ROBOT_PAYLOAD).ok).toBe(true);
  });
});

describe('conformance vectors', () => {
  it.each(HOST_VECTORS)('host vector $line → firmware result', ({ line, expect: exp }) => {
    const rec = firmwareDecodeLine(line);
    if (exp.ok) {
      expect(rec).not.toBeNull();
      expect(parseHostRecord(rec!).ok).toBe(true);
    } else if (exp.code === 'frame') {
      expect(rec).toBeNull();
    } else {
      expect(rec).not.toBeNull();
      const res = parseHostRecord(rec!);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe(exp.code);
    }
  });

  it('every valid host vector is byte-identical to what the app encodes', () => {
    for (const v of HOST_VECTORS.filter((x) => x.expect.ok)) {
      const rec = firmwareDecodeLine(v.line)!;
      const parsed = parseHostRecord(rec);
      if (!parsed.ok) throw new Error('unexpected');
      expect(encodeHostMessage(parsed.msg)).toBe(v.line + '\n');
    }
  });

  it.each(ROBOT_VECTORS)('robot vector parses and validates: %s', (line) => {
    const dec = decodeFrame(line, MAX_ROBOT_PAYLOAD);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(parseRobotRecord(dec.record).ok).toBe(true);
  });
});

describe('strict firmware parser', () => {
  const frame = (payload: string) => `${payload}*${xorChecksum(payload).toString(16).toUpperCase().padStart(2, '0')}`;

  it.each([
    ['whitespace', '{"t": "hi","s":1}'],
    ['uppercase key', '{"T":"hi","s":1}'],
    ['key too long', '{"tttttt":"hi","s":1}'],
    ['duplicate key', '{"t":"hi","t":"hi","s":1}'],
    ['string too long', '{"t":"abcdefgh","s":1}'],
    ['too many digits', '{"t":"hi","s":1234567}'],
    ['float', '{"t":"drv","s":1,"l":1.5,"r":0}'],
    ['escape', '{"t":"h\\"i","s":1}'],
    ['too many fields', '{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7}'],
    ['trailing garbage', '{"t":"hi","s":1}x'],
    ['nested', '{"t":{"x":1}}']
  ])('rejects %s', (_name, payload) => {
    expect(firmwareDecodeLine(frame(payload))).toBeNull();
  });

  it('rejects payloads longer than the UNO buffer', () => {
    const payload = `{"t":"hi","s":1,"k":"${'a'.repeat(7)}"}`.padEnd(97, ' ');
    expect(firmwareDecodeLine(frame(payload))).toBeNull();
  });
});

describe('robot message validation', () => {
  it('rejects telemetry with out-of-range values', () => {
    const res = parseRobotRecord({ t: 'tel', ms: 1, st: 'A', l: 150, r: 0, ls: 0, vb: 0, us: 0, la: 0, lm: 0, lr: 0, f: 0, bad: 0, wdc: 0 });
    expect(res.ok).toBe(false);
  });
  it('reports unknown types without throwing', () => {
    expect(parseRobotRecord({ t: 'xyz' })).toEqual({ ok: false, reason: 'unknown_type', type: 'xyz' });
  });
  it('ignores unknown extra fields (forward compatibility)', () => {
    const res = parseRobotRecord({ t: 'evt', e: 'wd', extra: 1 });
    expect(res.ok).toBe(true);
  });
});

describe('LineFramer', () => {
  it('splits chunks on newlines and handles split frames', () => {
    const lines: string[] = [];
    const f = new LineFramer((l) => lines.push(l));
    f.push('{"a"');
    f.push(':1}*00\n{"b":2}');
    f.push('*00\n');
    expect(lines).toEqual(['{"a":1}*00', '{"b":2}*00']);
  });

  it('discards an over-long line and resynchronises', () => {
    const lines: string[] = [];
    let overflows = 0;
    const f = new LineFramer(
      (l) => lines.push(l),
      () => overflows++,
      16
    );
    f.push('x'.repeat(40) + '\nok\n');
    expect(overflows).toBe(1);
    expect(lines).toEqual(['ok']);
  });
});
