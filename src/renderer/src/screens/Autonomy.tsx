import type { ReactNode } from 'react';
import { CirclePlay, Gamepad2, Radar, Route as RouteIcon, ScanLine, ShieldCheck, Waypoints } from 'lucide-react';
import type { AppSnapshot } from '@shared/types';
import { Badge, Notice, Switch } from '../components/ui';
import { useLatestTelemetry } from '../lib/store';
import { report } from '../lib/toast';

type Status = 'active' | 'available' | 'blocked' | 'not-implemented' | 'unavailable';

const STATUS: Record<Status, { label: string; tone: 'ok' | 'accent' | 'warn' | 'neutral' | 'danger' }> = {
  active: { label: 'Active', tone: 'ok' },
  available: { label: 'Implemented · unverified on hardware', tone: 'accent' },
  blocked: { label: 'Blocked: needs verification', tone: 'warn' },
  'not-implemented': { label: 'Not implemented', tone: 'neutral' },
  unavailable: { label: 'Unavailable on this hardware', tone: 'neutral' }
};

function Mode({ icon, title, status, children, active }: { icon: ReactNode; title: string; status: Status; children: ReactNode; active?: boolean }) {
  return (
    <section className={`mode ${active ? 'active' : ''}`} aria-label={title}>
      <div className="mode-head">
        <span className="mode-icon">{icon}</span>
        <div>
          <h3>{title}</h3>
          <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>
        </div>
      </div>
      {children}
    </section>
  );
}

export function Autonomy({ snap }: { snap: AppSnapshot }) {
  const tel = useLatestTelemetry();
  const d = snap.drive;
  const linkUp = snap.connection.phase === 'connected' || snap.connection.phase === 'degraded';
  const usValid = linkUp && snap.connection.telemetryFresh && tel?.distanceCm !== null && tel !== null;

  return (
    <div className="page">
      <Notice tone="info">
        Modes are enabled one at a time, only after the sensors they depend on are identified and verified. The manual e-stop, the firmware watchdog and the speed ceiling always override every mode. Nothing here starts moving the
        robot by itself.
      </Notice>
      <div className="grid-3">
        <Mode icon={<Gamepad2 size={18} />} title="Manual control" status="active" active>
          <p>Operator drives with keyboard, on-screen pad or gamepad. Every command is limited by the speed ceiling and stops when input is released or stale.</p>
        </Mode>

        <Mode icon={<ShieldCheck size={18} />} title="Collision guard (assisted)" status={d.guardEnabled ? 'active' : 'available'} active={d.guardEnabled}>
          <p>Firmware blocks net-forward motion while the ultrasonic reading is under {d.guardCm} cm, or invalid. Reverse and turning in place stay available.</p>
          <ul>
            <li>Runs on the controller, so it reacts without the USB round trip.</li>
            <li>Fail-safe: no echo or stale reading counts as "blocked".</li>
            <li>Assumes the sensor faces forward. The pan servo is not driven by this firmware.</li>
          </ul>
          <div className="row">
            <Switch checked={d.guardEnabled} onChange={(v) => void window.rover.setCollisionGuard(v).then((r) => report(r))} label="Enable guard" />
            <span className="spacer" />
            <Badge tone={usValid ? 'ok' : 'warn'}>{usValid ? `sensor: ${tel?.distanceCm} cm` : 'sensor: no valid reading'}</Badge>
          </div>
        </Mode>

        <Mode icon={<ScanLine size={18} />} title="Line following" status="blocked">
          <p>Needs the line module identified, its polarity measured and thresholds calibrated before any motion logic is written. Live raw values for calibration:</p>
          <div className="row num" style={{ fontSize: 13 }}>
            {(['L', 'M', 'R'] as const).map((k, i) => (
              <Badge key={k} tone="neutral">
                {k} {tel && linkUp ? tel.line[i] : '—'}
              </Badge>
            ))}
          </div>
          <ul>
            <li>Record readings over the floor and over the line for each sensor.</li>
            <li>Confirm which direction (high or low) means "line". It is not assumed.</li>
          </ul>
        </Mode>

        <Mode icon={<Radar size={18} />} title="Obstacle avoidance" status="not-implemented">
          <p>Planned after the collision guard is verified on hardware: it reuses the same sensor validity rules, with a stop distance, maximum speed and recovery turn.</p>
        </Mode>

        <Mode icon={<CirclePlay size={18} />} title="Recorded playback" status="not-implemented">
          <p>Lower priority than manual control and safety. When added, replay will need explicit confirmation, a connected and armed robot, and a visible stop control.</p>
        </Mode>

        <Mode icon={<Waypoints size={18} />} title="Waypoint navigation" status="unavailable">
          <p>Needs position estimation (wheel encoders or external localisation), which this hardware does not have. No mapping or SLAM is offered.</p>
        </Mode>
      </div>
      <Notice tone="info" icon={<RouteIcon size={16} />}>
        See <code>docs/HARDWARE.md</code> for the sensor verification checklist that unblocks each mode.
      </Notice>
    </div>
  );
}
