/**
 * Behavioural tests of the firmware state machine via its TypeScript twin.
 * These document the safety contract the C++ firmware implements; they do NOT
 * prove the C++ is correct (run tests/hardware against a real board for that).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_ROBOT_PAYLOAD, decodeFrame, encodeHostMessage, type HostMessage } from '@shared/protocol';
import { VirtualFirmware } from '../../src/main/sim/virtualFirmware';

type Rec = Record<string, string | number>;

let now = 0;
let out: Rec[] = [];
let fw: VirtualFirmware;
let seq = 0;

function make(opts: { motorsVerified?: boolean } = {}) {
  now = 1000;
  out = [];
  fw = new VirtualFirmware({
    now: () => now,
    output: (line) => {
      const d = decodeFrame(line, MAX_ROBOT_PAYLOAD);
      if (!d.ok) throw new Error(`firmware emitted invalid frame: ${line}`);
      out.push(d.record);
    },
    ...opts
  });
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
function send(msg: DistributiveOmit<HostMessage, 's'>): number {
  seq++;
  fw.receive(encodeHostMessage({ ...msg, s: seq } as HostMessage));
  fw.tick();
  return seq;
}
function advance(ms: number, step = 10) {
  for (let t = 0; t < ms; t += step) {
    now += step;
    fw.tick();
  }
}
const last = (t: string) => [...out].reverse().find((r) => r.t === t);
const replyTo = (s: number) => out.find((r) => (r.t === 'ack' || r.t === 'err') && r.s === s);

beforeEach(() => make());

describe('boot', () => {
  it('announces itself and starts DISARMED with motors off', () => {
    expect(out[0]).toMatchObject({ t: 'hello', pv: 1, mot: 1 });
    expect(out[1]).toEqual({ t: 'evt', e: 'boot' });
    expect(fw.state).toBe('D');
    expect([fw.outL, fw.outR]).toEqual([0, 0]);
  });

  it('emits telemetry every tp ms', () => {
    advance(500);
    expect(out.filter((r) => r.t === 'tel').length).toBeGreaterThanOrEqual(4);
  });
});

describe('arming and driving', () => {
  it('rejects drv while disarmed and never moves', () => {
    const s = send({ t: 'drv', l: 50, r: 50 });
    expect(replyTo(s)).toMatchObject({ t: 'err', e: 'armed' });
    expect(fw.outL).toBe(0);
  });

  it('applies drv once armed', () => {
    expect(replyTo(send({ t: 'arm' }))).toMatchObject({ t: 'ack', c: 'arm' });
    send({ t: 'drv', l: 40, r: -20 });
    expect([fw.outL, fw.outR]).toEqual([40, -20]);
  });

  it('refuses to arm when the motor pin map is unverified', () => {
    make({ motorsVerified: false });
    expect(replyTo(send({ t: 'arm' }))).toMatchObject({ t: 'err', e: 'mot' });
    expect(fw.state).toBe('D');
  });

  it('enforces the runtime motor cap', () => {
    send({ t: 'cfg', k: 'mx', v: 30 });
    send({ t: 'arm' });
    send({ t: 'drv', l: 100, r: -100 });
    expect([fw.outL, fw.outR]).toEqual([30, -30]);
  });

  it('rejects out-of-range commands without moving', () => {
    send({ t: 'arm' });
    fw.receive('{"t":"drv","s":900,"l":101,"r":0}*' + cs('{"t":"drv","s":900,"l":101,"r":0}') + '\n');
    fw.tick();
    expect(replyTo(900)).toMatchObject({ e: 'range' });
    expect(fw.outL).toBe(0);
  });

  it('normal stop zeroes motion but stays armed', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    send({ t: 'stp' });
    expect([fw.outL, fw.outR, fw.state]).toEqual([0, 0, 'A']);
  });
});

describe('watchdogs', () => {
  it('command watchdog stops motors when drv stops arriving', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    advance(250);
    expect(fw.outL).toBe(50);
    advance(100); // > 300 ms default
    expect(fw.outL).toBe(0);
    expect(fw.wdTrips).toBe(1);
    expect(last('evt')).toEqual({ t: 'evt', e: 'wd' });
    expect(fw.state).toBe('A'); // command watchdog alone does not disarm
  });

  it('pings keep the link alive but do not feed the command watchdog', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    for (let i = 0; i < 4; i++) {
      advance(100);
      send({ t: 'png' });
    }
    expect(fw.outL).toBe(0);
    expect(fw.state).toBe('A');
  });

  it('link timeout disarms when the host goes silent', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    advance(1100);
    expect(fw.state).toBe('D');
    expect(fw.outL).toBe(0);
    expect(out.some((r) => r.t === 'evt' && r.e === 'link')).toBe(true);
    // Resuming drv after the link timeout must NOT restart motion.
    send({ t: 'drv', l: 50, r: 50 });
    expect(fw.outL).toBe(0);
  });

  it('watchdog cannot be configured outside 100–1000 ms', () => {
    expect(replyTo(send({ t: 'cfg', k: 'wd', v: 99 }))).toMatchObject({ e: 'range' });
    expect(replyTo(send({ t: 'cfg', k: 'wd', v: 1001 }))).toMatchObject({ e: 'range' });
    expect(fw.watchdogMs).toBe(300);
  });
});

describe('emergency stop', () => {
  beforeEach(() => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 60, r: 60 });
  });

  it('latches, stops motors and acknowledges', () => {
    const s = send({ t: 'est' });
    expect(replyTo(s)).toMatchObject({ t: 'ack', c: 'est' });
    expect([fw.state, fw.outL, fw.outR]).toEqual(['E', 0, 0]);
  });

  it('blocks drv and arm while latched', () => {
    send({ t: 'est' });
    advance(600); // let the drv error rate limiter expire
    expect(replyTo(send({ t: 'drv', l: 50, r: 50 }))).toMatchObject({ e: 'estop' });
    expect(replyTo(send({ t: 'arm' }))).toMatchObject({ e: 'estop' });
    expect(fw.outL).toBe(0);
  });

  it('survives link loss', () => {
    send({ t: 'est' });
    advance(2000);
    expect(fw.state).toBe('E');
  });

  it('clr returns to DISARMED, never directly to ARMED', () => {
    send({ t: 'est' });
    expect(replyTo(send({ t: 'clr' }))).toMatchObject({ t: 'ack' });
    expect(fw.state).toBe('D');
    send({ t: 'drv', l: 50, r: 50 });
    expect(fw.outL).toBe(0);
  });

  it('clr outside ESTOP is reported as a state error', () => {
    send({ t: 'dis' });
    expect(replyTo(send({ t: 'clr' }))).toMatchObject({ e: 'state' });
  });
});

describe('collision guard', () => {
  it('blocks forward motion when an obstacle is closer than the threshold', () => {
    send({ t: 'cfg', k: 'gd', v: 100 });
    send({ t: 'arm' });
    // Face the near wall.
    fw.world.pose = { x: 3.5, y: 1.5, heading: 0 };
    send({ t: 'drv', l: 40, r: 40 });
    expect(fw.outL).toBe(0);
    expect(fw.guardBlocking).toBe(true);
    // Reversing and turning in place remain possible.
    send({ t: 'drv', l: -40, r: -40 });
    expect(fw.outL).toBe(-40);
    send({ t: 'drv', l: 30, r: -30 });
    expect([fw.outL, fw.outR]).toEqual([30, -30]);
  });

  it('rejects guard distances between 1 and 4 cm', () => {
    expect(replyTo(send({ t: 'cfg', k: 'gd', v: 3 }))).toMatchObject({ e: 'range' });
  });
});

describe('malformed input', () => {
  it('counts and ignores corrupt frames, rate-limiting the error replies', () => {
    for (let i = 0; i < 10; i++) fw.receive('{"t":"drv","s":1,"l":90,"r":90}*00\n');
    fw.tick();
    expect(fw.badFrames).toBe(10);
    expect(out.filter((r) => r.t === 'err' && r.e === 'frame')).toHaveLength(1);
    expect(fw.outL).toBe(0);
  });

  it('treats over-long lines as overflow', () => {
    fw.receive('x'.repeat(300) + '\n');
    fw.tick();
    expect(fw.badFrames).toBe(1);
  });

  it('unknown types get a type error', () => {
    expect(replyTo(send({ t: 'fly' } as never))).toMatchObject({ e: 'type' });
  });
});

describe('frozen firmware (models a hung MCU)', () => {
  it('keeps the last output: only an AVR hardware watchdog would save it', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    fw.frozen = true;
    advance(2000);
    expect(fw.outL).toBe(50);
  });
});

function cs(p: string): string {
  let c = 0;
  for (const ch of p) c ^= ch.charCodeAt(0);
  return c.toString(16).toUpperCase().padStart(2, '0');
}
