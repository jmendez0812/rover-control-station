/**
 * Record & replay of drive routes (open loop: commands, not positions — the robot
 * has no wheel encoders, so results vary with battery and floor).
 *
 * Safety rules:
 *  - Replay requires a connected, ARMED robot with no e-stop, and explicit confirmation.
 *  - Any change to the drive intent that replay did not make (manual input, focus
 *    loss, e-stop, link loss, disarm) aborts replay immediately.
 *  - Replay always ends by commanding zero.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Emitter } from '@shared/emitter';
import { isZeroIntent, type DriveIntent } from '@shared/drive';
import type { Result, RouteSummary, RoutesStatus } from '@shared/types';
import type { DriveController } from './driveController';
import type { EventLog } from '../logging/eventLog';

const MAX_DURATION_MS = 5 * 60_000;
const MAX_STEPS = 6000;
const TICK_MS = 50;

const StepSchema = z.object({ t: z.number().int().min(0), throttle: z.number().min(-1).max(1), turn: z.number().min(-1).max(1) });
const RouteSchema = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/),
  name: z.string().min(1).max(60),
  createdAt: z.number().int(),
  durationMs: z.number().int().min(0).max(MAX_DURATION_MS + 60_000),
  speedPct: z.number().int().min(5).max(100),
  steps: z.array(StepSchema).min(1).max(MAX_STEPS + 2)
});
export type Route = z.infer<typeof RouteSchema>;

const ok = (): Result => ({ ok: true, value: undefined });
const fail = (error: string): Result<never> => ({ ok: false, error });

export class RouteManager extends Emitter<{ status: (s: RoutesStatus) => void }> {
  private routes = new Map<string, Route>();
  private rec: { startedAt: number; steps: Route['steps']; speedPct: number; last: DriveIntent | null } | null = null;
  private play: { route: Route; startedAt: number; idx: number; expected: DriveIntent; timer: ReturnType<typeof setInterval> } | null = null;
  private lastStopReason: string | null = null;

  constructor(
    private readonly drive: DriveController,
    private readonly log: EventLog,
    private readonly dir: string | null
  ) {
    super();
    this.load();
  }

  // ---------------------------------------------------------------- storage
  private load(): void {
    if (!this.dir || !fs.existsSync(this.dir)) return;
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const r = RouteSchema.safeParse(JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')));
        if (r.success) this.routes.set(r.data.id, r.data);
        else this.log.warn('drive', `Ignored invalid route file ${f}`);
      } catch (err) {
        this.log.warn('drive', `Could not read route file ${f}: ${(err as Error).message}`);
      }
    }
  }

  private save(r: Route): void {
    if (!this.dir) return;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, `${r.id}.json`), JSON.stringify(r));
  }

  // -------------------------------------------------------------- recording
  get isRecording(): boolean {
    return this.rec !== null;
  }
  get isReplaying(): boolean {
    return this.play !== null;
  }

  startRecording(): Result {
    if (this.play) return fail('Stop the replay before recording.');
    if (this.rec) return fail('Already recording.');
    if (!this.drive.status.armed) return fail('Arm the robot first: routes are recorded while you drive.');
    this.rec = { startedAt: Date.now(), steps: [{ t: 0, throttle: 0, turn: 0 }], speedPct: this.drive.status.speedPct, last: null };
    this.log.info('drive', 'Route recording started.');
    this.emitStatus();
    return ok();
  }

  /** Fed every manual intent by the AppController. Records changes only. */
  onManualIntent(i: DriveIntent): void {
    const r = this.rec;
    if (!r) return;
    const t = Date.now() - r.startedAt;
    if (t > MAX_DURATION_MS || r.steps.length >= MAX_STEPS) {
      this.log.warn('drive', 'Route recording reached its limit and was stopped automatically.');
      this.stopRecording(`Route ${new Date().toLocaleTimeString()}`);
      return;
    }
    if (r.last && r.last.throttle === i.throttle && r.last.turn === i.turn) return;
    r.last = { ...i };
    r.steps.push({ t, throttle: i.throttle, turn: i.turn });
    if (r.steps.length % 20 === 0) this.emitStatus();
  }

  stopRecording(name: string): Result<RouteSummary> {
    const r = this.rec;
    if (!r) return fail('Not recording.');
    this.rec = null;
    const clean = name.trim().slice(0, 60) || `Route ${new Date().toLocaleTimeString()}`;
    const durationMs = Date.now() - r.startedAt;
    r.steps.push({ t: durationMs, throttle: 0, turn: 0 });
    if (r.steps.every((s) => s.throttle === 0 && s.turn === 0)) {
      this.emitStatus();
      return fail('Nothing was recorded: drive while recording.');
    }
    const route: Route = { id: randomUUID(), name: clean, createdAt: Date.now(), durationMs, speedPct: Math.max(5, Math.min(100, r.speedPct)), steps: r.steps };
    try {
      this.save(route);
    } catch (err) {
      this.emitStatus();
      return fail(`Could not save the route: ${(err as Error).message}`);
    }
    this.routes.set(route.id, route);
    this.log.info('drive', `Route "${clean}" saved (${(durationMs / 1000).toFixed(1)} s, ${route.steps.length} steps).`);
    this.emitStatus();
    return { ok: true, value: summary(route) };
  }

  cancelRecording(): Result {
    this.rec = null;
    this.emitStatus();
    return ok();
  }

  delete(id: string): Result {
    if (this.play?.route.id === id) return fail('That route is playing.');
    if (!this.routes.delete(id)) return fail('Route not found.');
    if (this.dir) fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.emitStatus();
    return ok();
  }

  // ----------------------------------------------------------------- replay
  startReplay(id: string, confirmation: string): Result {
    if (confirmation !== 'REPLAY') return fail('Replay requires explicit confirmation.');
    const route = this.routes.get(id);
    if (!route) return fail('Route not found.');
    if (this.rec) return fail('Stop recording first.');
    if (this.play) return fail('A route is already playing.');
    const d = this.drive.status;
    if (!d.armed || d.estop !== 'clear') return fail('The robot must be connected and ARMED, with no e-stop, to replay a route.');
    if (!isZeroIntent(d.intent)) return fail('Release all drive controls before replaying.');
    this.drive.setSpeed(route.speedPct); // clamped to the current ceiling by the drive controller
    const timer = setInterval(() => this.tick(), TICK_MS);
    this.play = { route, startedAt: Date.now(), idx: 0, expected: { throttle: 0, turn: 0 }, timer };
    this.log.warn('drive', `Replaying route "${route.name}" (${(route.durationMs / 1000).toFixed(1)} s). Any input stops it.`);
    this.emitStatus();
    return ok();
  }

  stopReplay(reason: string): Result {
    const p = this.play;
    if (!p) return ok();
    clearInterval(p.timer);
    this.play = null;
    this.drive.setIntent({ throttle: 0, turn: 0 }, 'replay');
    this.lastStopReason = reason;
    this.log.info('drive', `Route replay stopped: ${reason}.`);
    this.emitStatus();
    return ok();
  }

  private tick(): void {
    const p = this.play;
    if (!p) return;
    const d = this.drive.status;
    if (!d.armed || d.estop !== 'clear') return void this.stopReplay(d.estop !== 'clear' ? 'emergency stop' : 'robot no longer armed');
    // Someone else changed the intent (manual input, focus loss, stop button): abort.
    const cur = d.intent;
    const foreign = isZeroIntent(p.expected)
      ? !isZeroIntent(cur)
      : cur.source !== 'replay' || cur.throttle !== p.expected.throttle || cur.turn !== p.expected.turn;
    if (foreign) return void this.stopReplay('interrupted by another input');

    const t = Date.now() - p.startedAt;
    if (t >= p.route.durationMs) return void this.stopReplay('finished');
    while (p.idx + 1 < p.route.steps.length && p.route.steps[p.idx + 1].t <= t) p.idx++;
    const step = p.route.steps[p.idx];
    p.expected = { throttle: step.throttle, turn: step.turn };
    this.drive.setIntent(p.expected, 'replay'); // also refreshes the intent before it can expire
  }

  // ----------------------------------------------------------------- status
  get status(): RoutesStatus {
    return {
      routes: [...this.routes.values()].sort((a, b) => b.createdAt - a.createdAt).map(summary),
      recording: this.rec ? { startedAt: this.rec.startedAt, steps: this.rec.steps.length } : null,
      replay: this.play ? { id: this.play.route.id, name: this.play.route.name, startedAt: this.play.startedAt, durationMs: this.play.route.durationMs } : null,
      lastStopReason: this.lastStopReason
    };
  }

  private emitStatus(): void {
    this.emit('status', this.status);
  }

  dispose(): void {
    if (this.play) clearInterval(this.play.timer);
    this.play = null;
    this.rec = null;
    this.removeAllListeners();
  }
}

function summary(r: Route): RouteSummary {
  return { id: r.id, name: r.name, createdAt: r.createdAt, durationMs: r.durationMs, speedPct: r.speedPct, steps: r.steps.length };
}
