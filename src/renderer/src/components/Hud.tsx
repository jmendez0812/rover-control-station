/**
 * Head-up display drawn over the camera feed. Everything shown is real data from
 * the snapshot/telemetry; missing values are shown as missing, never guessed.
 */
import type { AppSnapshot, TelemetrySample } from '@shared/types';
import type { LinkQuality } from '../lib/linkQuality';

const GRADE_COLOR: Record<LinkQuality['grade'], string> = {
  excellent: 'var(--ok)',
  good: 'var(--ok)',
  fair: 'var(--warn)',
  poor: 'var(--danger-hi)',
  offline: 'var(--text-3)'
};

export function SignalBars({ q }: { q: LinkQuality }) {
  return (
    <span className="sigbars" title={`Link ${q.grade}: ${q.reasons.join(', ')}`} aria-label={`Link quality ${q.grade}`}>
      {[1, 2, 3, 4].map((b) => (
        <i key={b} style={{ height: 3 + b * 3, background: b <= q.bars ? GRADE_COLOR[q.grade] : 'rgba(255,255,255,.18)' }} />
      ))}
    </span>
  );
}

/** Guide lines bending with the current command, like a reversing camera. */
function GuideLines({ throttle, turn }: { throttle: number; turn: number }) {
  if (throttle === 0 && turn === 0) return null;
  const reverse = throttle < 0;
  const bend = Math.max(-1, Math.min(1, turn)) * (reverse ? -1 : 1) * 140;
  const spin = throttle === 0; // turning in place: show a rotation hint instead of lanes
  const color = reverse ? 'rgba(245,165,36,.85)' : 'rgba(102,166,255,.85)';
  if (spin) {
    const dir = turn > 0 ? 1 : -1;
    return (
      <svg className="hud-guides" viewBox="0 0 400 240" preserveAspectRatio="none" aria-hidden>
        <path d={`M ${200 - 60 * dir} 200 A 70 40 0 1 ${dir > 0 ? 1 : 0} ${200 + 60 * dir} 200`} fill="none" stroke={color} strokeWidth="3" />
        <path d={`M ${200 + 60 * dir} 200 l ${-12 * dir} -10 M ${200 + 60 * dir} 200 l ${-14 * dir} 6`} stroke={color} strokeWidth="3" />
      </svg>
    );
  }
  const lane = (x0: number, x1: number) => `M ${x0} 240 Q ${(x0 + x1) / 2 + bend * 0.35} 170 ${x1 + bend} 110`;
  return (
    <svg className="hud-guides" viewBox="0 0 400 240" preserveAspectRatio="none" aria-hidden>
      <path d={lane(110, 165)} fill="none" stroke={color} strokeWidth="3" strokeDasharray={reverse ? '10 8' : undefined} />
      <path d={lane(290, 235)} fill="none" stroke={color} strokeWidth="3" strokeDasharray={reverse ? '10 8' : undefined} />
    </svg>
  );
}

export function Hud({ snap, tel, quality, recording }: { snap: AppSnapshot; tel: TelemetrySample | null; quality: LinkQuality; recording?: boolean }) {
  const d = snap.drive;
  const c = snap.connection;
  const fresh = (c.phase === 'connected' || c.phase === 'degraded') && c.telemetryFresh && !!tel;
  const lowBatt = fresh && tel!.batteryV < snap.settings.safety.lowBatteryV;
  const dist = fresh ? tel!.distanceCm : null;
  const maxCm = 150;
  const state = d.estop !== 'clear' ? 'E-STOP' : d.armed ? 'ARMED' : d.robotState === 'D' ? 'DISARMED' : 'OFFLINE';
  const stateTone = d.estop !== 'clear' ? 'danger' : d.armed ? 'ok' : 'neutral';
  const applied = d.applied ?? { left: 0, right: 0 };

  return (
    <div className="hud" aria-hidden={false}>
      <div className="hud-tl">
        <span className={`hud-pill ${stateTone}`}>{state}</span>
        <span className="hud-pill">SPD {d.speedPct}%</span>
        {recording && <span className="hud-pill danger rec">● REC</span>}
      </div>
      <div className="hud-tr">
        <span className="hud-pill">
          <SignalBars q={quality} /> {c.latencyMs !== null ? `${c.latencyMs} ms` : '—'}
        </span>
        <span className={`hud-pill ${lowBatt ? 'warn' : ''}`}>{fresh ? `${tel!.batteryV.toFixed(1)} V` : '— V'}</span>
        {fresh && tel!.headingDeg !== null && (
          <span className="hud-pill" title="Gyro heading since power-on (counter-clockwise +). Drifts slowly; relative only.">
            <span className="hud-compass" style={{ transform: `rotate(${-tel!.headingDeg}deg)` }} aria-hidden>
              ▲
            </span>
            {tel!.headingDeg > 0 ? '+' : ''}
            {tel!.headingDeg}°
          </span>
        )}
      </div>

      <GuideLines throttle={d.armed ? d.intent.throttle : 0} turn={d.armed ? d.intent.turn : 0} />

      <div className="hud-motor left" title="Left motor (applied)">
        <i style={{ height: `${Math.abs(applied.left) / 2}%`, [applied.left >= 0 ? 'bottom' : 'top']: '50%', background: applied.left >= 0 ? 'var(--accent)' : 'var(--warn)' }} />
      </div>
      <div className="hud-motor right" title="Right motor (applied)">
        <i style={{ height: `${Math.abs(applied.right) / 2}%`, [applied.right >= 0 ? 'bottom' : 'top']: '50%', background: applied.right >= 0 ? 'var(--accent)' : 'var(--warn)' }} />
      </div>

      <div className="hud-bottom">
        <div className="hud-dist">
          <div className="hud-dist-track">
            <div
              className="hud-dist-fill"
              style={{
                width: `${dist === null ? 0 : Math.min(100, (dist / maxCm) * 100)}%`,
                background: dist === null ? 'transparent' : d.guardEnabled && dist < d.guardCm ? 'var(--danger)' : dist < 40 ? 'var(--warn)' : 'var(--ok)'
              }}
            />
            {d.guardEnabled && <div className="hud-dist-guard" style={{ left: `${Math.min(100, (d.guardCm / maxCm) * 100)}%` }} />}
          </div>
          <span className="hud-dist-label">{dist === null ? 'no echo' : `${dist} cm`}</span>
        </div>
        {d.guardBlocking && <span className="hud-pill danger">GUARD: BLOCKED</span>}
      </div>
    </div>
  );
}
