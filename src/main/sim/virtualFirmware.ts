/**
 * TypeScript twin of firmware/uno_controller/uno_controller.ino.
 * Mirrors the state machine, watchdog, link timeout, collision guard, error
 * rate-limiting and telemetry format so the app can be developed and tested
 * without hardware. Behavioural differences from the C++ must be treated as bugs.
 */
import { encodeFrame, encodeFrameBraced, type FlatRecord } from '@shared/protocol/codec';
import { firmwareDecodeBraced, firmwareDecodeLine, firmwareHasBracedSuffix } from '@shared/protocol/strictParser';
import { CFG_RANGES, MAX_ROBOT_PAYLOAD, PROTOCOL_VERSION } from '@shared/protocol/constants';
import { SimWorld } from './simWorld';

const RX_BUF = 96 + 4;
const LINK_TIMEOUT_MS = 1000;
const F_WD = 0x01;
const F_GUARD = 0x02;
const F_OVF = 0x04;
const F_BAD = 0x08;
const F_ASSIST = 0x10;
// Mirrors config.h
const ASSIST_KP = 1.5;
const ASSIST_MAX_PCT = 15;
const ASSIST_TRIP_DEG = 30;
const SCAN_FROM_DEG = 150;
const SCAN_TO_DEG = 30;
const SCAN_STEP_DEG = 15;
const SCAN_SETTLE_MS = 180;
const SCAN_MEASURE_MS = 60; // simulated echo arrives quickly
const SERVO_CENTER_DEG = 90;
const BATTERY_SCALE = 0.0405; // simulated divider; matches the app's default scale

export interface VirtualFirmwareOptions {
  now: () => number;
  output: (line: string) => void;
  motorsVerified?: boolean;
  imu?: boolean;
  maxMotorPct?: number;
  world?: SimWorld;
}

type St = 'D' | 'A' | 'E';

export class VirtualFirmware {
  readonly world: SimWorld;
  private readonly now: () => number;
  private readonly output: (line: string) => void;
  private readonly motorsVerified: boolean;
  private readonly imu: boolean;
  private readonly maxMotorPctCompile: number;

  state: St = 'D';
  cmdL = 0;
  cmdR = 0;
  outL = 0;
  outR = 0;
  private lastDrvSeq = 0;
  private bootAt = 0;
  private lastDrvMs = 0;
  private lastRxMs = 0;
  private lastTelMs = 0;
  private lastErrMs = -Infinity;
  private lastFrameErrMs = -Infinity;
  private lastPhysicsMs = 0;
  watchdogMs: number = CFG_RANGES.wd.default;
  telemetryMs: number = CFG_RANGES.tp.default;
  guardCm = 0;
  maxPct: number;
  private faults = 0;
  badFrames = 0;
  wdTrips = 0;
  guardBlocking = false;
  private rx = '';
  private rxOverflow = false;
  /** Simulates a hung main loop: nothing runs, outputs stay as they were. */
  frozen = false;
  dropTelemetry = false;
  /** Replies use braced framing after a braced request (Elegoo relay), else line framing. */
  bracedReplies = false;
  assistEnabled = false;
  private assistActive = false;
  private assistTripped = false;
  private assistTarget = 0;
  scanPhase: 'idle' | 'settle' | 'measure' | 'return' = 'idle';
  private scanAngle = 0;
  private scanT = 0;

  constructor(opts: VirtualFirmwareOptions) {
    this.now = opts.now;
    this.output = opts.output;
    this.motorsVerified = opts.motorsVerified ?? true;
    this.imu = opts.imu ?? true;
    this.maxMotorPctCompile = opts.maxMotorPct ?? 100;
    this.maxPct = this.maxMotorPctCompile;
    this.world = opts.world ?? new SimWorld();
    this.boot();
  }

  private millis(): number {
    return Math.max(0, Math.floor(this.now() - this.bootAt));
  }

  /** Power-on / reset. All runtime config returns to defaults, like the real MCU. */
  boot(): void {
    this.bootAt = this.now();
    this.state = 'D';
    this.cmdL = this.cmdR = this.outL = this.outR = 0;
    this.lastDrvSeq = 0;
    this.watchdogMs = CFG_RANGES.wd.default;
    this.telemetryMs = CFG_RANGES.tp.default;
    this.guardCm = 0;
    this.maxPct = this.maxMotorPctCompile;
    this.faults = 0;
    this.badFrames = 0;
    this.wdTrips = 0;
    this.guardBlocking = false;
    this.rx = '';
    this.rxOverflow = false;
    this.bracedReplies = false;
    this.assistEnabled = false;
    this.assistActive = false;
    this.assistTripped = false;
    this.scanPhase = 'idle';
    this.lastErrMs = -Infinity;
    this.lastFrameErrMs = -Infinity;
    const t = this.millis();
    this.lastRxMs = this.lastDrvMs = this.lastTelMs = this.lastPhysicsMs = t;
    this.sendHello();
    this.send({ t: 'evt', e: 'boot' });
  }

  // ---------------------------------------------------------------- output
  private send(rec: FlatRecord): void {
    if (rec.t === 'tel' && this.dropTelemetry) return;
    this.output(this.bracedReplies ? encodeFrameBraced(rec, MAX_ROBOT_PAYLOAD) : encodeFrame(rec, MAX_ROBOT_PAYLOAD));
  }

  private sendHello(): void {
    this.send({
      t: 'hello',
      pv: PROTOCOL_VERSION,
      fw: '0.1.0-sim',
      hw: 'sim-tb6612',
      mot: this.motorsVerified ? 1 : 0,
      imu: this.imu ? 1 : 0,
      wd: this.watchdogMs,
      mx: this.maxPct,
      tp: this.telemetryMs,
      gd: this.guardCm
    });
  }

  private sendAck(s: number, c: string): void {
    this.send({ t: 'ack', s, c });
  }

  private sendErr(s: number, c: string, e: string): void {
    this.send({ t: 'err', s, c, e });
  }

  private sendErrLimited(s: number, c: string, e: string, now: number): void {
    if (now - this.lastErrMs < 500) return;
    this.lastErrMs = now;
    this.sendErr(s, c, e);
  }

  private sendTelemetry(now: number): void {
    const us = this.world.ultrasonicCm();
    const [la, lm, lr] = this.world.lineSensors();
    const vb = Math.max(0, Math.min(1023, Math.round(this.world.terminalVoltage(this.outL, this.outR) / BATTERY_SCALE)));
    const rec: FlatRecord = {
      t: 'tel',
      ms: now,
      st: this.state,
      l: this.outL,
      r: this.outR,
      ls: this.lastDrvSeq,
      vb,
      us,
      la,
      lm,
      lr
    };
    if (this.imu) {
      const gzDps = (this.world.yawRate * 180) / Math.PI;
      rec.gz = clampI16(Math.round(gzDps * 131 + this.world.noise(15)));
      rec.ax = clampI16(Math.round((this.world.accelX / 9.81) * 16384 + this.world.noise(40)));
      rec.ay = clampI16(Math.round(this.world.noise(40)));
      rec.az = clampI16(Math.round(16384 + this.world.noise(60)));
    }
    if (this.imu) rec.hd = Math.round(this.headingDeg());
    rec.f = this.faults | (this.guardBlocking ? F_GUARD : 0);
    rec.bad = this.badFrames & 0xffff;
    rec.wdc = this.wdTrips & 0xffff;
    this.send(rec);
    this.faults = 0;
  }

  // --------------------------------------------------------------- outputs
  private stopMotion(): void {
    this.cmdL = 0;
    this.cmdR = 0;
  }

  private enterDisarmed(): void {
    this.stopMotion();
    this.state = 'D';
  }

  private enterEstop(): void {
    this.stopMotion();
    this.state = 'E';
  }

  private cap(v: number): number {
    return Math.max(-this.maxPct, Math.min(this.maxPct, v));
  }

  private currentDistance(): number {
    return this.world.ultrasonicCm();
  }

  /** Gyro heading in degrees, counter-clockwise positive, wrapped to ±180 (sim: true pose). */
  headingDeg(): number {
    return wrap180((this.world.pose.heading * 180) / Math.PI);
  }

  private straightAssist(l: number, r: number): [number, number] {
    const straight = this.assistEnabled && l === r && l !== 0 && this.imu;
    if (!straight) {
      this.assistActive = false;
      this.assistTripped = false;
      return [l, r];
    }
    if (!this.assistActive) {
      this.assistActive = true;
      this.assistTarget = this.headingDeg();
    }
    if (this.assistTripped) return [l, r];
    const err = wrap180(this.headingDeg() - this.assistTarget);
    if (Math.abs(err) > ASSIST_TRIP_DEG) {
      this.assistTripped = true;
      this.faults |= F_ASSIST;
      this.send({ t: 'evt', e: 'astrip' });
      return [l, r];
    }
    const c = Math.max(-ASSIST_MAX_PCT, Math.min(ASSIST_MAX_PCT, Math.round(err * ASSIST_KP)));
    return [this.cap(Math.max(-100, Math.min(100, l + c))), this.cap(Math.max(-100, Math.min(100, r - c)))];
  }

  scanning(): boolean {
    return this.scanPhase !== 'idle';
  }

  private scanService(now: number): void {
    switch (this.scanPhase) {
      case 'idle':
        return;
      case 'settle':
        if (now - this.scanT >= SCAN_SETTLE_MS) {
          this.scanPhase = 'measure';
          this.scanT = now;
        }
        return;
      case 'measure': {
        if (now - this.scanT < SCAN_MEASURE_MS) return;
        const d = this.world.ultrasonicCmAt(((this.scanAngle - SERVO_CENTER_DEG) * Math.PI) / 180);
        this.send({ t: 'sc', a: this.scanAngle, d });
        this.scanAngle -= SCAN_STEP_DEG;
        this.scanPhase = this.scanAngle < SCAN_TO_DEG ? 'return' : 'settle';
        this.scanT = now;
        return;
      }
      case 'return':
        if (now - this.scanT >= 400) {
          this.scanPhase = 'idle';
          this.send({ t: 'sc', a: -1, d: -1 });
        }
        return;
    }
  }

  private applyOutputs(): void {
    let l = 0;
    let r = 0;
    let blocking = false;
    if (this.state === 'A' && !this.scanning()) {
      l = this.cap(this.cmdL);
      r = this.cap(this.cmdR);
      [l, r] = this.straightAssist(l, r);
      if (this.guardCm > 0 && l + r > 0) {
        const d = this.currentDistance();
        if (d < 0 || d < this.guardCm) {
          l = 0;
          r = 0;
          blocking = true;
        }
      }
    }
    if (blocking && !this.guardBlocking) this.send({ t: 'evt', e: 'guard' });
    this.guardBlocking = blocking;
    // Unverified pin map: firmware never drives the pins, so nothing moves physically.
    this.outL = this.motorsVerified ? l : 0;
    this.outR = this.motorsVerified ? r : 0;
  }

  // -------------------------------------------------------------- commands
  private handleFrame(f: FlatRecord, now: number): void {
    this.lastRxMs = now;
    const t = typeof f.t === 'string' ? f.t : null;
    if (t === null) {
      this.sendErr(-1, '', 'field');
      return;
    }
    const s = f.s;
    if (typeof s !== 'number' || s < 0 || s > 65535) {
      this.sendErr(-1, t, 'field');
      return;
    }
    const num = (k: string): number | null => (typeof f[k] === 'number' ? (f[k] as number) : null);

    switch (t) {
      case 'drv': {
        const l = num('l');
        const r = num('r');
        if (l === null || r === null) return this.sendErr(s, t, 'field');
        if (l < -100 || l > 100 || r < -100 || r > 100) return this.sendErr(s, t, 'range');
        if (this.state === 'E') return this.sendErrLimited(s, t, 'estop', now);
        if (this.state !== 'A') return this.sendErrLimited(s, t, 'armed', now);
        this.cmdL = l;
        this.cmdR = r;
        this.lastDrvMs = now;
        this.lastDrvSeq = s;
        return;
      }
      case 'png':
        return this.send({ t: 'pong', s, ms: now });
      case 'stp':
        this.stopMotion();
        this.applyOutputs();
        return this.sendAck(s, t);
      case 'est':
        this.enterEstop();
        this.applyOutputs();
        return this.sendAck(s, t);
      case 'arm':
        if (!this.motorsVerified) return this.sendErr(s, t, 'mot');
        if (this.state === 'E') return this.sendErr(s, t, 'estop');
        if (this.state === 'D') {
          this.stopMotion();
          this.lastDrvMs = now;
          this.state = 'A';
        }
        return this.sendAck(s, t);
      case 'dis':
        if (this.state === 'A') this.enterDisarmed();
        else this.stopMotion();
        this.applyOutputs();
        return this.sendAck(s, t);
      case 'clr':
        if (this.state !== 'E') return this.sendErr(s, t, 'state');
        this.enterDisarmed();
        return this.sendAck(s, t);
      case 'scn':
        if (this.scanning() || this.outL !== 0 || this.outR !== 0) return this.sendErr(s, t, 'state');
        this.sendAck(s, t);
        this.scanAngle = SCAN_FROM_DEG;
        this.scanPhase = 'settle';
        this.scanT = now;
        return;
      case 'cfg': {
        const k = typeof f.k === 'string' ? f.k : null;
        const v = num('v');
        if (k === null || v === null) return this.sendErr(s, t, 'field');
        if (k === 'wd') {
          if (v < 100 || v > 1000) return this.sendErr(s, t, 'range');
          this.watchdogMs = v;
        } else if (k === 'gd') {
          if (v !== 0 && (v < 5 || v > 100)) return this.sendErr(s, t, 'range');
          this.guardCm = v;
        } else if (k === 'as') {
          if (v < 0 || v > 1) return this.sendErr(s, t, 'range');
          this.assistEnabled = v === 1;
        } else if (k === 'mx') {
          if (v < 0 || v > this.maxMotorPctCompile) return this.sendErr(s, t, 'range');
          this.maxPct = v;
        } else if (k === 'tp') {
          if (v < 50 || v > 1000) return this.sendErr(s, t, 'range');
          this.telemetryMs = v;
        } else {
          return this.sendErr(s, t, 'range');
        }
        return this.sendAck(s, t);
      }
      case 'hi':
        return this.sendHello();
      default:
        return this.sendErr(s, t, 'type');
    }
  }

  /** Bytes arriving on the UART. Processed on the next tick, like the real loop(). */
  receive(chunk: string): void {
    this.pendingRx += chunk;
  }
  private pendingRx = '';

  private frameError(now: number): void {
    this.badFrames++;
    this.faults |= F_BAD;
    if (now - this.lastFrameErrMs >= 250) {
      this.lastFrameErrMs = now;
      this.sendErr(-1, '', 'frame');
    }
  }

  private onValidFrame(f: FlatRecord, braced: boolean, now: number): void {
    this.bracedReplies = braced; // reply in the framing the host uses
    this.handleFrame(f, now);
  }

  private readSerial(now: number): void {
    const data = this.pendingRx;
    this.pendingRx = '';
    for (const c of data) {
      if (c === '{') {
        // Resync on every frame start (mirrors the firmware).
        if (this.rxOverflow) {
          this.faults |= F_OVF;
          this.badFrames++;
        }
        this.rx = '{';
        this.rxOverflow = false;
      } else if (c === '}') {
        if (this.rx.length < RX_BUF) this.rx += c;
        else this.rxOverflow = true;
        if (!this.rxOverflow && firmwareHasBracedSuffix(this.rx)) {
          const frame = firmwareDecodeBraced(this.rx);
          if (frame) this.onValidFrame(frame, true, now);
          else this.frameError(now);
          this.rx = '';
        }
      } else if (c === '\n') {
        if (this.rxOverflow) {
          this.faults |= F_OVF;
          this.badFrames++;
        } else if (this.rx.length > 0) {
          const frame = firmwareDecodeLine(this.rx);
          if (frame) this.onValidFrame(frame, false, now);
          else this.frameError(now);
        }
        this.rx = '';
        this.rxOverflow = false;
      } else if (c === '\r') {
        // ignored
      } else if (this.rx.length < RX_BUF) {
        this.rx += c;
      } else {
        this.rxOverflow = true;
      }
    }
  }

  /** One pass of loop(). Call frequently (≤ 10 ms). */
  tick(): void {
    const now = this.millis();
    // Physics runs even when the firmware is frozen: the wheels keep turning.
    const dt = (now - this.lastPhysicsMs) / 1000;
    this.lastPhysicsMs = now;
    this.world.step(this.outL, this.outR, dt);
    if (this.frozen) {
      this.pendingRx = '';
      return;
    }

    this.readSerial(now);

    if (this.state === 'A') {
      if (now - this.lastRxMs > LINK_TIMEOUT_MS) {
        this.enterDisarmed();
        this.send({ t: 'evt', e: 'link' });
      } else if (now - this.lastDrvMs > this.watchdogMs && (this.cmdL !== 0 || this.cmdR !== 0)) {
        this.stopMotion();
        this.wdTrips++;
        this.faults |= F_WD;
        this.send({ t: 'evt', e: 'wd' });
      }
    }

    this.scanService(now);
    this.applyOutputs();

    if (now - this.lastTelMs >= this.telemetryMs) {
      this.lastTelMs = now;
      this.sendTelemetry(now);
    }
  }
}

function clampI16(v: number): number {
  return Math.max(-32768, Math.min(32767, v));
}

function wrap180(a: number): number {
  while (a > 180) a -= 360;
  while (a < -180) a += 360;
  return a;
}
