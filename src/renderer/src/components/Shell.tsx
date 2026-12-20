import { useState } from 'react';
import {
  Activity,
  Bot,
  Camera,
  FlaskConical,
  Gamepad2,
  LayoutDashboard,
  OctagonX,
  Plug,
  Settings as SettingsIcon,
  ShieldAlert,
  Stethoscope,
  Unplug,
  Usb,
  Video,
  Wifi
} from 'lucide-react';
import type { AppSnapshot } from '@shared/types';
import { Button, Dialog, HoldButton, Notice } from './ui';
import { CAMERA_LABEL, CAMERA_TONE, ESTOP_LABEL, PHASE_LABEL, PHASE_TONE, ROBOT_STATE_LABEL, fmtAge, keyLabel } from '../lib/format';
import { useNow } from '../lib/store';
import { useLinkQuality } from '../lib/useLinkQuality';
import { SignalBars } from './Hud';
import { report } from '../lib/toast';

export type Route = 'dashboard' | 'drive' | 'camera' | 'telemetry' | 'autonomy' | 'diagnostics' | 'settings';

export const ROUTES: Array<{ id: Route; label: string; icon: typeof Activity; hint?: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'drive', label: 'Drive', icon: Gamepad2 },
  { id: 'camera', label: 'Camera', icon: Camera },
  { id: 'telemetry', label: 'Telemetry', icon: Activity },
  { id: 'autonomy', label: 'Autonomous Modes', icon: Bot },
  { id: 'diagnostics', label: 'Diagnostics', icon: Stethoscope },
  { id: 'settings', label: 'Settings', icon: SettingsIcon }
];

export function Sidebar({ route, onNavigate, snap }: { route: Route; onNavigate: (r: Route) => void; snap: AppSnapshot | null }) {
  return (
    <nav className="sidebar" aria-label="Main navigation">
      <div className="brand">
        <div className="brand-mark" aria-hidden>
          <Bot size={18} />
        </div>
        <div>
          <div className="brand-name">Rover Control</div>
          <div className="brand-sub">Ground station</div>
        </div>
      </div>
      {ROUTES.map(({ id, label, icon: Icon }, i) => (
        <button key={id} className="nav-item" aria-current={route === id ? 'page' : undefined} onClick={() => onNavigate(id)} title={`${label} (Ctrl+${i + 1})`}>
          <Icon size={17} aria-hidden />
          {label}
          <span className="nav-hint">^{i + 1}</span>
        </button>
      ))}
      <div className="sidebar-foot">
        <span>v{snap?.appVersion ?? '…'}</span>
        <span>Protocol v1{snap?.connection.firmware ? ` · FW ${snap.connection.firmware.firmwareVersion}` : ''}</span>
      </div>
    </nav>
  );
}

export function StatusBar({ title, snap, onNavigate }: { title: string; snap: AppSnapshot | null; onNavigate: (r: Route) => void }) {
  const now = useNow(500);
  const [busy, setBusy] = useState(false);
  const quality = useLinkQuality(snap);
  if (!snap) return <header className="statusbar" />;
  const c = snap.connection;
  const d = snap.drive;
  const linkUp = c.phase === 'connected' || c.phase === 'degraded';
  const cs = snap.settings.connection;
  const method = c.transport ?? (cs.method === 'wifi' || cs.method === 'elegoo' ? 'tcp' : cs.method);
  const transportIcon = method === 'simulator' ? <FlaskConical size={14} /> : method === 'tcp' ? <Wifi size={14} /> : <Usb size={14} />;
  const transportLabel =
    method === 'simulator'
      ? 'Simulator'
      : c.port
        ? `${method === 'tcp' ? 'Wi-Fi ' : ''}${c.port}${c.baudRate ? ` · ${c.baudRate}` : ''}`
        : method === 'tcp'
          ? `Wi-Fi ${(cs.method === 'elegoo' ? cs.elegooHost : cs.wifiHost) || 'no address'}`
          : (snap.settings.connection.serialPath ?? 'No port');
  // Clamp: a snapshot can be newer than the last re-render tick.
  const telAge = c.lastTelemetryAt ? Math.max(0, now - c.lastTelemetryAt) : null;

  const toggle = async () => {
    setBusy(true);
    try {
      if (c.phase === 'disconnected' || c.phase === 'error') report(await window.rover.connect());
      else report(await window.rover.disconnect());
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className="statusbar">
      <h1 className="statusbar-title">{title}</h1>
      <div className="status-strip" aria-label="System status">
        <span className="status-chip" title={c.error ?? c.degradedReason ?? undefined}>
          <span className={`dot ${PHASE_TONE[c.phase]} ${c.phase === 'connecting' || c.phase === 'reconnecting' ? 'pulse' : ''}`} aria-hidden />
          <b>{PHASE_LABEL[c.phase]}</b>
          {c.phase === 'reconnecting' && <span>{`${c.reconnectAttempt}/${c.maxReconnectAttempts}`}</span>}
        </span>
        <span className="status-chip" title={`Connection method: ${transportLabel}`}>
          {transportIcon}
          <span className="chip-text">{transportLabel}</span>
        </span>
        {d.estop !== 'clear' ? (
          // E-stop status takes over the state chip so it is never the chip that gets clipped.
          <span className="status-chip" style={{ borderColor: 'var(--danger)', color: 'var(--danger-hi)' }} title={ESTOP_LABEL[d.estop]}>
            <OctagonX size={14} />
            <b style={{ color: 'inherit' }}>{d.estop === 'acknowledged' ? 'E-stop latched' : d.estop === 'unreachable' ? 'E-stop undelivered' : 'E-stop sent'}</b>
          </span>
        ) : (
          linkUp && (
            <span className="status-chip" title="Robot-reported state">
              <ShieldAlert size={14} />
              <b>{d.robotState ? ROBOT_STATE_LABEL[d.robotState] : '—'}</b>
            </span>
          )
        )}
        {linkUp && (
          <span className="status-chip" title="Age of the last telemetry frame">
            <SignalBars q={quality} />
            <span className={c.telemetryFresh ? '' : 'text-warn'}>{telAge === null ? 'no telemetry' : `${(telAge / 1000).toFixed(1)} s`}</span>
            {c.latencyMs !== null && <span className="muted chip-extra">· {c.latencyMs} ms RTT</span>}
          </span>
        )}
        <button className="status-chip" style={{ cursor: 'pointer' }} onClick={() => onNavigate('camera')} title="Camera status: open the camera view">
          <Video size={14} />
          <span className={`dot ${CAMERA_TONE[snap.camera.phase]}`} aria-hidden />
          {CAMERA_LABEL[snap.camera.phase]}
        </button>
      </div>
      <div className="statusbar-actions">
        <Button
          onClick={toggle}
          loading={busy}
          icon={c.phase === 'disconnected' || c.phase === 'error' ? <Plug size={15} /> : <Unplug size={15} />}
          variant={c.phase === 'disconnected' || c.phase === 'error' ? 'primary' : 'default'}
          aria-label={c.phase === 'disconnected' || c.phase === 'error' ? 'Connect to robot' : c.phase === 'connecting' ? 'Cancel connection attempt' : 'Disconnect from robot'}
        >
          <span className="chip-text">{c.phase === 'disconnected' || c.phase === 'error' ? 'Connect' : c.phase === 'connecting' ? 'Cancel' : 'Disconnect'}</span>
        </Button>
        <EstopButton snap={snap} />
      </div>
    </header>
  );
}

export function EstopButton({ snap }: { snap: AppSnapshot }) {
  const [resetOpen, setResetOpen] = useState(false);
  const d = snap.drive;
  const latched = d.estop !== 'clear';
  const keys = snap.settings.drive.keyBindings.emergencyStop;
  return (
    <>
      {latched ? (
        <button className="estop latched" onClick={() => setResetOpen(true)} aria-label="Emergency stop is latched. Open reset procedure.">
          <OctagonX size={22} aria-hidden />
          <span>RESET E-STOP</span>
        </button>
      ) : (
        <button className="estop" onClick={() => window.rover.emergencyStop('button')} aria-label="Emergency stop">
          <OctagonX size={22} aria-hidden />
          <span>E-STOP</span>
          {keys[0] && <span className="estop-key">{keyLabel(keys[0])}</span>}
        </button>
      )}
      {resetOpen && <EstopResetDialog snap={snap} onClose={() => setResetOpen(false)} />}
    </>
  );
}

function EstopResetDialog({ snap, onClose }: { snap: AppSnapshot; onClose: () => void }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = snap.drive;
  const stillLatched = d.estop !== 'clear';
  return (
    <Dialog
      title="Emergency stop: reset procedure"
      icon={<OctagonX size={20} className="text-danger" />}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Keep latched</Button>
          <div style={{ width: 220 }}>
            <HoldButton
              holdMs={1500}
              variant="danger"
              label="Hold for 1.5 seconds to reset the emergency stop"
              disabled={!checked || busy || !stillLatched}
              onConfirm={async () => {
                setBusy(true);
                const ok = report(await window.rover.resetEmergencyStop('RESET'), 'E-stop reset. Robot is DISARMED: arm again to drive.');
                setBusy(false);
                if (ok) onClose();
              }}
            >
              Hold to reset
            </HoldButton>
          </div>
        </>
      }
    >
      <div className="kv">
        <div>Status</div>
        <div>{ESTOP_LABEL[d.estop]}</div>
        <div>Activated</div>
        <div>{d.estopSince ? fmtAge(d.estopSince) : '—'}</div>
        <div>Controller</div>
        <div>{d.robotState ? ROBOT_STATE_LABEL[d.robotState] : 'not reachable'}</div>
      </div>
      {d.estop === 'unreachable' && (
        <Notice tone="danger">
          The stop was <b>not confirmed</b> by the robot. If it may still be powered, switch it off at the battery switch before approaching.
        </Notice>
      )}
      <Notice tone="info">
        Resetting returns the robot to <b>DISARMED</b>. It will not move until you arm it again. All drive inputs must be released.
      </Notice>
      <label className="switch">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>The area around the robot is clear and the cause of the stop has been dealt with.</span>
      </label>
    </Dialog>
  );
}

export function SimBanner() {
  return (
    <div className="sim-banner" role="status">
      <FlaskConical size={13} aria-hidden /> Simulation: no physical robot connected. All data is synthetic.
    </div>
  );
}
