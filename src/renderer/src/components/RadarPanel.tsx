import { Radar } from 'lucide-react';
import type { AppSnapshot, RadarPoint } from '@shared/types';
import { Badge, Button, Panel } from './ui';
import { useNow } from '../lib/store';
import { report } from '../lib/toast';

const MAX_CM = 200;
const W = 240;
const H = 130;
const CX = W / 2;
const CY = H - 8;
const R = H - 16;

/** Servo angle (90 = ahead, >90 = left) → SVG point at distance fraction f. */
function polar(angleDeg: number, f: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [CX + Math.cos(rad) * R * f, CY - Math.sin(rad) * R * f];
}

function dirLabel(angle: number): string {
  return angle > 90 ? `${angle - 90}° left` : angle < 90 ? `${90 - angle}° right` : 'ahead';
}

export function RadarPlot({ points, scanning }: { points: RadarPoint[]; scanning: boolean }) {
  const sorted = [...points].sort((a, b) => b.angle - a.angle);
  const hits = sorted.filter((p) => p.cm !== null);
  const outline = hits.map((p) => polar(p.angle, Math.min(1, (p.cm as number) / MAX_CM)).join(',')).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="radar-plot" role="img" aria-label="Radar sweep: distance by direction">
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <path key={f} d={`M ${CX - R * f} ${CY} A ${R * f} ${R * f} 0 0 1 ${CX + R * f} ${CY}`} className="radar-ring" />
      ))}
      {[30, 60, 90, 120, 150].map((a) => {
        const [x, y] = polar(a, 1);
        return <line key={a} x1={CX} y1={CY} x2={x} y2={y} className="radar-spoke" />;
      })}
      <text x={CX + R * 0.5 + 2} y={CY - 2} className="radar-label">
        {MAX_CM / 2}
      </text>
      <text x={CX + R - 30} y={CY - 2} className="radar-label">
        {MAX_CM} cm
      </text>
      {hits.length > 1 && <polyline points={outline} className="radar-outline" />}
      {sorted.map((p) => {
        if (p.cm === null) {
          const [x, y] = polar(p.angle, 1);
          return (
            <circle key={p.angle} cx={x} cy={y} r={2.5} className="radar-miss">
              <title>{`${dirLabel(p.angle)}: no echo`}</title>
            </circle>
          );
        }
        const [x, y] = polar(p.angle, Math.min(1, p.cm / MAX_CM));
        return (
          <circle key={p.angle} cx={x} cy={y} r={3.5} className={p.cm < 30 ? 'radar-hit near' : 'radar-hit'}>
            <title>{`${dirLabel(p.angle)}: ${p.cm} cm`}</title>
          </circle>
        );
      })}
      <rect x={CX - 6} y={CY - 4} width={12} height={10} rx={2} className="radar-robot" />
      {scanning && <circle cx={CX} cy={CY} r={R} className="radar-pulse" />}
    </svg>
  );
}

/** Ultrasonic sweep on the pan servo. Points are a snapshot in time, not a map. */
export function RadarPanel({ snap }: { snap: AppSnapshot }) {
  const r = snap.radar;
  const now = useNow(1000);
  const linkUp = snap.connection.phase === 'connected' || snap.connection.phase === 'degraded';
  const moving = !!snap.drive.applied && (snap.drive.applied.left !== 0 || snap.drive.applied.right !== 0);
  const age = r.lastScanAt ? Math.max(0, Math.round((now - r.lastScanAt) / 1000)) : null;
  const best = r.points.filter((p) => p.cm !== null).sort((a, b) => (b.cm as number) - (a.cm as number))[0];

  return (
    <Panel title="Radar scan" icon={<Radar size={14} />} actions={r.scanning ? <Badge tone="warn">SCANNING</Badge> : age !== null ? <Badge>{age}s ago</Badge> : null}>
      <div className="stack">
        <RadarPlot points={r.points} scanning={r.scanning} />
        <div className="row">
          <Button size="sm" disabled={!linkUp || r.scanning || moving} onClick={() => void window.rover.radarScan().then((res) => report(res))}>
            {r.scanning ? 'Scanning…' : 'Scan'}
          </Button>
          <span className="spacer" />
          {best && !r.scanning && (
            <span className="muted" style={{ fontSize: 11 }}>
              most open: {dirLabel(best.angle)} ({best.cm} cm)
            </span>
          )}
        </div>
        {r.error && <div className="field-error">{r.error}</div>}
        <div className="field-help">Robot must be stopped. Firmware holds the motors at zero during the ~4 s sweep. Hollow dots = no echo (far, soft or angled surface).</div>
      </div>
    </Panel>
  );
}
