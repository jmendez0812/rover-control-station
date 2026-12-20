/**
 * DriveController — the only component allowed to emit motion commands.
 *
 * Runs in the main process so that a frozen or crashed renderer cannot leave
 * the robot moving: the renderer only submits *intents*, which expire after
 * `intentTimeoutMs` unless refreshed.
 *
 * Safety invariants (covered by tests/unit/driveController.test.ts):
 *  1. No `drv` is sent unless the controller has confirmed ARMED.
 *  2. While the host e-stop latch is set, no `drv`/`arm` is sent, ever.
 *  3. The latch is cleared only by resetEstop('RESET') with all inputs released.
 *  4. Link loss, controller restart, focus loss and stale input all zero the command.
 *  5. "Acknowledged" means the firmware confirmed the latch; nothing claims a physical stop.
 */
import { Emitter } from '@shared/emitter';
import { TIMING, type TelemetryMessage } from '@shared/protocol';
import {
  ZERO_COMMAND,
  ZERO_INTENT,
  clamp,
  isZeroIntent,
  mixDifferential,
  sanitizeIntent,
  slewCommand,
  type DriveIntent,
  type MotorCommand
} from '@shared/drive';
import { FAULT_BITS } from '@shared/protocol/constants';
import type { DriveStatus, EstopStatus, InputSource, Result, RobotReportedState } from '@shared/types';
import type { RobotSession } from './session';
import type { EventLog } from '../logging/eventLog';

export interface DriveConfig {
  maxSpeedPct: number;
  defaultSpeedPct: number;
  turnRatePct: number;
  rampPctPerSec: number;
  stopOnFocusLoss: boolean;
  intentTimeoutMs: number;
  /** `drv` cadence while armed. 50 ms on USB; 100 ms on the 9600-baud Elegoo relay. */
  driveIntervalMs?: number;
  guardEnabled: boolean;
  guardCm: number;
}

const ESTOP_RETRY_MS = 200;

const ARM_ERRORS: Record<string, string> = {
  mot: 'Firmware refuses to arm: the motor pin map is not verified (MOTOR_PINMAP_VERIFIED = 0).',
  estop: 'Firmware refuses to arm: e-stop is latched on the controller.',
  timeout: 'No acknowledgement from the controller.',
  'not connected': 'Robot is not connected.'
};

export class DriveController extends Emitter<{ status: (s: DriveStatus) => void }> {
  private cfg: DriveConfig;
  private speedPct: number;
  private intent: DriveIntent = { ...ZERO_INTENT };
  private intentSource: InputSource | null = null;
  private intentAt = 0;
  private intentStaleLogged = false;
  private commanded: MotorCommand = { ...ZERO_COMMAND };
  private applied: MotorCommand | null = null;
  private robotState: RobotReportedState | null = null;
  private armPending = false;
  private guardBlocking = false;

  private estopLatched = false;
  private estopStatus: EstopStatus = 'clear';
  private estopSince: number | null = null;
  private estopRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private loop: ReturnType<typeof setInterval> | null = null;
  private lastTickAt = 0;
  private unsubs: Array<() => void> = [];

  constructor(
    private readonly session: RobotSession,
    private readonly log: EventLog,
    cfg: DriveConfig
  ) {
    super();
    this.cfg = { ...cfg };
    this.speedPct = clamp(cfg.defaultSpeedPct, 5, cfg.maxSpeedPct);
    this.unsubs.push(
      session.on('telemetry', (t) => this.onTelemetry(t)),
      session.on('ready', () => this.onLinkReady()),
      session.on('linkDown', (reason) => this.onLinkDown(reason)),
      session.on('controllerRestarted', () => this.onControllerRestart()),
      session.on('robotEvent', (code) => this.onRobotEvent(code))
    );
    this.lastTickAt = Date.now();
    this.loop = setInterval(() => this.tick(), cfg.driveIntervalMs ?? TIMING.driveIntervalMs);
  }

  // ------------------------------------------------------------ configuration

  updateConfig(cfg: DriveConfig): void {
    const interval = cfg.driveIntervalMs ?? TIMING.driveIntervalMs;
    if (this.loop && interval !== (this.cfg.driveIntervalMs ?? TIMING.driveIntervalMs)) {
      clearInterval(this.loop);
      this.loop = setInterval(() => this.tick(), interval);
    }
    const guardChanged = cfg.guardEnabled !== this.cfg.guardEnabled || cfg.guardCm !== this.cfg.guardCm;
    const maxChanged = cfg.maxSpeedPct !== this.cfg.maxSpeedPct;
    this.cfg = { ...cfg };
    this.speedPct = clamp(this.speedPct, 5, cfg.maxSpeedPct);
    if (this.session.isLinkUp) {
      if (guardChanged) void this.pushCfg('gd', cfg.guardEnabled ? cfg.guardCm : 0);
      if (maxChanged) void this.pushCfg('mx', cfg.maxSpeedPct);
    }
    this.emitStatus();
  }

  private async pushCfg(k: 'gd' | 'mx' | 'wd' | 'tp', v: number): Promise<void> {
    const r = await this.session.request({ t: 'cfg', k, v });
    if (!r.ok) this.log.error('config', `Controller rejected ${k}=${v}: ${r.code}`);
  }

  setSpeed(pct: number): Result {
    if (!Number.isFinite(pct)) return { ok: false, error: 'Invalid speed' };
    this.speedPct = clamp(Math.round(pct), 5, this.cfg.maxSpeedPct);
    this.emitStatus();
    return { ok: true, value: undefined };
  }

  // ----------------------------------------------------------------- inputs

  setIntent(raw: DriveIntent, source: InputSource): void {
    const next = sanitizeIntent(raw);
    const wasZero = isZeroIntent(this.intent);
    this.intent = next;
    this.intentSource = isZeroIntent(next) ? null : source;
    this.intentAt = Date.now();
    this.intentStaleLogged = false;
    // Releasing input should stop immediately, not on the next tick.
    if (isZeroIntent(next) && !wasZero) this.sendNow();
    this.emitStatus();
  }

  /** Window blur, minimise, renderer crash or navigation away from the drive view. */
  onFocusLost(reason: string, force = false): void {
    if (!force && !this.cfg.stopOnFocusLoss) return;
    const moving = !isZeroIntent(this.intent) || this.commanded.left !== 0 || this.commanded.right !== 0;
    this.intent = { ...ZERO_INTENT };
    this.intentSource = null;
    if (moving) {
      this.log.info('drive', `Motion stopped: ${reason}.`);
      this.sendNow();
    }
    this.emitStatus();
  }

  /** Normal stop: zero motion, stay armed. */
  async stop(): Promise<Result> {
    this.intent = { ...ZERO_INTENT };
    this.intentSource = null;
    this.commanded = { ...ZERO_COMMAND };
    this.emitStatus();
    if (!this.session.isLinkUp) return { ok: false, error: 'Robot not connected: stop could not be sent.' };
    const r = await this.session.request({ t: 'stp' });
    if (!r.ok) {
      this.log.warn('drive', `Stop not acknowledged (${r.code}).`);
      return { ok: false, error: `Stop sent but not acknowledged (${r.code}).` };
    }
    this.log.info('drive', 'Stop acknowledged by controller.');
    return { ok: true, value: undefined };
  }

  // -------------------------------------------------------------- arming

  async arm(): Promise<Result> {
    const fw = this.session.status.firmware;
    if (!this.session.isLinkUp || !fw) return { ok: false, error: 'Robot not connected.' };
    if (this.estopLatched) return { ok: false, error: 'Emergency stop is latched. Reset it first.' };
    if (!fw.motorsVerified) return { ok: false, error: ARM_ERRORS.mot };
    if (!isZeroIntent(this.intent)) return { ok: false, error: 'Release all drive controls before arming.' };
    if (this.robotState === 'A') return { ok: true, value: undefined };
    if (this.armPending) return { ok: false, error: 'Arming already in progress.' };
    this.armPending = true;
    this.emitStatus();
    const r = await this.session.request({ t: 'arm' });
    this.armPending = false;
    if (this.estopLatched) {
      // E-stop arrived while arming: make sure the firmware ends up latched.
      this.emitStatus();
      return { ok: false, error: 'Emergency stop activated during arming.' };
    }
    if (!r.ok) {
      this.emitStatus();
      return { ok: false, error: ARM_ERRORS[r.code] ?? `Controller refused to arm (${r.code}).` };
    }
    this.robotState = 'A';
    this.commanded = { ...ZERO_COMMAND };
    this.log.info('safety', 'Robot ARMED by operator.');
    this.emitStatus();
    return { ok: true, value: undefined };
  }

  async disarm(): Promise<Result> {
    this.intent = { ...ZERO_INTENT };
    this.commanded = { ...ZERO_COMMAND };
    if (!this.session.isLinkUp) {
      this.robotState = null;
      this.emitStatus();
      return { ok: false, error: 'Robot not connected.' };
    }
    const r = await this.session.request({ t: 'dis' });
    if (!r.ok) return { ok: false, error: `Disarm not acknowledged (${r.code}).` };
    if (this.robotState === 'A') this.robotState = 'D';
    this.log.info('safety', 'Robot DISARMED by operator.');
    this.emitStatus();
    return { ok: true, value: undefined };
  }

  // ---------------------------------------------------------- emergency stop

  emergencyStop(source: string): void {
    this.intent = { ...ZERO_INTENT };
    this.intentSource = null;
    this.commanded = { ...ZERO_COMMAND };
    if (!this.estopLatched) {
      this.estopLatched = true;
      this.estopSince = Date.now();
      this.log.critical('safety', `EMERGENCY STOP activated (${source}).`);
    }
    if (this.session.isLinkUp) {
      if (this.estopStatus !== 'acknowledged') {
        this.estopStatus = 'requested';
        this.sendEstop();
      }
    } else {
      this.markEstopUnreachable();
    }
    this.emitStatus();
  }

  private markEstopUnreachable(): void {
    if (this.estopStatus === 'unreachable') return;
    this.estopStatus = 'unreachable';
    this.log.critical(
      'safety',
      'E-stop could not be delivered: robot unreachable. If the controller is running, its 1 s link timeout disarms the motors. Use the physical power switch to be certain.'
    );
  }

  private sendEstop(): void {
    if (this.estopRetryTimer) {
      clearTimeout(this.estopRetryTimer);
      this.estopRetryTimer = null;
    }
    if (!this.estopLatched || this.estopStatus === 'acknowledged') return;
    if (!this.session.isLinkUp) {
      this.markEstopUnreachable();
      this.emitStatus();
      return;
    }
    void this.session.request({ t: 'est' }, ESTOP_RETRY_MS * 2).then((r) => {
      if (!this.estopLatched) return;
      if (r.ok) {
        this.markEstopAcknowledged();
      } else if (this.estopStatus === 'requested') {
        this.log.logThrottled('estop-retry', 1000, 'ERROR', 'safety', `E-stop not yet acknowledged (${r.code}); retrying.`);
        this.estopRetryTimer = setTimeout(() => this.sendEstop(), ESTOP_RETRY_MS);
      }
    });
  }

  private markEstopAcknowledged(): void {
    if (this.estopStatus === 'acknowledged') return;
    this.estopStatus = 'acknowledged';
    this.robotState = 'E';
    this.log.info('safety', 'E-stop acknowledged: controller reports the latch is set and motor outputs disabled. (No sensor confirms the wheels stopped.)');
    this.emitStatus();
  }

  async resetEstop(confirmation: string): Promise<Result> {
    if (confirmation !== 'RESET') return { ok: false, error: 'Reset requires explicit confirmation.' };
    if (!this.estopLatched) return { ok: true, value: undefined };
    if (!isZeroIntent(this.intent)) return { ok: false, error: 'Release all drive controls before resetting the e-stop.' };
    const phase = this.session.phase;
    if (phase === 'connecting' || phase === 'reconnecting') {
      return { ok: false, error: 'Connection is being re-established. Wait until it is connected or disconnected.' };
    }
    if (this.session.isLinkUp) {
      const r = await this.session.request({ t: 'clr' });
      // 'state' = controller is not latched (e.g. it rebooted): clearing the host latch is consistent.
      if (!r.ok && r.code !== 'state') return { ok: false, error: `Controller did not confirm the reset (${r.code}). E-stop remains latched.` };
      this.robotState = 'D';
    }
    this.estopLatched = false;
    this.estopStatus = 'clear';
    this.estopSince = null;
    if (this.estopRetryTimer) clearTimeout(this.estopRetryTimer);
    this.estopRetryTimer = null;
    this.commanded = { ...ZERO_COMMAND };
    this.log.warn('safety', 'E-stop reset by operator. Robot is DISARMED; arming is required before it can move.');
    this.emitStatus();
    return { ok: true, value: undefined };
  }

  // ------------------------------------------------------------ session events

  private onTelemetry(t: TelemetryMessage): void {
    const prev = this.robotState;
    this.robotState = t.st;
    this.applied = { left: t.l, right: t.r };
    const blocking = (t.f & FAULT_BITS.guard) !== 0;
    if (blocking !== this.guardBlocking) this.guardBlocking = blocking;

    if (t.st === 'E') {
      if (!this.estopLatched) {
        // Controller is latched but we are not (e.g. after an app restart): adopt its state.
        this.estopLatched = true;
        this.estopSince = Date.now();
        this.log.warn('safety', 'Controller reports e-stop latched. Reset is required before driving.');
      }
      this.markEstopAcknowledged();
    } else if (this.estopLatched && this.session.isLinkUp && this.estopStatus !== 'requested') {
      // Host is latched but the controller is not (it rebooted, or the link was re-established): re-assert.
      this.estopStatus = 'requested';
      this.sendEstop();
    }
    if (prev === 'A' && t.st === 'D' && !this.estopLatched) {
      this.log.warn('safety', 'Controller disarmed itself (link timeout or reset). Re-arm to continue.');
      this.intent = { ...ZERO_INTENT };
    }
    this.emitStatus();
  }

  private onLinkReady(): void {
    this.robotState = null;
    this.armPending = false;
    if (this.estopLatched) {
      this.estopStatus = 'requested';
      this.sendEstop();
    }
    this.emitStatus();
  }

  private onLinkDown(reason: string): void {
    this.intent = { ...ZERO_INTENT };
    this.intentSource = null;
    this.commanded = { ...ZERO_COMMAND };
    this.applied = null;
    this.robotState = null;
    this.armPending = false;
    if (this.estopLatched) this.markEstopUnreachable();
    this.log.debug('drive', `Drive reset after link down: ${reason}`);
    this.emitStatus();
  }

  private onControllerRestart(): void {
    this.intent = { ...ZERO_INTENT };
    this.commanded = { ...ZERO_COMMAND };
    this.robotState = 'D';
    this.emitStatus();
  }

  private onRobotEvent(code: string): void {
    if (code === 'wd') this.log.warn('safety', 'Firmware command watchdog stopped the motors (commands arrived too late).');
    else if (code === 'link') this.log.warn('safety', 'Firmware link timeout: controller disarmed itself.');
    else if (code === 'guard') this.log.info('safety', 'Collision guard blocked forward motion.');
    else this.log.debug('protocol', `Controller event: ${code}`);
  }

  // --------------------------------------------------------------- the loop

  private expireStaleIntent(now: number): void {
    if (isZeroIntent(this.intent) || now - this.intentAt <= this.cfg.intentTimeoutMs) return;
    if (!this.intentStaleLogged && this.canDrive()) {
      this.intentStaleLogged = true;
      this.log.warn('drive', `Input stopped refreshing for ${this.cfg.intentTimeoutMs} ms: commanding zero.`);
    }
    this.intent = { ...ZERO_INTENT };
    this.intentSource = null;
    this.emitStatus();
  }

  private computeTarget(): MotorCommand {
    return mixDifferential(this.intent, { speedPct: this.speedPct, maxSpeedPct: this.cfg.maxSpeedPct, turnRatePct: this.cfg.turnRatePct });
  }

  private canDrive(): boolean {
    return this.session.isLinkUp && !this.estopLatched && this.robotState === 'A';
  }

  private tick(): void {
    const now = Date.now();
    const dt = now - this.lastTickAt;
    this.lastTickAt = now;
    this.expireStaleIntent(now);
    if (!this.canDrive()) {
      if (this.commanded.left !== 0 || this.commanded.right !== 0) {
        this.commanded = { ...ZERO_COMMAND };
        this.emitStatus();
      }
      return;
    }
    const target = this.computeTarget();
    const next = slewCommand(this.commanded, target, this.cfg.rampPctPerSec, dt);
    const changed = next.left !== this.commanded.left || next.right !== this.commanded.right;
    this.commanded = next;
    this.session.send({ t: 'drv', l: next.left, r: next.right });
    if (changed) this.emitStatus();
  }

  /** Immediate zero command outside the regular tick. */
  private sendNow(): void {
    this.commanded = { ...ZERO_COMMAND };
    if (this.canDrive()) this.session.send({ t: 'drv', l: 0, r: 0 });
  }

  // ----------------------------------------------------------------- status

  private blockReason(): string | null {
    const fw = this.session.status.firmware;
    if (!this.session.isLinkUp || !fw) return 'Robot not connected';
    if (this.estopLatched) return 'Emergency stop latched: reset required';
    if (!fw.motorsVerified) return 'Motor pin map not verified in firmware';
    if (this.robotState === null) return 'Waiting for telemetry';
    if (this.robotState === 'D') return 'Disarmed: arm to drive';
    return null;
  }

  get status(): DriveStatus {
    return {
      robotState: this.robotState,
      armed: this.robotState === 'A' && !this.estopLatched,
      armPending: this.armPending,
      estop: this.estopStatus,
      estopSince: this.estopSince,
      speedPct: this.speedPct,
      maxSpeedPct: this.cfg.maxSpeedPct,
      turnRatePct: this.cfg.turnRatePct,
      intent: { ...this.intent, source: this.intentSource },
      commanded: { ...this.commanded },
      applied: this.applied ? { ...this.applied } : null,
      blockReason: this.blockReason(),
      guardEnabled: this.cfg.guardEnabled,
      guardCm: this.cfg.guardCm,
      guardBlocking: this.guardBlocking
    };
  }

  get isEstopLatched(): boolean {
    return this.estopLatched;
  }

  private emitStatus(): void {
    this.emit('status', this.status);
  }

  /** Called on app shutdown: best-effort stop + disarm before the port closes. */
  async shutdown(): Promise<void> {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    if (this.estopRetryTimer) clearTimeout(this.estopRetryTimer);
    this.intent = { ...ZERO_INTENT };
    if (this.session.isLinkUp) {
      this.session.send({ t: 'stp' });
      if (!this.estopLatched) await this.session.request({ t: 'dis' }, 300);
    }
    for (const u of this.unsubs) u();
    this.removeAllListeners();
  }
}
