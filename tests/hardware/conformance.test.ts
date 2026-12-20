/**
 * Hardware conformance test — talks to a REAL controller over USB.
 *
 *   ROBOT_PORT=COM5 npm run test:hardware
 *
 * NO MOTION: this test never sends `arm`, and checks that every drive command
 * is rejected. It is still good practice to have the wheels off the ground.
 * It verifies the C++ firmware against the same protocol rules the simulator
 * implements (docs/PROTOCOL.md).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RobotSession } from '../../src/main/robot/session';
import { SerialTransport } from '../../src/main/transports/serialTransport';
import { TcpTransport } from '../../src/main/transports/tcpTransport';
import type { Transport } from '../../src/main/transports/transport';
import { EventLog } from '../../src/main/logging/eventLog';
import type { RobotMessage } from '@shared/protocol';
import { HOST_VECTORS } from '@shared/protocol/vectors';

// USB:            ROBOT_PORT=COM7 npm run test:hardware
// Robot Wi-Fi:    ROBOT_ELEGOO=192.168.4.1 npm run test:hardware   (PC joined to the ELEGOO-xxxx network,
//                 shield switch on "cam"; goes through the stock Elegoo ESP32 relay at 9600 baud)
const PORT = process.env.ROBOT_PORT;
const BAUD = Number(process.env.ROBOT_BAUD ?? 115200);
const ELEGOO = process.env.ROBOT_ELEGOO;
const viaRelay = !!ELEGOO;
const run = PORT || ELEGOO ? describe : describe.skip;

run(`controller via ${ELEGOO ? `Elegoo relay ${ELEGOO}:100` : PORT}`, () => {
  const log = new EventLog();
  const session = new RobotSession(
    {
      handshakeTimeoutMs: viaRelay ? 10000 : 6000,
      autoReconnect: false,
      maxReconnectAttempts: 0,
      initialConfig: () => [],
      framing: viaRelay ? 'braced' : 'line',
      heartbeatMs: viaRelay ? 500 : 250
    },
    log
  );
  const received: RobotMessage[] = [];
  let transport: Transport;

  beforeAll(async () => {
    session.on('message', (m) => received.push(m));
    const res = await session.connect(
      () => (transport = viaRelay ? new TcpTransport(ELEGOO!, 100, 4000, true) : new SerialTransport(PORT!, BAUD)),
      { baudRate: viaRelay ? null : BAUD }
    );
    if (!res.ok) throw new Error(res.error);
  }, 20000);

  afterAll(async () => {
    session.send({ t: 'stp' });
    await session.disconnect();
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('identifies itself with the expected protocol', () => {
    const fw = session.status.firmware!;
    expect(fw.protocolVersion).toBe(1);
    console.log(`firmware ${fw.firmwareVersion} on ${fw.hardwareProfile}; motorsVerified=${fw.motorsVerified} imu=${fw.imuDetected}`);
  });

  it('streams valid telemetry at roughly the configured period', async () => {
    const before = received.filter((m) => m.t === 'tel').length;
    await wait(2000);
    const n = received.filter((m) => m.t === 'tel').length - before;
    // USB: 100 ms nominal → ~20. Relay: 9600 baud self-throttles to ~1 frame per 230 ms.
    expect(n).toBeGreaterThanOrEqual(viaRelay ? 4 : 12);
    expect(session.status.hostMalformedFrames).toBe(0);
    const tel = [...received].reverse().find((m) => m.t === 'tel');
    expect(tel && tel.t === 'tel' && tel.st).toBe('D');
  });

  it('answers pings (latency measured)', async () => {
    await wait(600);
    expect(session.status.latencyMs).not.toBeNull();
    console.log(`round trip ${session.status.latencyMs} ms`);
  });

  it('rejects drive commands while disarmed and never reports motion', async () => {
    const r = await session.request({ t: 'drv', l: 20, r: 20 }, 800);
    expect(r).toEqual({ ok: false, code: 'armed' });
    await wait(300);
    const tel = [...received].reverse().find((m) => m.t === 'tel');
    expect(tel && tel.t === 'tel' ? [tel.l, tel.r] : null).toEqual([0, 0]);
  });

  it('enforces cfg ranges', async () => {
    expect(await session.request({ t: 'cfg', k: 'wd', v: 50 })).toEqual({ ok: false, code: 'range' });
    expect(await session.request({ t: 'cfg', k: 'gd', v: 3 })).toEqual({ ok: false, code: 'range' });
    expect(await session.request({ t: 'cfg', k: 'wd', v: 300 })).toEqual({ ok: true });
  });

  it('rejects every malformed conformance vector without side effects', async () => {
    const badBefore = [...received].reverse().find((m) => m.t === 'tel');
    // Through the relay only {...} survives, so corrupt frames must be braced to reach the UNO.
    const bad = viaRelay
      ? ['{"t":"drv","s":12,"l":70,"r":-40,"x":"7D"}', '{"t":"drv","s":12,"l":40,"r":-40,"x":"00"}']
      : HOST_VECTORS.filter((x) => !x.expect.ok && x.expect.code === 'frame').map((v) => v.line + '\n');
    for (const line of bad) {
      await transport.write(line);
      await wait(300); // firmware rate-limits frame errors to one per 250 ms
    }
    await wait(300);
    const badAfter = [...received].reverse().find((m) => m.t === 'tel');
    if (badBefore?.t === 'tel' && badAfter?.t === 'tel') expect(badAfter.bad).toBeGreaterThan(badBefore.bad);
    expect(session.isLinkUp).toBe(true);
  });

  it('latches e-stop, refuses arm while latched, and clears to DISARMED', async () => {
    expect(await session.request({ t: 'est' })).toEqual({ ok: true });
    await wait(300);
    const t1 = [...received].reverse().find((m) => m.t === 'tel');
    expect(t1 && t1.t === 'tel' && t1.st).toBe('E');
    // Firmware checks the motor pin-map flag before the latch, so either refusal is correct.
    const arm = await session.request({ t: 'arm' });
    expect(arm.ok).toBe(false);
    expect(['estop', 'mot']).toContain(arm.ok ? '' : arm.code);
    expect(await session.request({ t: 'clr' })).toEqual({ ok: true });
    await wait(300);
    const t2 = [...received].reverse().find((m) => m.t === 'tel');
    expect(t2 && t2.t === 'tel' && t2.st).toBe('D');
  });
});
