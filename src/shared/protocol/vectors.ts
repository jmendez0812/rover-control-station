/**
 * Conformance vectors: exact wire bytes (without the trailing `\n`).
 * Checksums were computed independently of codec.ts. The firmware must treat
 * these identically; the hardware conformance test (tests/hardware) replays the
 * host vectors against a real controller.
 */
import type { FirmwareErrorCode } from './messages';

export interface HostVector {
  line: string;
  expect: { ok: true } | { ok: false; code: FirmwareErrorCode };
}

export const HOST_VECTORS: HostVector[] = [
  { line: '{"t":"hi","s":1}*1D', expect: { ok: true } },
  { line: '{"t":"png","s":42}*52', expect: { ok: true } },
  { line: '{"t":"arm","s":7}*64', expect: { ok: true } },
  { line: '{"t":"drv","s":12,"l":40,"r":-40}*7D', expect: { ok: true } },
  { line: '{"t":"drv","s":13,"l":-100,"r":100}*7C', expect: { ok: true } },
  { line: '{"t":"est","s":65535}*7F', expect: { ok: true } },
  { line: '{"t":"clr","s":9}*69', expect: { ok: true } },
  { line: '{"t":"cfg","s":3,"k":"wd","v":300}*41', expect: { ok: true } },
  { line: '{"t":"drv","s":14,"l":101,"r":0}*56', expect: { ok: false, code: 'range' } },
  { line: '{"t":"cfg","s":4,"k":"gd","v":3}*56', expect: { ok: false, code: 'range' } },
  { line: '{"t":"fly","s":5}*6B', expect: { ok: false, code: 'type' } },
  { line: '{"t":"drv","s":15,"l":40}*37', expect: { ok: false, code: 'field' } },
  // Corrupted digit (40 → 70) with the original checksum: must be rejected as a frame error.
  { line: '{"t":"drv","s":12,"l":70,"r":-40}*7D', expect: { ok: false, code: 'frame' } },
  { line: '{"t":"drv","s":12,"l":40,"r":-40}', expect: { ok: false, code: 'frame' } },
  { line: '{Heartbeat}', expect: { ok: false, code: 'frame' } }
];

export const ROBOT_VECTORS: string[] = [
  '{"t":"hello","pv":1,"fw":"0.1.0","hw":"uno-tb6612","mot":0,"imu":1,"wd":300,"mx":100,"tp":100,"gd":0}*7C',
  '{"t":"tel","ms":12345,"st":"A","l":40,"r":40,"ls":12,"vb":190,"us":57,"la":102,"lm":640,"lr":98,"gz":-12,"ax":120,"ay":-40,"az":16300,"f":0,"bad":0,"wdc":1}*35',
  '{"t":"ack","s":7,"c":"arm"}*78',
  '{"t":"err","s":14,"c":"drv","e":"range"}*54',
  '{"t":"pong","s":42,"ms":12400}*02',
  '{"t":"evt","e":"wd"}*4F'
];
