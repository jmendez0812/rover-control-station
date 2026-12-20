/**
 * RobotSession — owns exactly one transport at a time and turns its byte
 * stream into a supervised, validated message link.
 *
 * Responsibilities: connection lifecycle, handshake (`hi` → `hello`), protocol
 * version check, heartbeat + latency, telemetry freshness, bounded reconnect,
 * ack/err correlation, controller-restart detection. It never decides to move
 * the robot; the DriveController does that on top of this link.
 */
import { Emitter } from '@shared/emitter';
import {
  LineFramer,
  MAX_ROBOT_PAYLOAD,
  PROTOCOL_VERSION,
  TIMING,
  decodeFrame,
  encodeHostMessage,
  nextSeq,
  parseRobotRecord,
  type CfgKey,
  type Framing,
  type HelloMessage,
  type HostMessage,
  type RobotMessage,
  type TelemetryMessage
} from '@shared/protocol';
import type { ConnectionPhase, ConnectionStatus, FirmwareInfo } from '@shared/types';
import type { Transport } from '../transports/transport';
import type { EventLog } from '../logging/eventLog';

export interface SessionOptions {
  handshakeTimeoutMs: number;
  autoReconnect: boolean;
  maxReconnectAttempts: number;
  /** Runtime parameters pushed after every handshake (they reset on controller reboot). */
  initialConfig: () => Array<{ k: CfgKey; v: number }>;
  /** 'braced' for the stock Elegoo Wi-Fi relay, which forwards only `{...}`. Default 'line'. */
  framing?: Framing;
  /** `png` interval. Default 250 ms; slower links (9600 baud relay) use more. */
  heartbeatMs?: number;
}

export type AckResult = { ok: true } | { ok: false; code: string };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type OutboundMessage = DistributiveOmit<HostMessage, 's'>;

type SessionEvents = {
  status: (s: ConnectionStatus) => void;
  telemetry: (t: TelemetryMessage, at: number) => void;
  message: (m: RobotMessage) => void;
  /** Fired after every successful handshake, including reconnects and restarts. */
  ready: (fw: FirmwareInfo) => void;
  /** The link is gone (unplug, timeout, user disconnect). Drive state must be reset. */
  linkDown: (reason: string) => void;
  controllerRestarted: () => void;
  robotEvent: (code: string) => void;
};

const BACKOFF_MS = [1000, 2000, 4000, 8000];
const SUPERVISE_MS = 100;
const ACK_TIMEOUT_MS = 800;

export class RobotSession extends Emitter<SessionEvents> {
  private transport: Transport | null = null;
  private framer: LineFramer;
  private seq = 0;
  /** Incremented on every connect/disconnect; stale async continuations compare against it. */
  private generation = 0;
  private handshakeResolve: ((hello: HelloMessage) => void) | null = null;
  private pendingAcks = new Map<number, { type: string; resolve: (r: AckResult) => void; timer: ReturnType<typeof setTimeout> }>();
  private pendingPings = new Map<number, number>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private superviseTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUptimeMs: number | null = null;
  private factory: (() => Transport) | null = null;

  private st: ConnectionStatus = {
    phase: 'disconnected',
    transport: null,
    port: null,
    baudRate: null,
    error: null,
    degradedReason: null,
    reconnectAttempt: 0,
    maxReconnectAttempts: 0,
    connectedAt: null,
    lastRxAt: null,
    lastTelemetryAt: null,
    telemetryFresh: false,
    latencyMs: null,
    hostMalformedFrames: 0,
    hostInvalidMessages: 0,
    totalReconnects: 0,
    controllerRestarts: 0,
    firmware: null,
    lastAck: null,
    lastError: null
  };

  constructor(
    private opts: SessionOptions,
    private readonly log: EventLog
  ) {
    super();
    this.framer = new LineFramer(
      (line) => this.onLine(line),
      () => this.onMalformed('too_long')
    );
  }

  get status(): ConnectionStatus {
    return { ...this.st };
  }

  get phase(): ConnectionPhase {
    return this.st.phase;
  }

  /** True when commands can be sent and are expected to arrive. */
  get isLinkUp(): boolean {
    return this.st.phase === 'connected' || this.st.phase === 'degraded';
  }

  setOptions(opts: SessionOptions): void {
    this.opts = opts;
    this.st.maxReconnectAttempts = opts.maxReconnectAttempts;
  }

  // ------------------------------------------------------------ lifecycle

  async connect(factory: () => Transport, meta: { baudRate: number | null }): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.st.phase !== 'disconnected' && this.st.phase !== 'error') {
      return { ok: false, error: `Already ${this.st.phase}. Disconnect first.` };
    }
    this.factory = factory;
    const gen = ++this.generation;
    this.st.totalReconnects = 0;
    this.st.controllerRestarts = 0;
    this.st.hostMalformedFrames = 0;
    this.st.hostInvalidMessages = 0;
    this.st.maxReconnectAttempts = this.opts.maxReconnectAttempts;
    this.st.baudRate = meta.baudRate;
    this.setPhase('connecting', { error: null, reconnectAttempt: 0 });
    const res = await this.attempt(gen);
    if (gen !== this.generation) return { ok: false, error: 'Connection attempt was cancelled.' };
    if (!res.ok) {
      this.setPhase('error', { error: res.error });
      return res;
    }
    return { ok: true };
  }

  async disconnect(reason = 'User disconnected'): Promise<void> {
    const wasUp = this.st.phase !== 'disconnected';
    this.generation++;
    this.clearTimers();
    this.failPendingAcks('disconnected');
    const t = this.transport;
    this.transport = null;
    if (t) {
      try {
        await t.close();
      } catch (err) {
        this.log.warn('connection', `Error while closing port: ${(err as Error).message}`);
      }
    }
    this.st.firmware = null;
    this.st.telemetryFresh = false;
    this.st.connectedAt = null;
    this.setPhase('disconnected', { error: null, degradedReason: null, reconnectAttempt: 0 });
    if (wasUp) this.emit('linkDown', reason);
  }

  /** One open + handshake. Leaves the session connected on success, closed on failure. */
  private async attempt(gen: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const factory = this.factory;
    if (!factory) return { ok: false, error: 'No transport configured.' };
    let t: Transport;
    try {
      t = factory();
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    this.framer.reset();
    this.lastUptimeMs = null;
    // Freshness is per connection: stale timestamps from a previous link would
    // otherwise report "telemetry stale" right after every reconnect.
    this.st.lastRxAt = null;
    this.st.lastTelemetryAt = null;
    this.st.latencyMs = null;
    t.onData((chunk) => {
      if (this.transport === t) this.framer.push(chunk);
    });
    t.onClose((err) => {
      if (this.transport === t) this.handleLinkLoss(`Port closed: ${err?.message ?? 'unknown reason'}`);
    });
    this.st.transport = t.kind;
    this.st.port = t.label;

    try {
      await t.open();
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    if (gen !== this.generation) {
      await t.close().catch(() => undefined);
      return { ok: false, error: 'cancelled' };
    }
    this.transport = t;
    this.log.info('connection', `Port opened: ${t.label}. Waiting for controller handshake…`);

    const hello = await this.handshake(gen);
    if (gen !== this.generation) return { ok: false, error: 'cancelled' };
    if (!hello.ok) {
      this.transport = null;
      await t.close().catch(() => undefined);
      return hello;
    }

    this.applyHello(hello.hello, true);
    this.expectBootEvent = true;
    this.startTimers();
    this.st.connectedAt = Date.now();
    this.setPhase('connected', { error: null, degradedReason: null, reconnectAttempt: 0 });
    await this.pushInitialConfig();
    if (gen !== this.generation) return { ok: false, error: 'cancelled' };
    const fw = this.st.firmware;
    if (fw) this.emit('ready', fw);
    return { ok: true };
  }

  private handshake(gen: number): Promise<{ ok: true; hello: HelloMessage } | { ok: false; error: string }> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: { ok: true; hello: HelloMessage } | { ok: false; error: string }) => {
        if (done) return;
        done = true;
        clearInterval(retry);
        clearTimeout(deadline);
        this.handshakeResolve = null;
        resolve(r);
      };
      this.handshakeResolve = (hello) => {
        if (hello.pv !== PROTOCOL_VERSION) {
          finish({
            ok: false,
            error: `Protocol mismatch: controller speaks v${hello.pv}, app speaks v${PROTOCOL_VERSION}. Re-upload the matching firmware.`
          });
        } else finish({ ok: true, hello });
      };
      const retry = setInterval(() => {
        if (gen !== this.generation) return finish({ ok: false, error: 'cancelled' });
        this.send({ t: 'hi' });
      }, TIMING.handshakeRetryMs);
      const deadline = setTimeout(() => {
        finish({
          ok: false,
          error:
            gen !== this.generation
              ? 'cancelled'
              : 'No valid response from the controller. Check that the Rover firmware is uploaded, the baud rate matches, ' +
                'and the ESP32-CAM serial link is not sharing the UNO UART (see docs/HARDWARE.md).'
        });
      }, this.opts.handshakeTimeoutMs);
      this.send({ t: 'hi' });
    });
  }

  private applyHello(h: HelloMessage, announce: boolean): void {
    if (!announce) {
      // Refresh identity silently; runtime cfg values in a late hello may predate our pushes.
      if (this.st.firmware) {
        this.st.firmware.motorsVerified = h.mot === 1;
        this.st.firmware.imuDetected = h.imu === 1;
      }
      return;
    }
    this.st.firmware = {
      protocolVersion: h.pv,
      firmwareVersion: h.fw,
      hardwareProfile: h.hw,
      motorsVerified: h.mot === 1,
      imuDetected: h.imu === 1,
      watchdogMs: h.wd,
      maxMotorPct: h.mx,
      telemetryPeriodMs: h.tp,
      guardCm: h.gd
    };
    this.log.info('connection', `Controller identified: ${h.hw} firmware ${h.fw} (protocol v${h.pv})`, {
      motorsVerified: h.mot === 1,
      imu: h.imu === 1
    });
    if (h.mot !== 1) {
      this.log.warn('safety', 'Firmware reports the motor pin map is NOT verified: motion is disabled in firmware. See docs/HARDWARE.md §3.');
    }
  }

  private async pushInitialConfig(): Promise<void> {
    for (const { k, v } of this.opts.initialConfig()) {
      const r = await this.request({ t: 'cfg', k, v });
      if (!r.ok) this.log.error('config', `Controller rejected cfg ${k}=${v} (${r.code})`);
      else if (this.st.firmware) this.updateFirmwareCfg(k, v);
    }
  }

  private updateFirmwareCfg(k: CfgKey, v: number): void {
    const fw = this.st.firmware;
    if (!fw) return;
    if (k === 'wd') fw.watchdogMs = v;
    if (k === 'mx') fw.maxMotorPct = v;
    if (k === 'tp') fw.telemetryPeriodMs = v;
    if (k === 'gd') fw.guardCm = v;
    this.emitStatus();
  }

  // ---------------------------------------------------------- link loss

  private handleLinkLoss(reason: string): void {
    if (this.st.phase === 'disconnected' || this.st.phase === 'reconnecting' || this.st.phase === 'error') return;
    if (this.st.phase === 'connecting') return; // the in-flight attempt will fail on its own
    this.log.error('connection', `Link lost: ${reason}`);
    const gen = ++this.generation;
    this.clearTimers();
    this.failPendingAcks('link lost');
    const t = this.transport;
    this.transport = null;
    void t?.close().catch(() => undefined);
    this.st.firmware = null;
    this.st.telemetryFresh = false;
    this.emit('linkDown', reason);

    if (this.opts.autoReconnect && this.opts.maxReconnectAttempts > 0) {
      this.scheduleReconnect(gen, 1);
    } else {
      this.setPhase('error', { error: `Link lost: ${reason}` });
    }
  }

  private scheduleReconnect(gen: number, attemptNo: number): void {
    if (attemptNo > this.opts.maxReconnectAttempts) {
      this.setPhase('error', { error: `Reconnect failed after ${this.opts.maxReconnectAttempts} attempts.`, reconnectAttempt: 0 });
      this.log.error('connection', 'Giving up on reconnect. Check the cable and controller, then connect manually.');
      return;
    }
    const delay = BACKOFF_MS[Math.min(attemptNo - 1, BACKOFF_MS.length - 1)];
    this.setPhase('reconnecting', { reconnectAttempt: attemptNo });
    this.log.info('connection', `Reconnect attempt ${attemptNo}/${this.opts.maxReconnectAttempts} in ${delay / 1000}s`);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (gen !== this.generation) return;
      const res = await this.attempt(gen);
      if (gen !== this.generation) return;
      if (res.ok) {
        this.st.totalReconnects++;
        this.log.info('connection', 'Reconnected.');
      } else {
        this.log.warn('connection', `Reconnect attempt ${attemptNo} failed: ${res.error}`);
        this.scheduleReconnect(gen, attemptNo + 1);
      }
    }, delay);
  }

  // -------------------------------------------------------------- sending

  /** Encode and write. Returns the sequence number, or null if not written. */
  send(msg: OutboundMessage): number | null {
    return this.sendWith(msg);
  }

  /**
   * Encode and write. `beforeWrite` runs after the sequence number is assigned but
   * before any byte leaves, so reply correlation is registered even if the
   * transport answers synchronously.
   */
  private sendWith(msg: OutboundMessage, beforeWrite?: (seq: number) => void): number | null {
    const t = this.transport;
    if (!t) return null;
    this.seq = nextSeq(this.seq);
    const s = this.seq;
    let line: string;
    try {
      // Key order matches docs/PROTOCOL.md and the conformance vectors: t, s, then payload.
      const { t: type, ...payload } = msg;
      line = encodeHostMessage({ t: type, s, ...payload } as HostMessage, this.opts.framing ?? 'line');
    } catch (err) {
      this.log.error('protocol', `Refusing to send invalid message: ${(err as Error).message}`);
      return null;
    }
    beforeWrite?.(s);
    t.write(line).catch((err: Error) => {
      this.log.logThrottled('write-fail', 2000, 'ERROR', 'connection', `Write failed: ${err.message}`);
    });
    return s;
  }

  /** Send a message that the firmware acknowledges, and wait for ack/err/timeout. */
  request(msg: OutboundMessage, timeoutMs = ACK_TIMEOUT_MS): Promise<AckResult> {
    if (!this.transport) return Promise.resolve({ ok: false, code: 'not connected' });
    return new Promise((resolve) => {
      const s = this.sendWith(msg, (seq) => {
        const timer = setTimeout(() => {
          this.pendingAcks.delete(seq);
          resolve({ ok: false, code: 'timeout' });
        }, timeoutMs);
        this.pendingAcks.set(seq, { type: msg.t, resolve, timer });
      });
      if (s === null) resolve({ ok: false, code: 'send failed' });
    });
  }

  private failPendingAcks(code: string): void {
    for (const [, p] of this.pendingAcks) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, code });
    }
    this.pendingAcks.clear();
    this.pendingPings.clear();
  }

  // ------------------------------------------------------------ receiving

  private onMalformed(reason: string, sample?: string): void {
    // Bytes before the handshake completes are not link errors: boot output at the
    // wrong baud (USB), or a stale partial frame the Elegoo relay buffered while no
    // client was connected. Count only once the conversation has actually started.
    if (this.handshakeResolve) return;
    this.st.hostMalformedFrames++;
    this.log.logThrottled('malformed', 3000, 'WARNING', 'protocol', `Malformed frame from controller (${reason})`, {
      sample: sample ? sample.slice(0, 60) : null,
      total: this.st.hostMalformedFrames
    });
  }

  private onLine(raw: string): void {
    const line = raw.replace(/\r$/, '');
    if (line.length === 0) return;
    const dec = decodeFrame(line, MAX_ROBOT_PAYLOAD);
    if (!dec.ok) return this.onMalformed(dec.reason, line);
    const parsed = parseRobotRecord(dec.record);
    if (!parsed.ok) {
      this.st.hostInvalidMessages++;
      const detail = parsed.reason === 'invalid_fields' ? parsed.detail : 'unknown type';
      this.log.logThrottled(`invalid-${parsed.type}`, 3000, 'WARNING', 'protocol', `Ignored invalid "${parsed.type}" message: ${detail}`);
      return;
    }
    const now = Date.now();
    this.st.lastRxAt = now;
    this.handleMessage(parsed.msg, now);
  }

  private handleMessage(m: RobotMessage, now: number): void {
    switch (m.t) {
      case 'hello':
        if (this.handshakeResolve) {
          this.handshakeResolve(m);
        } else if (this.isLinkUp) {
          // A late reply to a retried `hi`, or part of a reboot (which `evt boot` reports).
          // A hello alone is NOT treated as a restart.
          this.applyHello(m, false);
        }
        break;
      case 'tel':
        if (!this.isLinkUp) break;
        this.expectBootEvent = false;
        if (this.lastUptimeMs !== null && m.ms + 500 < this.lastUptimeMs) {
          this.onControllerRestart(`uptime went backwards (${this.lastUptimeMs} → ${m.ms} ms)`);
        }
        this.lastUptimeMs = m.ms;
        this.st.lastTelemetryAt = now;
        if (!this.st.telemetryFresh) {
          this.st.telemetryFresh = true;
          this.emitStatus();
        }
        this.emit('telemetry', m, now);
        break;
      case 'ack': {
        this.st.lastAck = { type: m.c, seq: m.s, at: now };
        const p = this.pendingAcks.get(m.s);
        if (p) {
          clearTimeout(p.timer);
          this.pendingAcks.delete(m.s);
          p.resolve({ ok: true });
        }
        break;
      }
      case 'err': {
        this.st.lastError = { type: m.c, code: m.e, seq: m.s, at: now };
        const p = m.s >= 0 ? this.pendingAcks.get(m.s) : undefined;
        if (p) {
          clearTimeout(p.timer);
          this.pendingAcks.delete(m.s);
          p.resolve({ ok: false, code: m.e });
        } else if (m.e === 'frame') {
          this.log.logThrottled('fw-frame', 3000, 'WARNING', 'protocol', 'Controller rejected a corrupted frame from the app (UART noise or a second device on the serial line?)');
        } else {
          this.log.logThrottled(`fw-err-${m.c}-${m.e}`, 2000, 'WARNING', 'protocol', `Controller rejected "${m.c}": ${m.e}`);
        }
        break;
      }
      case 'pong': {
        const sent = this.pendingPings.get(m.s);
        if (sent !== undefined) {
          this.pendingPings.delete(m.s);
          this.st.latencyMs = now - sent;
        }
        break;
      }
      case 'evt':
        if (m.e === 'boot') {
          // The UNO resets when the port opens, so the boot event that follows the
          // handshake hello is expected. Any later boot event is a real restart.
          if (this.expectBootEvent) this.expectBootEvent = false;
          else if (this.isLinkUp && !this.handshakeResolve) this.onControllerRestart('controller reported boot');
        } else this.emit('robotEvent', m.e);
        break;
    }
    this.emit('message', m);
  }

  /** True between handshake completion and the first telemetry frame. */
  private expectBootEvent = false;
  private restartHandledAt = 0;
  private onControllerRestart(why: string): void {
    const now = Date.now();
    // hello + evt boot + uptime reset all describe the same reboot; count it once.
    if (now - this.restartHandledAt < 1500) return;
    this.restartHandledAt = now;
    this.st.controllerRestarts++;
    this.lastUptimeMs = null;
    this.log.critical('safety', `Controller restarted unexpectedly (${why}). Possible brownout under motor load or a reset. It is now DISARMED with default settings.`);
    this.emit('controllerRestarted');
    void this.pushInitialConfig().then(() => {
      if (this.st.firmware) this.emit('ready', this.st.firmware);
    });
  }

  // ---------------------------------------------------------- supervision

  private startTimers(): void {
    this.clearTimers();
    this.heartbeatTimer = setInterval(() => {
      const s = this.send({ t: 'png' });
      if (s !== null) {
        this.pendingPings.set(s, Date.now());
        if (this.pendingPings.size > 16) {
          const oldest = this.pendingPings.keys().next().value;
          if (oldest !== undefined) this.pendingPings.delete(oldest);
        }
      }
    }, this.opts.heartbeatMs ?? TIMING.heartbeatIntervalMs);
    this.superviseTimer = setInterval(() => this.supervise(), SUPERVISE_MS);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.superviseTimer) clearInterval(this.superviseTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = this.superviseTimer = this.reconnectTimer = null;
  }

  private supervise(): void {
    if (!this.isLinkUp) return;
    const now = Date.now();
    const lastRx = this.st.lastRxAt ?? this.st.connectedAt ?? now;
    if (now - lastRx > TIMING.linkLostMs) {
      this.handleLinkLoss(`no valid data for ${Math.round((now - lastRx) / 100) / 10}s`);
      return;
    }
    const lastTel = this.st.lastTelemetryAt ?? this.st.connectedAt ?? now;
    const stale = now - lastTel > TIMING.telemetryStaleMs;
    if (stale && this.st.telemetryFresh) {
      this.st.telemetryFresh = false;
      this.log.warn('telemetry', 'Telemetry is stale (no frame for over 1 s).');
    }
    if (stale && this.st.phase === 'connected') {
      this.setPhase('degraded', { degradedReason: 'Telemetry stale' });
    } else if (!stale && this.st.phase === 'degraded') {
      this.log.info('telemetry', 'Telemetry recovered.');
      this.setPhase('connected', { degradedReason: null });
    }
  }

  // ---------------------------------------------------------------- status

  private setPhase(phase: ConnectionPhase, patch: Partial<ConnectionStatus> = {}): void {
    const prev = this.st.phase;
    Object.assign(this.st, patch, { phase });
    if (prev !== phase) {
      this.log.debug('connection', `Phase ${prev} → ${phase}`);
      if (phase === 'connected' && prev !== 'degraded') this.log.info('connection', `Connected via ${this.st.transport} (${this.st.port}).`);
    }
    this.emitStatus();
  }

  private emitStatus(): void {
    this.emit('status', this.status);
  }

  async dispose(): Promise<void> {
    await this.disconnect('Application shutting down');
    this.removeAllListeners();
  }
}
