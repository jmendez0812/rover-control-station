import { encodeFrame, MAX_ROBOT_PAYLOAD, firmwareDecodeLineForTests } from './protocolShim';
import type { Transport } from '../../src/main/transports/transport';
import { EventLog } from '../../src/main/logging/eventLog';
import { RobotSession, type SessionOptions } from '../../src/main/robot/session';
import { SimTransport } from '../../src/main/transports/simTransport';
import type { VirtualFirmwareOptions } from '../../src/main/sim/virtualFirmware';

export { encodeFrame, MAX_ROBOT_PAYLOAD };

/** Scriptable transport for protocol-level failure cases. */
export class ScriptedTransport implements Transport {
  readonly kind = 'serial' as const;
  readonly label = 'COM-TEST';
  written: string[] = [];
  closed = false;
  private dataCb: (c: string) => void = () => {};
  private closeCb: (e: Error | null) => void = () => {};
  constructor(private readonly reply: (line: string, t: ScriptedTransport) => void = () => {}) {}
  onData(cb: (c: string) => void) {
    this.dataCb = cb;
  }
  onClose(cb: (e: Error | null) => void) {
    this.closeCb = cb;
  }
  async open() {}
  async close() {
    this.closed = true;
  }
  async write(data: string) {
    this.written.push(data);
    this.reply(data, this);
  }
  push(line: string) {
    this.dataCb(line);
  }
  drop(err = new Error('gone')) {
    this.closeCb(err);
  }
  decoded() {
    return this.written.map((w) => firmwareDecodeLineForTests(w.trimEnd()));
  }
}

export function sessionOptions(over: Partial<SessionOptions> = {}): SessionOptions {
  return {
    handshakeTimeoutMs: 3000,
    autoReconnect: true,
    maxReconnectAttempts: 3,
    initialConfig: () => [{ k: 'wd', v: 250 }],
    ...over
  };
}

export function simHarness(fw: Partial<Omit<VirtualFirmwareOptions, 'now' | 'output'>> = {}, over: Partial<SessionOptions> = {}) {
  const log = new EventLog();
  const session = new RobotSession(sessionOptions(over), log);
  const sims: SimTransport[] = [];
  const factory = () => {
    const t = new SimTransport({ bootDelayMs: 100, firmware: fw });
    sims.push(t);
    return t;
  };
  return {
    log,
    session,
    factory,
    sims,
    get sim() {
      return sims[sims.length - 1];
    },
    get fw() {
      const f = sims[sims.length - 1]?.firmware;
      if (!f) throw new Error('no firmware running');
      return f;
    }
  };
}
