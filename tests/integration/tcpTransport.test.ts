/**
 * Wi-Fi transport against a local TCP "bridge" that relays bytes verbatim to the
 * virtual firmware — exactly what firmware/esp32_bridge does with the UNO's UART.
 * Real sockets and real timers.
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
  guardCm: 20
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

/** Bridge emulator: one client at a time, UART = virtual firmware (already booted, like a running UNO). */
async function startBridge() {
  let client: net.Socket | null = null;
  const fw = new VirtualFirmware({ now: () => Date.now(), output: (line) => client?.write(line) });
  const tick = setInterval(() => fw.tick(), 5);
  const server = net.createServer((sock) => {
    if (client) {
      sock.destroy(); // single client, like the real bridge
      return;
    }
    client = sock;
    sock.on('data', (d) => fw.receive(d.toString('latin1')));
    sock.on('close', () => {
      if (client === sock) client = null;
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  cleanup.push(async () => {
    clearInterval(tick);
    client?.destroy();
    server.close();
  });
  return { fw, port, dropClient: () => client?.destroy() };
}

function makeSession() {
  const log = new EventLog();
  const session = new RobotSession(sessionOptions({ autoReconnect: false, maxReconnectAttempts: 0 }), log);
  cleanup.push(() => session.dispose());
  return { session, log };
}

describe('TcpTransport', () => {
  it('handshakes over TCP with a controller that did not reset (no boot hello)', async () => {
    const b = await startBridge();
    await wait(50);
    const { session } = makeSession();
    const res = await session.connect(() => new TcpTransport('127.0.0.1', b.port), { baudRate: null });
    expect(res).toEqual({ ok: true });
    expect(session.status.transport).toBe('tcp');
    expect(session.status.firmware?.protocolVersion).toBe(1);
    await wait(400);
    expect(session.status.telemetryFresh).toBe(true);
    expect(session.status.controllerRestarts).toBe(0);
  });

  it('drives and e-stops end to end over the socket', async () => {
    const b = await startBridge();
    const { session, log } = makeSession();
    const drive = new DriveController(session, log, CFG);
    cleanup.push(() => drive.shutdown());
    await session.connect(() => new TcpTransport('127.0.0.1', b.port), { baudRate: null });
    await wait(300);
    expect((await drive.arm()).ok).toBe(true);
    for (let i = 0; i < 4; i++) {
      drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
      await wait(100);
    }
    expect(b.fw.outL).toBe(30);
    drive.emergencyStop('test');
    await wait(200);
    expect(b.fw.state).toBe('E');
    expect(drive.status.estop).toBe('acknowledged');
  });

  it('reports a dropped Wi-Fi link and the firmware disarms on its own', async () => {
    const b = await startBridge();
    const { session, log } = makeSession();
    const drive = new DriveController(session, log, CFG);
    cleanup.push(() => drive.shutdown());
    const downs: string[] = [];
    session.on('linkDown', (r) => downs.push(r));
    await session.connect(() => new TcpTransport('127.0.0.1', b.port), { baudRate: null });
    await wait(300);
    await drive.arm();
    drive.setIntent({ throttle: 1, turn: 0 }, 'keyboard');
    await wait(150);
    expect(b.fw.outL).toBeGreaterThan(0);
    b.dropClient();
    await wait(200);
    expect(downs.length).toBe(1);
    expect(drive.status.armed).toBe(false);
    await wait(1200);
    expect(b.fw.outL).toBe(0); // command watchdog
    expect(b.fw.state).toBe('D'); // link timeout
  });

  it('gives an actionable message when nothing is listening', async () => {
    const srv = net.createServer();
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as AddressInfo).port;
    await new Promise<void>((r) => srv.close(() => r()));
    await expect(new TcpTransport('127.0.0.1', port).open()).rejects.toThrow(/refused the connection/);
  });

  it('gives an actionable message for an unknown hostname', async () => {
    await expect(new TcpTransport('no-such-robot.invalid', 2323).open()).rejects.toThrow(/Could not find|not reachable/);
  });

  it('a second app is turned away while one is connected', async () => {
    const b = await startBridge();
    const first = makeSession();
    await first.session.connect(() => new TcpTransport('127.0.0.1', b.port), { baudRate: null });
    const second = makeSession();
    const res = await second.session.connect(() => new TcpTransport('127.0.0.1', b.port), { baudRate: null });
    expect(res.ok).toBe(false);
    expect(first.session.isLinkUp).toBe(true);
  });
});
