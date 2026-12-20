/**
 * Radar scan, gyro heading and straight assist: firmware twin behaviour plus the
 * AppController wiring. Documents the contract the C++ implements; it does not
 * prove the C++ (servo, gyro sign and floor behaviour need the real robot).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ROBOT_PAYLOAD, decodeFrame, encodeHostMessage, parseRobotRecord, type HostMessage } from '@shared/protocol';
import { VirtualFirmware } from '../../src/main/sim/virtualFirmware';
import { AppController } from '../../src/main/appController';
import { SimTransport } from '../../src/main/transports/simTransport';

type Rec = Record<string, string | number>;

// ------------------------------------------------------------ firmware twin
describe('firmware twin: scan / heading / assist', () => {
  let now = 0;
  let out: Rec[] = [];
  let fw: VirtualFirmware;
  let seq = 0;
  type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
  const send = (msg: DistributiveOmit<HostMessage, 's'>): number => {
    seq++;
    fw.receive(encodeHostMessage({ ...msg, s: seq } as HostMessage));
    fw.tick();
    return seq;
  };
  const advance = (ms: number, step = 10) => {
    for (let t = 0; t < ms; t += step) {
      now += step;
      fw.tick();
    }
  };
  const replyTo = (s: number) => out.find((r) => (r.t === 'ack' || r.t === 'err') && r.s === s);
  const deg = (d: number) => (d * Math.PI) / 180;
  const turnBy = (d: number) => {
    fw.world.pose = { ...fw.world.pose, heading: fw.world.pose.heading + deg(d) };
  };

  beforeEach(() => {
    now = 1000;
    out = [];
    fw = new VirtualFirmware({
      now: () => now,
      output: (line) => {
        const d = decodeFrame(line, MAX_ROBOT_PAYLOAD);
        if (!d.ok) throw new Error(`invalid frame: ${line}`);
        // Every emitted record must pass the host's schema.
        const p = parseRobotRecord(d.record);
        if (!p.ok) throw new Error(`host rejects ${line}: ${JSON.stringify(p)}`);
        out.push(d.record as Rec);
      }
    });
  });

  it('sweeps 150°→30° in 15° steps, then sends the end marker', () => {
    expect(replyTo(send({ t: 'scn' }))).toMatchObject({ t: 'ack', c: 'scn' });
    advance(5000);
    const pts = out.filter((r) => r.t === 'sc');
    expect(pts.map((p) => p.a)).toEqual([150, 135, 120, 105, 90, 75, 60, 45, 30, -1]);
    expect(pts[pts.length - 1]).toEqual({ t: 'sc', a: -1, d: -1 });
    expect(fw.scanning()).toBe(false);
  });

  it('points follow the simulated room geometry (near right wall vs. far front wall)', () => {
    // Robot at (0.8, 0.8) facing +x: the y=0 wall is to the right, the x=4 wall is far ahead.
    send({ t: 'scn' });
    advance(5000);
    const at = (a: number) => out.find((r) => r.t === 'sc' && r.a === a)!.d as number;
    const right = at(30);
    const ahead = at(90);
    expect(right).toBeGreaterThan(0);
    expect(ahead === -1 || right < ahead).toBe(true);
  });

  it('refuses a scan while moving or already scanning', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 40, r: 40 });
    expect(replyTo(send({ t: 'scn' }))).toMatchObject({ t: 'err', e: 'state' });
    send({ t: 'stp' });
    expect(replyTo(send({ t: 'scn' }))).toMatchObject({ t: 'ack' });
    expect(replyTo(send({ t: 'scn' }))).toMatchObject({ t: 'err', e: 'state' });
  });

  it('holds the motors at zero during a sweep even if drive commands arrive', () => {
    send({ t: 'arm' });
    send({ t: 'scn' });
    for (let i = 0; i < 20; i++) {
      send({ t: 'drv', l: 60, r: 60 });
      advance(50);
      expect([fw.outL, fw.outR]).toEqual([0, 0]);
    }
  });

  it('reports heading in telemetry, counter-clockwise positive, wrapped to ±180', () => {
    fw.world.pose = { ...fw.world.pose, heading: deg(30) };
    advance(150);
    expect([...out].reverse().find((r) => r.t === 'tel')!.hd).toBe(30);
    fw.world.pose = { ...fw.world.pose, heading: deg(350) };
    advance(150);
    expect([...out].reverse().find((r) => r.t === 'tel')!.hd).toBe(-10);
  });

  it('assist is off at boot: equal commands stay equal despite drift', () => {
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    turnBy(10);
    send({ t: 'drv', l: 50, r: 50 });
    expect(fw.outL).toBe(fw.outR);
  });

  it('assist corrects a left drift by speeding up the left side, clamped at ±15 %', () => {
    expect(replyTo(send({ t: 'cfg', k: 'as', v: 1 }))).toMatchObject({ t: 'ack' });
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 }); // captures the target heading
    turnBy(4);
    send({ t: 'drv', l: 50, r: 50 });
    expect(fw.outL).toBeGreaterThan(50);
    expect(fw.outR).toBeLessThan(50);
    turnBy(10);
    send({ t: 'drv', l: 50, r: 50 });
    expect([fw.outL, fw.outR]).toEqual([65, 35]);
  });

  it('assist disengages past 30° and reports it, then re-engages on the next straight segment', () => {
    send({ t: 'cfg', k: 'as', v: 1 });
    send({ t: 'arm' });
    send({ t: 'drv', l: 50, r: 50 });
    turnBy(45);
    send({ t: 'drv', l: 50, r: 50 });
    expect(out.some((r) => r.t === 'evt' && r.e === 'astrip')).toBe(true);
    expect([fw.outL, fw.outR]).toEqual([50, 50]);
    send({ t: 'drv', l: 30, r: 60 }); // a turn ends the segment
    send({ t: 'drv', l: 50, r: 50 }); // new target captured here
    turnBy(4);
    send({ t: 'drv', l: 50, r: 50 });
    expect(fw.outL).toBeGreaterThan(fw.outR);
  });

  it('assist never alters turns or spins', () => {
    send({ t: 'cfg', k: 'as', v: 1 });
    send({ t: 'arm' });
    send({ t: 'drv', l: 40, r: -40 });
    turnBy(10);
    send({ t: 'drv', l: 40, r: -40 });
    expect([fw.outL, fw.outR]).toEqual([40, -40]);
  });

  it('rejects out-of-range cfg as', () => {
    const body = '{"t":"cfg","s":900,"k":"as","v":2}';
    fw.receive(`${body}*${xor(body)}\n`);
    fw.tick();
    expect(replyTo(900)).toMatchObject({ t: 'err', e: 'range' });
  });
});

function xor(s: string): string {
  let c = 0;
  for (const ch of s) c ^= ch.charCodeAt(0);
  return c.toString(16).toUpperCase().padStart(2, '0');
}

// ------------------------------------------------------------- app wiring
describe('AppController: radar and assist', () => {
  let dir: string;
  let app: AppController;
  let sims: SimTransport[];
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  async function settle<T>(p: Promise<T>, maxMs = 3000): Promise<T> {
    let done = false;
    let value!: T;
    void p.then((v) => {
      done = true;
      value = v;
    });
    for (let t = 0; t < maxMs && !done; t += 10) await tick(10);
    if (!done) throw new Error('promise did not settle');
    return value;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rover-radar-'));
    sims = [];
    app = new AppController({
      userDataDir: dir,
      appVersion: 'test',
      memoryOnlyLog: true,
      encodeJpeg: (b) => b,
      saveFile: async () => ({ ok: true, value: '' }),
      copyText: () => {},
      createTransport: () => {
        const t = new SimTransport({ bootDelayMs: 100 });
        sims.push(t);
        return t;
      }
    });
  });
  afterEach(async () => {
    await settle(app.dispose());
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a scan when not connected', async () => {
    expect((await app.radarScan()).ok).toBe(false);
  });

  it('collects a full sweep into the snapshot', async () => {
    await settle(app.connect());
    await tick(200);
    expect((await settle(app.radarScan())).ok).toBe(true);
    expect(app.snapshot().radar.scanning).toBe(true);
    await tick(5000);
    const r = app.snapshot().radar;
    expect(r.scanning).toBe(false);
    expect(r.points.map((p) => p.angle).sort((a, b) => a - b)).toEqual([30, 45, 60, 75, 90, 105, 120, 135, 150]);
    expect(r.lastScanAt).not.toBeNull();
    expect(r.error).toBeNull();
  });

  it('ends a scan with an error if the link drops mid-sweep', async () => {
    await settle(app.connect());
    await tick(200);
    await settle(app.radarScan());
    await tick(500);
    sims[0].inject({ kind: 'unplug' });
    await tick(500);
    const r = app.snapshot().radar;
    expect(r.scanning).toBe(false);
    expect(r.error).toMatch(/early/);
  });

  it('pushes straight assist when enabled and on every change', async () => {
    await settle(app.connect());
    await tick(200);
    const fw = sims[0].firmware!;
    expect(fw.assistEnabled).toBe(false);
    expect(app.updateSettings({ drive: { straightAssist: true } }).ok).toBe(true);
    await tick(200);
    expect(fw.assistEnabled).toBe(true);
    expect(app.updateSettings({ drive: { straightAssist: false } }).ok).toBe(true);
    await tick(200);
    expect(fw.assistEnabled).toBe(false);
  });

  it('carries heading into telemetry samples', async () => {
    const heads: (number | null)[] = [];
    app.on('telemetry', (s) => heads.push(s.headingDeg));
    await settle(app.connect());
    await tick(400);
    expect(heads.length).toBeGreaterThan(0);
    expect(typeof heads[heads.length - 1]).toBe('number');
  });
});
