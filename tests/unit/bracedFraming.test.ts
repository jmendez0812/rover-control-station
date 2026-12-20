import { describe, expect, it } from 'vitest';
import { LineFramer, MAX_HOST_PAYLOAD, MAX_ROBOT_PAYLOAD, decodeFrame, encodeFrame, encodeFrameBraced, encodeHostMessage, parseHostRecord } from '@shared/protocol';
import { firmwareDecodeBraced, firmwareDecodeLine } from '@shared/protocol/strictParser';
import { VirtualFirmware } from '../../src/main/sim/virtualFirmware';

describe('braced framing', () => {
  it('carries the same checksum as line framing, inside the braces', () => {
    const rec = { t: 'drv', s: 12, l: 40, r: -40 };
    expect(encodeFrame(rec, MAX_HOST_PAYLOAD)).toBe('{"t":"drv","s":12,"l":40,"r":-40}*7D\n');
    expect(encodeFrameBraced(rec, MAX_HOST_PAYLOAD)).toBe('{"t":"drv","s":12,"l":40,"r":-40,"x":"7D"}');
  });

  it('host decoder accepts both framings identically', () => {
    const a = decodeFrame('{"t":"evt","e":"wd"}*4F', MAX_ROBOT_PAYLOAD);
    const b = decodeFrame('{"t":"evt","e":"wd","x":"4F"}', MAX_ROBOT_PAYLOAD);
    expect(a).toEqual(b);
    expect(a.ok).toBe(true);
  });

  it('rejects a corrupted digit or a wrong checksum in braced form', () => {
    expect(decodeFrame('{"t":"drv","s":12,"l":70,"r":-40,"x":"7D"}', MAX_HOST_PAYLOAD).ok).toBe(false);
    expect(firmwareDecodeBraced('{"t":"drv","s":12,"l":70,"r":-40,"x":"7D"}')).toBeNull();
    expect(firmwareDecodeBraced('{"t":"drv","s":12,"l":40,"r":-40,"x":"7d"}')).toBeNull();
  });

  it('firmware twin decodes braced frames exactly like line frames', () => {
    for (const msg of [{ t: 'hi', s: 1 }, { t: 'drv', s: 65535, l: -100, r: 100 }, { t: 'cfg', s: 3, k: 'wd', v: 500 }] as const) {
      const line = encodeHostMessage(msg as never).trimEnd();
      const braced = encodeHostMessage(msg as never, 'braced');
      expect(firmwareDecodeBraced(braced)).toEqual(firmwareDecodeLine(line));
      expect(parseHostRecord(firmwareDecodeBraced(braced)!).ok).toBe(true);
    }
  });

  it('the longest host frame fits the UNO buffer in braced form', () => {
    expect(encodeHostMessage({ t: 'drv', s: 65535, l: -100, r: -100 }, 'braced').length).toBeLessThanOrEqual(96 + 4);
  });
});

describe('LineFramer resync', () => {
  it('emits braced frames at "}" and line frames at newline', () => {
    const out: string[] = [];
    const f = new LineFramer((l) => out.push(l));
    f.push('{"t":"evt","e":"wd","x":"4F"}{"t":"evt","e":"wd"}*4F\n');
    expect(out).toEqual(['{"t":"evt","e":"wd","x":"4F"}', '{"t":"evt","e":"wd"}*4F']);
  });

  it('discards garbage before a "{"', () => {
    const out: string[] = [];
    const f = new LineFramer((l) => out.push(l));
    f.push('Ñågarbage{"t":"evt","e":"wd","x":"4F"}');
    expect(out).toEqual(['{"t":"evt","e":"wd","x":"4F"}']);
  });
});

describe('virtual firmware framing', () => {
  it('replies in the framing it was addressed in', () => {
    const outs: string[] = [];
    let now = 0;
    const fw = new VirtualFirmware({ now: () => now, output: (l) => outs.push(l) });
    outs.length = 0;
    fw.receive(encodeHostMessage({ t: 'png', s: 5 }, 'braced'));
    fw.tick();
    expect(outs.at(-1)).toMatch(/^\{"t":"pong","s":5,"ms":\d+,"x":"[0-9A-F]{2}"\}$/);
    fw.receive(encodeHostMessage({ t: 'png', s: 6 }));
    now += 10;
    fw.tick();
    expect(outs.at(-1)).toMatch(/^\{"t":"pong","s":6,"ms":\d+\}\*[0-9A-F]{2}\n$/);
  });

  it('ignores relay noise glued in front of a frame', () => {
    const outs: string[] = [];
    const fw = new VirtualFirmware({ now: () => 0, output: (l) => outs.push(l) });
    fw.receive('{Heartbeat}' + encodeHostMessage({ t: 'png', s: 9 }, 'braced'));
    fw.tick();
    expect(outs.some((o) => o.includes('"pong","s":9'))).toBe(true);
  });
});
