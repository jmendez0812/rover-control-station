/**
 * Route record & replay through the AppController, against the simulator.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../src/main/appController';
import { SimTransport } from '../../src/main/transports/simTransport';

let dir: string;
let app: AppController;
let sim: SimTransport;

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
  return new AppController({
    userDataDir: dir,
    appVersion: 'test',
    encodeJpeg: () => Buffer.alloc(0),
    saveFile: async () => ({ ok: false, error: 'n/a' }),
    copyText: () => {},
    createTransport: () => (sim = new SimTransport({ bootDelayMs: 100 }))
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rover-routes-'));
  app = makeApp();
  await settle(app.connect());
  await tick(200);
  expect((await settle(app.drive.arm())).ok).toBe(true);
});

afterEach(async () => {
  await settle(app.dispose());
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function drive(throttle: number, turn: number, ms: number) {
  for (let t = 0; t < ms; t += 100) {
    app.setDriveIntent({ throttle, turn, source: 'keyboard' });
    await tick(100);
  }
}

async function recordSample(): Promise<string> {
  expect(app.routeRecordStart().ok).toBe(true);
  await drive(1, 0, 600);
  await drive(0, 1, 400);
  app.setDriveIntent({ throttle: 0, turn: 0, source: 'keyboard' });
  await tick(200);
  const r = app.routeRecordStop('square-ish');
  expect(r.ok).toBe(true);
  return r.ok ? r.value.id : '';
}

describe('routes', () => {
  it('records changes only and persists to disk', async () => {
    const id = await recordSample();
    const s = app.snapshot().routes.routes.find((r) => r.id === id)!;
    expect(s.name).toBe('square-ish');
    expect(s.steps).toBeLessThan(10); // forward, turn, stop, plus start/end markers, not one per refresh
    expect(fs.existsSync(path.join(dir, 'routes', `${id}.json`))).toBe(true);
  });

  it('refuses an empty recording', async () => {
    app.routeRecordStart();
    await tick(500);
    expect(app.routeRecordStop('x').ok).toBe(false);
  });

  it('requires confirmation and an armed robot to replay', async () => {
    const id = await recordSample();
    expect(app.routeReplay(id, 'yes').ok).toBe(false);
    await settle(app.drive.disarm());
    expect(app.routeReplay(id, 'REPLAY').ok).toBe(false);
  });

  it('replays the recorded commands and finishes stopped', async () => {
    const id = await recordSample();
    expect(app.routeReplay(id, 'REPLAY').ok).toBe(true);
    await tick(300);
    expect(sim.firmware!.outL).toBeGreaterThan(0); // forward phase
    expect(sim.firmware!.outL).toBe(sim.firmware!.outR);
    await tick(600);
    expect(sim.firmware!.outL).toBe(-sim.firmware!.outR); // turning in place
    await tick(1000);
    expect(app.snapshot().routes.replay).toBeNull();
    expect(app.snapshot().routes.lastStopReason).toBe('finished');
    expect(sim.firmware!.outL).toBe(0);
  });

  it('manual input aborts replay immediately and takes over', async () => {
    const id = await recordSample();
    app.routeReplay(id, 'REPLAY');
    await tick(300);
    app.setDriveIntent({ throttle: -1, turn: 0, source: 'keyboard' });
    await tick(100);
    expect(app.snapshot().routes.replay).toBeNull();
    expect(app.snapshot().routes.lastStopReason).toBe('manual input');
    expect(sim.firmware!.outL).toBeLessThan(0); // operator's reverse command, not the route
  });

  it('focus loss aborts replay', async () => {
    const id = await recordSample();
    app.routeReplay(id, 'REPLAY');
    await tick(300);
    app.drive.onFocusLost('window lost focus');
    await tick(100);
    expect(app.snapshot().routes.replay).toBeNull();
    await tick(100);
    expect(sim.firmware!.outL).toBe(0);
  });

  it('e-stop aborts replay', async () => {
    const id = await recordSample();
    app.routeReplay(id, 'REPLAY');
    await tick(300);
    app.drive.emergencyStop('test');
    await tick(200);
    expect(app.snapshot().routes.replay).toBeNull();
    expect(sim.firmware!.state).toBe('E');
  });

  it('routes survive a restart', async () => {
    const id = await recordSample();
    await settle(app.dispose());
    app = makeApp();
    expect(app.snapshot().routes.routes.map((r) => r.id)).toContain(id);
  });
});
