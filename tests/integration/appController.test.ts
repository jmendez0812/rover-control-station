/**
 * Composition-level tests: the AppController wired to the simulator, with a
 * temporary user-data directory. Exercises the same paths the UI drives over IPC.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../src/main/appController';
import { SimTransport } from '../../src/main/transports/simTransport';
import type { AppSnapshot, TelemetrySample } from '@shared/types';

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

function makeApp() {
  sims = [];
  return new AppController({
    userDataDir: dir,
    appVersion: 'test',
    memoryOnlyLog: true,
    encodeJpeg: (bgra) => Buffer.concat([Buffer.from([0xff, 0xd8]), bgra.subarray(0, 16), Buffer.from([0xff, 0xd9])]),
    saveFile: async (name, content) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, content);
      return { ok: true, value: f };
    },
    copyText: () => {},
    createTransport: () => {
      const t = new SimTransport({ bootDelayMs: 100 });
      sims.push(t);
      return t;
    }
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rover-app-'));
  app = makeApp();
});
afterEach(async () => {
  await settle(app.dispose());
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('AppController with simulator', () => {
  it('labels telemetry as simulation and converts units', async () => {
    const samples: TelemetrySample[] = [];
    app.on('telemetry', (s) => samples.push(s));
    expect((await settle(app.connect())).ok).toBe(true);
    await tick(300);
    expect(samples.length).toBeGreaterThan(0);
    const s = samples[samples.length - 1];
    expect(s.origin).toBe('simulation');
    expect(s.batteryV).toBeGreaterThan(6);
    expect(s.batteryV).toBeLessThan(9);
    expect(s.imu?.az).toBeCloseTo(1, 1);
  });

  it('pushes the configured speed ceiling and guard to the controller', async () => {
    await settle(app.connect());
    await tick(200);
    const fw = sims[0].firmware!;
    expect(fw.maxPct).toBe(50);
    expect(fw.guardCm).toBe(0);
    await settle(app.setCollisionGuard(true));
    await tick(100);
    expect(fw.guardCm).toBe(20);
    expect(app.updateSettings({ drive: { maxSpeedPct: 25 } }).ok).toBe(true);
    await tick(100);
    expect(fw.maxPct).toBe(25);
  });

  it('runs a full arm → drive → e-stop → reset cycle', async () => {
    await settle(app.connect());
    await tick(200);
    expect((await settle(app.drive.arm())).ok).toBe(true);
    for (let i = 0; i < 4; i++) {
      app.setDriveIntent({ throttle: 1, turn: 0, source: 'keyboard' });
      await tick(100);
    }
    const fw = sims[0].firmware!;
    expect(fw.outL).toBe(30);
    app.drive.emergencyStop('test');
    await tick(100);
    expect(fw.state).toBe('E');
    let snap: AppSnapshot | null = null;
    app.on('snapshot', (s) => (snap = s));
    await tick(100);
    expect(snap!.drive.estop).toBe('acknowledged');
    expect(snap!.drive.blockReason).toMatch(/Emergency stop/);
    app.setDriveIntent({ throttle: 0, turn: 0, source: 'keyboard' });
    expect((await settle(app.drive.resetEstop('RESET'))).ok).toBe(true);
    expect(fw.state).toBe('D');
  });

  it('disconnect leaves the controller stopped and disarmed', async () => {
    await settle(app.connect());
    await tick(200);
    await settle(app.drive.arm());
    const fw = sims[0].firmware!;
    expect(fw.state).toBe('A');
    await settle(app.disconnect());
    expect(fw.state).toBe('D');
    expect(app.snapshot().connection.phase).toBe('disconnected');
  });

  it('serial mode without a port gives an actionable error and does not connect', async () => {
    const real = new AppController({
      userDataDir: dir,
      appVersion: 'test',
      memoryOnlyLog: true,
      encodeJpeg: () => Buffer.alloc(0),
      saveFile: async () => ({ ok: false, error: 'n/a' }),
      copyText: () => {}
    });
    const r = await real.connect();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/No serial port selected/);
    await settle(real.dispose());
  });

  it('persists settings and restores them on the next launch', async () => {
    expect(app.updateSettings({ camera: { url: 'http://192.168.4.1:81/stream' }, drive: { turnRatePct: 45 } }).ok).toBe(true);
    await settle(app.dispose());
    app = makeApp();
    expect(app.getSettings().camera.url).toBe('http://192.168.4.1:81/stream');
    expect(app.getSettings().drive.turnRatePct).toBe(45);
  });

  it('never starts moving on launch, whatever was persisted', async () => {
    app.updateSettings({ drive: { defaultSpeedPct: 50 } });
    await settle(app.dispose());
    app = makeApp();
    const snap = app.snapshot();
    expect(snap.connection.phase).toBe('disconnected');
    expect(snap.drive.armed).toBe(false);
    expect(snap.drive.commanded).toEqual({ left: 0, right: 0 });
  });

  it('simulated camera requires the simulator and produces frames', async () => {
    app.updateSettings({ camera: { source: 'simulated' } });
    expect(app.cameraConnect().ok).toBe(false);
    await settle(app.connect());
    expect(app.cameraConnect().ok).toBe(true);
    let frames = 0;
    app.setCameraViewing(true);
    app.on('cameraFrame', () => frames++);
    await tick(500);
    expect(frames).toBeGreaterThanOrEqual(4);
    app.setCameraViewing(false);
    const at = frames;
    await tick(300);
    expect(frames).toBe(at); // frames are not forwarded when nobody is viewing
  });

  it('fault injection is refused outside the simulator', () => {
    expect(app.simInject({ kind: 'reboot' }).ok).toBe(false);
  });

  it('exports the event log', async () => {
    const r = await app.exportLog('csv');
    expect(r.ok).toBe(true);
    if (r.ok) expect(fs.readFileSync(r.value, 'utf8')).toMatch(/^id,timestamp,level/);
  });

  it('dispose clears every timer', async () => {
    await settle(app.connect());
    await tick(200);
    await settle(app.dispose());
    expect(vi.getTimerCount()).toBe(0);
  });
});
