import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeFrame, MAX_ROBOT_PAYLOAD, ScriptedTransport, sessionOptions, simHarness } from './helpers';
import { RobotSession } from '../../src/main/robot/session';
import { EventLog } from '../../src/main/logging/eventLog';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('connection lifecycle (simulator)', () => {
  it('connects only after a valid handshake, then streams telemetry', async () => {
    const h = simHarness();
    const phases: string[] = [];
    h.session.on('status', (s) => phases.push(s.phase));
    const p = h.session.connect(h.factory, { baudRate: null });
    expect(h.session.phase).toBe('connecting');
    await tick(300);
    expect(await p).toEqual({ ok: true });
    expect(h.session.phase).toBe('connected');
    expect(h.session.status.firmware).toMatchObject({ protocolVersion: 1, motorsVerified: true, watchdogMs: 250 });
    await tick(300);
    expect(h.session.status.telemetryFresh).toBe(true);
    expect(h.session.status.latencyMs).not.toBeNull();
    expect(phases[0]).toBe('connecting');
    expect(h.fw.watchdogMs).toBe(250); // initial config was pushed
    await h.session.disconnect();
  });

  it('refuses a second concurrent connect', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    const second = await h.session.connect(h.factory, { baudRate: null });
    expect(second.ok).toBe(false);
    await tick(300);
    await p;
    expect(h.sims).toHaveLength(1);
    await h.session.disconnect();
  });

  it('marks the link degraded when telemetry stops, and recovers', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    h.sim.inject({ kind: 'dropTelemetry', enabled: true });
    await tick(1300);
    expect(h.session.phase).toBe('degraded');
    expect(h.session.status.telemetryFresh).toBe(false);
    h.sim.inject({ kind: 'dropTelemetry', enabled: false });
    await tick(300);
    expect(h.session.phase).toBe('connected');
    await h.session.disconnect();
  });

  it('counts malformed frames without dropping the link', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    h.sim.inject({ kind: 'malformedBurst' });
    await tick(100);
    expect(h.session.status.hostMalformedFrames).toBeGreaterThanOrEqual(3);
    expect(h.session.phase).toBe('connected');
    await h.session.disconnect();
  });

  it('reconnects after an unplug with bounded backoff', async () => {
    const h = simHarness();
    const downs: string[] = [];
    h.session.on('linkDown', (r) => downs.push(r));
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    h.sim.inject({ kind: 'unplug' });
    expect(downs).toHaveLength(1);
    expect(h.session.phase).toBe('reconnecting');
    await tick(1500);
    expect(h.session.phase).toBe('connected');
    expect(h.session.status.totalReconnects).toBe(1);
    expect(h.sims).toHaveLength(2);
    await h.session.disconnect();
  });

  it('detects a silent (frozen) controller and reconnects', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    h.sim.inject({ kind: 'freezeFirmware', enabled: true });
    await tick(2700);
    expect(['reconnecting', 'connected']).toContain(h.session.phase);
    expect(h.log.entries().some((e) => e.message.startsWith('Link lost'))).toBe(true);
    await h.session.disconnect();
  });

  it('gives up after the configured number of attempts', async () => {
    const log = new EventLog();
    const session = new RobotSession(sessionOptions({ maxReconnectAttempts: 2, handshakeTimeoutMs: 1000 }), log);
    let n = 0;
    const factory = () => {
      n++;
      return new ScriptedTransport(
        n === 1
          ? (line, t) => {
              if (line.includes('"hi"')) t.push(encodeFrame(HELLO, MAX_ROBOT_PAYLOAD));
              if (line.includes('"cfg"')) t.push(encodeFrame({ t: 'ack', s: seqOf(line), c: 'cfg' }, MAX_ROBOT_PAYLOAD));
            }
          : () => {}
      );
    };
    const p = session.connect(factory, { baudRate: 115200 });
    await tick(100);
    await p;
    expect(session.phase).toBe('connected');
    await tick(3000); // no telemetry/pongs → link lost
    await tick(1000 + 1100 + 2000 + 1100 + 500);
    expect(session.phase).toBe('error');
    expect(session.status.error).toMatch(/after 2 attempts/);
    const timersBefore = vi.getTimerCount();
    await tick(20000);
    expect(n).toBe(3); // 1 initial + 2 retries, no more
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBefore);
  });

  it('detects a controller restart and re-pushes runtime config', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    let restarts = 0;
    h.session.on('controllerRestarted', () => restarts++);
    h.sim.inject({ kind: 'reboot' });
    await tick(300);
    expect(restarts).toBe(1);
    expect(h.session.status.controllerRestarts).toBe(1);
    expect(h.fw.watchdogMs).toBe(250);
    expect(h.log.entries().some((e) => e.level === 'CRITICAL' && /restarted/.test(e.message))).toBe(true);
    await h.session.disconnect();
  });

  it('cleans up every timer on disconnect', async () => {
    const h = simHarness();
    const p = h.session.connect(h.factory, { baudRate: null });
    await tick(400);
    await p;
    await h.session.disconnect();
    expect(h.session.phase).toBe('disconnected');
    expect(vi.getTimerCount()).toBe(0);
  });
});

const HELLO = { t: 'hello', pv: 1, fw: 't', hw: 'test', mot: 1, imu: 0, wd: 300, mx: 100, tp: 100, gd: 0 };
function seqOf(line: string): number {
  return Number(/"s":(\d+)/.exec(line)?.[1] ?? -1);
}

describe('handshake failures', () => {
  it('rejects a protocol version mismatch', async () => {
    const session = new RobotSession(sessionOptions(), new EventLog());
    const t = new ScriptedTransport((line, tt) => {
      if (line.includes('"hi"')) tt.push(encodeFrame({ ...HELLO, pv: 2 }, MAX_ROBOT_PAYLOAD));
    });
    const res = await session.connect(() => t, { baudRate: 115200 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Protocol mismatch/);
    expect(session.phase).toBe('error');
    expect(t.closed).toBe(true);
  });

  it('times out when nothing valid answers (wrong firmware / baud)', async () => {
    const session = new RobotSession(sessionOptions({ handshakeTimeoutMs: 2000 }), new EventLog());
    const t = new ScriptedTransport((_l, tt) => tt.push('ÿþ garbage at wrong baud\n'));
    const p = session.connect(() => t, { baudRate: 9600 });
    await tick(2500);
    const res = await p;
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/No valid response/);
    expect(t.closed).toBe(true);
    expect(t.decoded().every((m) => m?.t === 'hi')).toBe(true); // nothing but handshakes was sent
  });

  it('never reports connected just because the port opened', async () => {
    const session = new RobotSession(sessionOptions({ handshakeTimeoutMs: 1000 }), new EventLog());
    const t = new ScriptedTransport();
    const p = session.connect(() => t, { baudRate: 115200 });
    await tick(500);
    expect(session.phase).toBe('connecting');
    await tick(600);
    await p;
    expect(session.phase).toBe('error');
  });
});
