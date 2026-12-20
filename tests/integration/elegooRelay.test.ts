/**
 * The stock Elegoo ESP32-CAM relay, emulated with the behaviour measured on the
 * real robot (2026-12-01, firmware/uart_diag + probe):
 *   - client → UNO: forwards only the {...} part of what it receives; anything after
 *     '}' (our `*HH\n` tail) is dropped; the client's `{Heartbeat}` echo is consumed.
 *   - UNO → client: buffered and flushed at each '}'.
 *   - sends `{Heartbeat}` about once a second; drops a client that never echoes.
 * The UNO side is the virtual firmware. Real sockets and timers.
 */
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { TcpTransport } from '../../src/main/transports/tcpTransport';
import { RobotSession } from '../../src/main/robot/session';
import { DriveController, type DriveConfig } from '../../src/main/robot/driveController';
import { EventLog } from '../../src/main/logging/eventLog';
import { VirtualFirmware } from '../../src/main/sim/virtualFirmware';
import { sessionOptions } from './helpers';

const CFG: DriveConfig = {
  maxSpeedPct: 50,
  defaultSpeedPct: 30,
  turnRatePct: 60,
  rampPctPerSec: 0,
  stopOnFocusLoss: true,
  intentTimeoutMs: 300,
  guardEnabled: false,
  guardCm: 20,
  driveIntervalMs: 100
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function startElegooRelay(opts: { requireEcho?: boolean } = {}) {
  let client: net.Socket | null = null;
  let up = '';
  const forwardedToUno: string[] = [];
  const fw = new VirtualFirmware({
    now: () => Date.now(),
    output: (bytes) => {
      // UNO → client: flush at every '}'.
      up += bytes;
      let i: number;
      while ((i = up.indexOf('}')) >= 0) {
        client?.write(up.slice(0, i + 1));
        up = up.slice(i + 1);
      }
    }
  });
  const tick = setInterval(() => fw.tick(), 5);
  let missed = 0;
  const hb = setInterval(() => {
    if (!client) return;
    if (opts.requireEcho && ++missed > 3) {
      client.destroy();
      return;
    }
    client.write('{Heartbeat}');
  }, 1000);
  const server = net.createServer((sock) => {
    if (client) return sock.destroy();
    client = sock;
    missed = 0;
    let down = '';
    sock.on('data', (d) => {
      down += d.toString('latin1');
      // Forward only complete {...} segments; drop everything outside braces.
      for (;;) {
        const a = down.indexOf('{');
        if (a < 0) {
          down = '';
          break;
        }
        const b = down.indexOf('}', a);
        if (b < 0) {
          down = down.slice(a);
          break;
        }
        const seg = down.slice(a, b + 1);
        down = down.slice(b + 1);
        if (seg === '{Heartbeat}') {
          missed = 0;
          continue;
        }
        forwardedToUno.push(seg);
        fw.receive(seg);
      }
    });
    sock.on('close', () => {
      if (client === sock) client = null;
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanup.push(() => {
    clearInterval(tick);
    clearInterval(hb);
    client?.destroy();
    server.close();
  });
  return { fw, port: (server.address() as AddressInfo).port, forwardedToUno };
}

function makeSession(framing: 'line' | 'braced') {
  const log = new EventLog();
  const session = new RobotSession(
    sessionOptions({ autoReconnect: false, maxReconnectAttempts: 0, framing, heartbeatMs: 500, handshakeTimeoutMs: 4000 }),
    log
  );
  cleanup.push(() => session.dispose());
  return { session, log };
}

describe('stock Elegoo relay', () => {
  it('line framing cannot get through it (its checksum tail is dropped)', async () => {
    const r = await startElegooRelay();
    const { session } = makeSession('line');
    const res = await session.connect(() => new TcpTransport('127.0.0.1', r.port, 4000, true), { baudRate: null });
    expect(res.ok).toBe(false);
    expect(r.forwardedToUno.every((s) => !s.includes('*'))).toBe(true);
  });

  it('braced framing handshakes, streams telemetry and survives relay heartbeats', async () => {
    const r = await startElegooRelay({ requireEcho: true });
    const { session } = makeSession('braced');
    const res = await session.connect(() => new TcpTransport('127.0.0.1', r.port, 4000, true), { baudRate: null });
    expect(res).toEqual({ ok: true });
    await wait(4500); // > 3 heartbeats: a client that didn't echo would have been dropped
    expect(session.isLinkUp).toBe(true);
    expect(session.status.telemetryFresh).toBe(true);
    expect(session.status.hostMalformedFrames).toBe(0); // heartbeats never reach the parser
    expect(r.fw.bracedReplies).toBe(true);
  }, 15000);

  it('drives, stops on release, and e-stops end to end through the relay', async () => {
    const r = await startElegooRelay();
    const { session, log } = makeSession('braced');
    const drive = new DriveController(session, log, CFG);
    cleanup.push(() => drive.shutdown());
    await session.connect(() => new TcpTransport('127.0.0.1', r.port, 4000, true), { baudRate: null });
    await wait(300);
    expect((await drive.arm()).ok).toBe(true);
    for (let i = 0; i < 5; i++) {
      drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
      await wait(100);
    }
    expect(r.fw.outL).toBe(30);
    drive.setIntent({ throttle: 0, turn: 0 }, 'keyboard');
    await wait(150);
    expect(r.fw.outL).toBe(0);
    drive.emergencyStop('test');
    await wait(400);
    expect(r.fw.state).toBe('E');
    expect(drive.status.estop).toBe('acknowledged');
  });

  it('a heartbeat split across TCP packets is still removed and answered', async () => {
    let echoed = '';
    const server = net.createServer((sock) => {
      sock.on('data', (d) => (echoed += d.toString()));
      sock.write('{Hear');
      setTimeout(() => sock.write('tbeat}'), 30);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    cleanup.push(() => void server.close());
    const port = (server.address() as AddressInfo).port;
    const t = new TcpTransport('127.0.0.1', port, 4000, true);
    let got = '';
    t.onData((c) => (got += c));
    await t.open();
    cleanup.push(() => t.close());
    await wait(150);
    expect(got).toBe('');
    expect(echoed).toBe('{Heartbeat}');
  });
});
