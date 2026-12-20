import { Activity, Battery, Camera, Compass, Gamepad2, Gauge, Radar, Settings, Stethoscope, TriangleAlert } from 'lucide-react';
import type { AppSnapshot, LogEvent } from '@shared/types';
import { Badge, Button, Metric, Panel } from '../components/ui';
import { CameraView } from '../components/CameraView';
import { EventList } from '../components/widgets';
import type { Route } from '../components/Shell';
import { ESTOP_LABEL, PHASE_LABEL, PHASE_TONE, ROBOT_STATE_LABEL, fmtAge, fmtDistance, signed, type Tone } from '../lib/format';
import { useLatestTelemetry, useLogs, useNow } from '../lib/store';

export function Dashboard({ snap, onNavigate }: { snap: AppSnapshot; onNavigate: (r: Route) => void }) {
  const tel = useLatestTelemetry();
  const logs = useLogs();
  const now = useNow(1000);
  const c = snap.connection;
  const linkUp = c.phase === 'connected' || c.phase === 'degraded';
  const fresh = linkUp && c.telemetryFresh && tel !== null;
  const recentProblems = logs.filter((e) => (e.level === 'WARNING' || e.level === 'ERROR' || e.level === 'CRITICAL') && now - e.at < 10 * 60_000);

  // 1. Connected?
  const connTone: Tone = PHASE_TONE[c.phase];
  const connDetail =
    c.phase === 'error'
      ? c.error
      : linkUp
        ? `${c.transport === 'simulator' ? 'Simulator' : c.port} · last frame ${fmtAge(c.lastRxAt, now)}`
        : c.phase === 'reconnecting'
          ? `Attempt ${c.reconnectAttempt} of ${c.maxReconnectAttempts}`
          : 'No controller link. Use Connect in the top bar.';

  // 2. Safe to control?
  const safe = safety(snap);

  // 3. What is it doing?
  const doing = activity(snap);

  // 4. Anything wrong?
  const worst = worstProblem(recentProblems);

  const unit = snap.settings.display.distanceUnit;
  const dist = tel && fresh ? fmtDistance(tel.distanceCm, unit) : null;
  const lowBatt = tel && fresh && tel.batteryV < snap.settings.safety.lowBatteryV;

  return (
    <div className="page">
      <div className="grid-4">
        <Answer q="Is the robot connected?" tone={connTone} a={PHASE_LABEL[c.phase]} detail={connDetail} />
        <Answer q="Is it safe to control?" tone={safe.tone} a={safe.answer} detail={safe.detail} />
        <Answer q="What is it doing?" tone={doing.tone} a={doing.answer} detail={doing.detail} />
        <Answer
          q="Is anything wrong?"
          tone={worst ? (worst.level === 'WARNING' ? 'warn' : 'danger') : 'ok'}
          a={worst ? `${recentProblems.length} issue${recentProblems.length === 1 ? '' : 's'}` : 'No issues'}
          detail={worst ? worst.message : 'No warnings or errors in the last 10 minutes.'}
        />
      </div>

      <div className="dash-mid">
        <Panel title="Camera" icon={<Camera size={14} />} actions={<Button size="sm" variant="ghost" onClick={() => onNavigate('camera')}>Open</Button>} flush>
          <div style={{ height: 300, padding: 8 }}>
            <CameraView snap={snap} />
          </div>
        </Panel>

        <Panel
          title="Sensors"
          icon={<Gauge size={14} />}
          actions={tel && <Badge tone={tel.origin === 'simulation' ? 'sim' : fresh ? 'ok' : 'warn'}>{tel.origin === 'simulation' ? 'SIMULATED' : fresh ? 'LIVE' : 'STALE'}</Badge>}
        >
          {!linkUp || !tel ? (
            <div className="empty" style={{ padding: 20 }}>
              <Activity size={22} />
              <p>Sensor readings appear once a controller is connected and sending telemetry.</p>
            </div>
          ) : (
            <div className="grid-2" style={{ gap: 10 }}>
              <Metric
                icon={<Battery size={12} />}
                label="Battery (est.)"
                value={fresh ? tel.batteryV.toFixed(2) : '—'}
                unit="V"
                missing={!fresh}
                tone={lowBatt ? 'warn' : undefined}
                foot={snap.settings.telemetry.batteryCalibrated ? 'calibrated' : 'uncalibrated scale'}
              />
              <Metric icon={<Radar size={12} />} label="Distance" value={dist ? dist.value : '—'} unit={dist?.unit} missing={!dist || tel.distanceCm === null} foot="ultrasonic" />
              <Metric icon={<Compass size={12} />} label="Yaw rate" value={tel.imu && fresh ? tel.imu.gyroZdps.toFixed(1) : '—'} unit="°/s" missing={!tel.imu || !fresh} foot={tel.imu ? 'MPU-6050' : 'no IMU detected'} />
              <Metric label="Line L / M / R" small value={fresh ? tel.line.join(' · ') : '—'} missing={!fresh} foot="raw ADC, polarity unverified" />
            </div>
          )}
        </Panel>

        <Panel title="Recent events" icon={<TriangleAlert size={14} />} actions={<Button size="sm" variant="ghost" onClick={() => onNavigate('diagnostics')}>All</Button>} flush>
          <div className="scroll" style={{ maxHeight: 316 }}>
            <EventList events={logs} limit={14} />
          </div>
        </Panel>
      </div>

      <div className="grid-4">
        <QuickLink icon={<Gamepad2 size={18} />} title="Drive" text="Manual control, arming, speed" onClick={() => onNavigate('drive')} />
        <QuickLink icon={<Camera size={18} />} title="Camera" text="Full view, stream status" onClick={() => onNavigate('camera')} />
        <QuickLink icon={<Stethoscope size={18} />} title="Diagnostics" text="Link counters, logs, export" onClick={() => onNavigate('diagnostics')} />
        <QuickLink icon={<Settings size={18} />} title="Settings" text="Port, camera, keys, safety" onClick={() => onNavigate('settings')} />
      </div>
    </div>
  );
}

function Answer({ q, a, detail, tone }: { q: string; a: string; detail: string | null; tone: Tone }) {
  return (
    <div className={`answer ${tone === 'neutral' || tone === 'sim' ? '' : tone}`}>
      <div className="answer-q">{q}</div>
      <div className="answer-a">
        <span className={`dot ${tone}`} aria-hidden />
        {a}
      </div>
      <div className="answer-detail">{detail}</div>
    </div>
  );
}

function QuickLink({ icon, title, text, onClick }: { icon: React.ReactNode; title: string; text: string; onClick: () => void }) {
  return (
    <button className="panel" onClick={onClick} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, textAlign: 'left', cursor: 'pointer' }}>
      <span className="mode-icon">{icon}</span>
      <span>
        <b style={{ display: 'block' }}>{title}</b>
        <span className="muted" style={{ fontSize: 12 }}>
          {text}
        </span>
      </span>
    </button>
  );
}

function safety(snap: AppSnapshot): { tone: Tone; answer: string; detail: string } {
  const c = snap.connection;
  const d = snap.drive;
  if (d.estop !== 'clear') return { tone: 'danger', answer: 'E-stop active', detail: ESTOP_LABEL[d.estop] };
  if (c.phase !== 'connected' && c.phase !== 'degraded') return { tone: 'neutral', answer: 'Not connected', detail: 'Control is unavailable without a verified link.' };
  if (c.firmware && !c.firmware.motorsVerified) return { tone: 'warn', answer: 'Motion disabled', detail: 'Firmware motor pin map is not verified (see docs/HARDWARE.md §3).' };
  if (c.phase === 'degraded') return { tone: 'warn', answer: 'Degraded link', detail: c.degradedReason ?? 'Link quality reduced.' };
  if (d.armed) return { tone: 'ok', answer: 'Armed', detail: `Speed limit ${d.speedPct}% (ceiling ${d.maxSpeedPct}%). Watchdog ${c.firmware?.watchdogMs ?? '?'} ms.` };
  return { tone: 'accent', answer: 'Ready (disarmed)', detail: 'Link verified. Arm on the Drive screen to enable motion.' };
}

function activity(snap: AppSnapshot): { tone: Tone; answer: string; detail: string } {
  const d = snap.drive;
  const c = snap.connection;
  if (c.phase !== 'connected' && c.phase !== 'degraded') return { tone: 'neutral', answer: 'Unknown', detail: 'No telemetry.' };
  const a = d.applied;
  if (!a) return { tone: 'neutral', answer: 'Waiting', detail: 'Waiting for telemetry.' };
  const state = d.robotState ? ROBOT_STATE_LABEL[d.robotState] : '—';
  if (a.left === 0 && a.right === 0) return { tone: 'neutral', answer: 'Stationary', detail: `${state}. Motor outputs at 0% (commanded, not measured).` };
  const fwd = a.left + a.right;
  const kind = Math.abs(a.left - a.right) > Math.abs(fwd) ? 'Turning in place' : fwd > 0 ? 'Driving forward' : 'Reversing';
  return { tone: 'accent', answer: kind, detail: `Applied L ${signed(a.left)}% · R ${signed(a.right)}%${d.guardBlocking ? ' · guard blocking' : ''}` };
}

function worstProblem(events: LogEvent[]): LogEvent | null {
  const rank = { CRITICAL: 3, ERROR: 2, WARNING: 1 } as Record<string, number>;
  let best: LogEvent | null = null;
  for (const e of events) if (!best || (rank[e.level] ?? 0) > (rank[best.level] ?? 0) || ((rank[e.level] ?? 0) === (rank[best.level] ?? 0) && e.at > best.at)) best = e;
  return best;
}

