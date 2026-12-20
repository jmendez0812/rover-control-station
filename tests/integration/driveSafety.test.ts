/**
 * Safety tests: drive controller + session + virtual firmware, end to end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { simHarness } from './helpers';
import { DriveController, type DriveConfig } from '../../src/main/robot/driveController';
import { ScriptedTransport } from './helpers';

const CFG: DriveConfig = {
  maxSpeedPct: 50,
  defaultSpeedPct: 30,
  turnRatePct: 60,
  rampPctPerSec: 0,
  stopOnFocusLoss: true,
  intentTimeoutMs: 300,
  guardEnabled: false,
  guardCm: 20
};

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Await a promise that depends on fake timers, advancing time until it settles. */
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

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function connected(fw = {}, cfg: Partial<DriveConfig> = {}) {
  const h = simHarness(fw);
  const drive = new DriveController(h.session, h.log, { ...CFG, ...cfg });
  const p = h.session.connect(h.factory, { baudRate: null });
  await tick(400);
  await p;
  await tick(200);
  // Object.assign, not spread: spreading would snapshot the harness getters (fw/sim) and go stale after a reconnect.
  return Object.assign(h, { drive });
}

/** Keep the intent fresh, as the renderer does at 10 Hz. */
async function hold(drive: DriveController, throttle: number, turn: number, ms: number) {
  for (let t = 0; t < ms; t += 100) {
    drive.setIntent({ throttle, turn }, 'keyboard');
    await tick(100);
  }
}

describe('arming', () => {
  it('sends no motion while disarmed, even with input held', async () => {
    const h = await connected();
    await hold(h.drive, 1, 0, 500);
    expect(h.fw.outL).toBe(0);
    expect(h.drive.status.blockReason).toMatch(/Disarmed/);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('drives after arming, within the speed limit', async () => {
    const h = await connected();
    const p = h.drive.arm();
    await tick(50);
    expect(await p).toEqual({ ok: true, value: undefined });
    await hold(h.drive, 1, 0, 300);
    expect(h.fw.outL).toBe(30);
    expect(h.fw.outR).toBe(30);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('refuses to arm when firmware motors are unverified', async () => {
    const h = await connected({ motorsVerified: false });
    const r = await settle(h.drive.arm());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/pin map/);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('refuses to arm while a control is held', async () => {
    const h = await connected();
    h.drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
    const r = await settle(h.drive.arm());
    expect(r.ok).toBe(false);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('speed requests above the ceiling are clamped', async () => {
    const h = await connected();
    h.drive.setSpeed(100);
    expect(h.drive.status.speedPct).toBe(50);
    h.drive.setSpeed(-20);
    expect(h.drive.status.speedPct).toBe(5);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });
});

describe('releasing input', () => {
  it('a normal stop produces a stop command and zero motion', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 300);
    expect((await settle(h.drive.stop())).ok).toBe(true);
    await tick(100);
    expect(h.fw.outL).toBe(0);
    expect(h.fw.state).toBe('A');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('stops when input stops refreshing (renderer hang)', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 300);
    expect(h.fw.outL).toBeGreaterThan(0);
    await tick(500); // no refresh
    expect(h.fw.outL).toBe(0);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('window focus loss stops motion immediately', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 300);
    h.drive.onFocusLost('test blur');
    expect(h.drive.status.commanded).toEqual({ left: 0, right: 0 });
    await tick(30);
    expect(h.fw.outL).toBe(0);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('focus loss is ignored when the operator disabled it, but forced events still stop', async () => {
    const h = await connected({}, { stopOnFocusLoss: false });
    await settle(h.drive.arm());
    h.drive.setIntent({ throttle: 1, turn: 0 }, 'gamepad');
    h.drive.onFocusLost('blur');
    expect(h.drive.status.intent.throttle).toBe(1);
    h.drive.onFocusLost('renderer crashed', true);
    expect(h.drive.status.intent.throttle).toBe(0);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });
});

describe('emergency stop', () => {
  async function armedAndMoving() {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 300);
    expect(h.fw.outL).toBeGreaterThan(0);
    return h;
  }

  it('latches, is acknowledged, and blocks all later drive commands', async () => {
    const h = await armedAndMoving();
    h.drive.emergencyStop('test');
    expect(h.drive.status.estop).toBe('requested');
    await tick(50);
    expect(h.drive.status.estop).toBe('acknowledged');
    expect(h.fw.state).toBe('E');
    await hold(h.drive, 1, 0, 500);
    expect(h.fw.outL).toBe(0);
    const arm = await settle(h.drive.arm());
    expect(arm.ok).toBe(false);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('retries until acknowledged under heavy latency', async () => {
    const h = await armedAndMoving();
    h.sim.latencyMs = 450; // round trip 900 ms > first ack timeout
    h.drive.emergencyStop('test');
    await tick(400);
    expect(h.drive.status.estop).toBe('requested');
    await tick(1500);
    expect(h.drive.status.estop).toBe('acknowledged');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('reports unreachable when there is no link', async () => {
    const h = simHarness();
    const drive = new DriveController(h.session, h.log, CFG);
    drive.emergencyStop('test');
    expect(drive.status.estop).toBe('unreachable');
    expect(h.log.entries().some((e) => e.level === 'CRITICAL' && /unreachable/.test(e.message))).toBe(true);
    await settle(drive.shutdown());
  });

  it('cannot be cleared by ordinary drive commands or a wrong confirmation', async () => {
    const h = await armedAndMoving();
    h.drive.emergencyStop('test');
    await tick(50);
    await hold(h.drive, 1, 0, 200);
    expect((await settle(h.drive.resetEstop('yes'))).ok).toBe(false);
    expect(h.drive.status.estop).toBe('acknowledged');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('requires inputs released, then resets to DISARMED (re-arm needed)', async () => {
    const h = await armedAndMoving();
    h.drive.emergencyStop('test');
    await tick(50);
    h.drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
    expect((await settle(h.drive.resetEstop('RESET'))).ok).toBe(false);
    h.drive.setIntent({ throttle: 0, turn: 0 }, 'keyboard');
    expect((await settle(h.drive.resetEstop('RESET'))).ok).toBe(true);
    expect(h.drive.status.estop).toBe('clear');
    expect(h.fw.state).toBe('D');
    await hold(h.drive, 1, 0, 300);
    expect(h.fw.outL).toBe(0);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('re-asserts the latch after the controller reboots', async () => {
    const h = await armedAndMoving();
    h.drive.emergencyStop('test');
    await tick(50);
    h.sim.inject({ kind: 'reboot' });
    await tick(400);
    expect(h.fw.state).toBe('E');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('e-stop arriving during arming leaves the robot latched', async () => {
    const h = await connected();
    h.sim.latencyMs = 100;
    const a = h.drive.arm();
    h.drive.emergencyStop('test');
    await tick(1500);
    expect((await a).ok).toBe(false);
    expect(h.fw.state).toBe('E');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });
});

describe('communication loss', () => {
  it('firmware stops on its own when host commands stop arriving', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 300);
    expect(h.fw.outL).toBeGreaterThan(0);
    // Host → robot direction goes dark (frames delayed far beyond every timeout).
    const fw = h.fw;
    h.sim.latencyMs = 60_000;
    h.drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
    await tick(400);
    expect(fw.outL).toBe(0); // command watchdog
    await tick(800);
    expect(fw.state).toBe('D'); // link timeout disarmed it
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('link loss on the host zeroes the command and drops armed state', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 200);
    h.sim.inject({ kind: 'unplug' });
    expect(h.drive.status.armed).toBe(false);
    expect(h.drive.status.commanded).toEqual({ left: 0, right: 0 });
    await tick(1500); // reconnects
    expect(h.session.phase).toBe('connected');
    await tick(200);
    expect(h.drive.status.armed).toBe(false); // must re-arm explicitly
    expect(h.fw.state).toBe('D');
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });

  it('a controller restart while driving leaves it disarmed and stationary', async () => {
    const h = await connected();
    await settle(h.drive.arm());
    await hold(h.drive, 1, 0, 200);
    h.sim.inject({ kind: 'reboot' });
    await hold(h.drive, 1, 0, 500);
    expect(h.fw.state).toBe('D');
    expect(h.fw.outL).toBe(0);
    await settle(h.drive.shutdown());
    await settle(h.session.disconnect());
  });
});

describe('UI honesty', () => {
  it('never claims an e-stop was acknowledged without a firmware ack', async () => {
    const h = simHarness();
    const drive = new DriveController(h.session, h.log, CFG);
    const t = new ScriptedTransport((line, tt) => {
      if (line.includes('"hi"')) tt.push('{"t":"hello","pv":1,"fw":"t","hw":"x","mot":1,"imu":0,"wd":300,"mx":100,"tp":100,"gd":0}*' + cs('{"t":"hello","pv":1,"fw":"t","hw":"x","mot":1,"imu":0,"wd":300,"mx":100,"tp":100,"gd":0}') + '\n');
      // acks config but silently ignores est
      const m = line.includes('"cfg"') ? /"s":(\d+)/.exec(line) : null;
      if (m) tt.push(frame(`{"t":"ack","s":${m[1]},"c":"cfg"}`));
    });
    await settle(h.session.connect(() => t, { baudRate: 115200 }));
    drive.emergencyStop('test');
    await tick(1000);
    expect(drive.status.estop).toBe('requested');
    expect(t.written.filter((w) => w.includes('"est"')).length).toBeGreaterThan(1);
    await settle(drive.shutdown());
    await settle(h.session.disconnect());
  });
});

function cs(p: string) {
  let c = 0;
  for (const ch of p) c ^= ch.charCodeAt(0);
  return c.toString(16).toUpperCase().padStart(2, '0');
}
function frame(p: string) {
  return `${p}*${cs(p)}\n`;
}
