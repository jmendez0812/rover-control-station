import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import type { LogEvent, LogLevel } from '@shared/types';
import type { DriveIntent, MotorCommand } from '@shared/drive';
import { fmtClock } from '../lib/format';

// ------------------------------------------------------------------ chart

export interface Series {
  label: string;
  color: string;
  points: Array<{ t: number; v: number | null }>;
  dashed?: boolean;
}

/** Minimal SVG time-series chart. Nulls break the line instead of being interpolated. */
export function LineChart({
  series,
  windowSec,
  height = 150,
  yMin,
  yMax,
  unit = '',
  refLines = []
}: {
  series: Series[];
  windowSec: number;
  height?: number;
  yMin?: number;
  yMax?: number;
  unit?: string;
  refLines?: Array<{ v: number; color: string; label?: string }>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const padL = 40;
  const padR = 8;
  const padT = 8;
  const padB = 22;
  const now = Date.now();
  const t0 = now - windowSec * 1000;

  const { lo, hi } = useMemo(() => {
    const vals = series.flatMap((s) => s.points.map((p) => p.v)).filter((v): v is number => v !== null);
    let lo = yMin ?? (vals.length ? Math.min(...vals) : 0);
    let hi = yMax ?? (vals.length ? Math.max(...vals) : 1);
    if (hi - lo < 1e-6) {
      hi += 1;
      lo -= 1;
    }
    if (yMin === undefined || yMax === undefined) {
      const pad = (hi - lo) * 0.1;
      if (yMin === undefined) lo -= pad;
      if (yMax === undefined) hi += pad;
    }
    return { lo, hi };
  }, [series, yMin, yMax]);

  const x = (t: number) => padL + ((t - t0) / (windowSec * 1000)) * (w - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const ticks = [lo, (lo + hi) / 2, hi];

  const paths = series.map((s) => {
    let d = '';
    let pen = false;
    for (const p of s.points) {
      if (p.t < t0 || p.v === null) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
      pen = true;
    }
    return d;
  });

  const hasData = series.some((s) => s.points.some((p) => p.v !== null && p.t >= t0));

  return (
    <div ref={ref}>
      <svg className="chart" width={w} height={height} role="img" aria-label={`Chart of ${series.map((s) => s.label).join(', ')}`}>
        <g className="grid">
          {ticks.map((t, i) => (
            <line key={i} x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} />
          ))}
        </g>
        <g className="axis">
          {ticks.map((t, i) => (
            <text key={i} x={padL - 6} y={y(t) + 3} textAnchor="end">
              {fmtTick(t, hi - lo)}
              {i === 2 ? unit : ''}
            </text>
          ))}
          <text x={padL} y={height - 2}>
            −{windowSec}s
          </text>
          <text x={w - padR} y={height - 2} textAnchor="end">
            now
          </text>
        </g>
        {refLines.map((r, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={y(r.v)} y2={y(r.v)} stroke={r.color} strokeDasharray="4 4" strokeWidth={1} />
            {r.label && (
              <text x={w - padR - 4} y={y(r.v) - 4} textAnchor="end" fill={r.color} fontSize={10} fontFamily="var(--font-mono)">
                {r.label}
              </text>
            )}
          </g>
        ))}
        {paths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke={series[i].color} strokeWidth={1.6} strokeDasharray={series[i].dashed ? '5 4' : undefined} strokeLinejoin="round" />
        ))}
        {!hasData && (
          <text x={(w + padL) / 2} y={height / 2} textAnchor="middle" fill="var(--text-3)" fontSize={12}>
            No data in this window
          </text>
        )}
      </svg>
      <div className="chart-legend">
        {series.map((s) => (
          <span key={s.label}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Decimals follow the axis span, so a 0–400 cm axis reads "0", not "0.00". */
function fmtTick(v: number, span: number): string {
  const decimals = span >= 20 ? 0 : span >= 2 ? 1 : 2;
  return v.toFixed(decimals);
}

// ---------------------------------------------------------- motor bars

export function MotorBars({ commanded, applied }: { commanded: MotorCommand; applied: MotorCommand | null }) {
  const bar = (label: string, cmd: number, app: number | null) => {
    const v = app ?? 0;
    const h = (Math.abs(v) / 100) * 50;
    const top = v >= 0 ? 50 - h : 50;
    return (
      <div className="motor">
        <div className="motor-track" role="meter" aria-label={`${label} motor applied`} aria-valuemin={-100} aria-valuemax={100} aria-valuenow={v}>
          {app !== null && <div className={`motor-fill ${v < 0 ? 'rev' : ''}`} style={{ top: `${top}%`, height: `${h}%` }} />}
          <div className="motor-cmd" style={{ top: `${50 - cmd / 2}%` }} title="Commanded" />
        </div>
        <div className="motor-label">{label}</div>
        <div className="num" style={{ fontSize: 12 }}>
          {app === null ? '—' : `${v > 0 ? '+' : ''}${v}%`}
        </div>
      </div>
    );
  };
  return (
    <div className="motor-bars">
      {bar('Left', commanded.left, applied?.left ?? null)}
      {bar('Right', commanded.right, applied?.right ?? null)}
    </div>
  );
}

// ------------------------------------------------------------ proximity

export function Proximity({ cm, guardCm, guardOn, maxCm = 150 }: { cm: number | null; guardCm: number; guardOn: boolean; maxCm?: number }) {
  const pct = cm === null ? 0 : Math.min(100, (cm / maxCm) * 100);
  const color = cm === null ? 'var(--text-3)' : guardOn && cm < guardCm ? 'var(--danger)' : cm < guardCm * 2 ? 'var(--warn)' : 'var(--ok)';
  return (
    <div className="proximity">
      <div className="proximity-track" role="meter" aria-label="Forward distance" aria-valuemin={0} aria-valuemax={maxCm} aria-valuenow={cm ?? undefined}>
        <div className="proximity-fill" style={{ width: `${pct}%`, background: color }} />
        {guardOn && <div className="proximity-guard" style={{ left: `${Math.min(100, (guardCm / maxCm) * 100)}%` }} title={`Guard ${guardCm} cm`} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ dpad

type Dir = 'up' | 'down' | 'left' | 'right';
const DIR_INTENT: Record<Dir, DriveIntent> = {
  up: { throttle: 1, turn: 0 },
  down: { throttle: -1, turn: 0 },
  left: { throttle: 0, turn: -1 },
  right: { throttle: 0, turn: 1 }
};

/** On-screen hold-to-drive pad. Releasing, leaving or cancelling the pointer stops. */
export function DPad({ onIntent, onStop, disabled, active }: { onIntent: (i: DriveIntent) => void; onStop: () => void; disabled: boolean; active: DriveIntent }) {
  const btn = (dir: Dir, Icon: typeof ArrowUp, area: string) => {
    const on = (dir === 'up' && active.throttle > 0) || (dir === 'down' && active.throttle < 0) || (dir === 'left' && active.turn < 0) || (dir === 'right' && active.turn > 0);
    return (
      <button
        type="button"
        style={{ gridArea: area }}
        className={on ? 'active' : ''}
        disabled={disabled}
        aria-label={`Drive ${dir === 'up' ? 'forward' : dir === 'down' ? 'reverse' : `turn ${dir}`} (hold)`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          onIntent(DIR_INTENT[dir]);
        }}
        onPointerUp={() => onIntent({ throttle: 0, turn: 0 })}
        onPointerCancel={() => onIntent({ throttle: 0, turn: 0 })}
        onLostPointerCapture={() => onIntent({ throttle: 0, turn: 0 })}
      >
        <Icon size={22} />
      </button>
    );
  };
  return (
    <div className="dpad" style={{ gridTemplateAreas: "'. u .' 'l c r' '. d .'" }}>
      {btn('up', ArrowUp, 'u')}
      {btn('left', ArrowLeft, 'l')}
      <button type="button" style={{ gridArea: 'c' }} className="dpad-center" onClick={onStop} aria-label="Stop">
        STOP
      </button>
      {btn('right', ArrowRight, 'r')}
      {btn('down', ArrowDown, 'd')}
    </div>
  );
}

// ------------------------------------------------------------ event list

export function EventList({ events, limit = 50, minLevel = 'INFO' }: { events: LogEvent[]; limit?: number; minLevel?: LogLevel }) {
  const rank: Record<LogLevel, number> = { DEBUG: 0, INFO: 1, WARNING: 2, ERROR: 3, CRITICAL: 4 };
  const shown = events.filter((e) => rank[e.level] >= rank[minLevel]).slice(-limit).reverse();
  if (!shown.length) return <div className="empty" style={{ padding: 24 }}>No events yet.</div>;
  return (
    <div className="events" role="log" aria-label="Recent events">
      {shown.map((e) => (
        <div className="event" key={e.id}>
          <span className="event-time">{fmtClock(e.at)}</span>
          <span className={`lvl ${e.level}`}>{e.level}</span>
          <span className="event-msg">{e.message}</span>
        </div>
      ))}
    </div>
  );
}
