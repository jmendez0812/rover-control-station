import { useCallback, useEffect, useState } from 'react';
import { Battery, Clock, Gamepad2, Keyboard, Lock, LockOpen, Maximize, Minimize, OctagonX, Radar, ShieldCheck, Square } from 'lucide-react';
import { Hud } from '../components/Hud';
import { RoutesPanel } from '../components/RoutesPanel';
import { RadarPanel } from '../components/RadarPanel';
import { EstopButton } from '../components/Shell';
import { useLinkQuality } from '../lib/useLinkQuality';
import { useRumbleEvents } from '../lib/rumble';
import type { AppSnapshot } from '@shared/types';
import type { DriveIntent } from '@shared/drive';
import { Badge, Button, HoldButton, Kbd, Metric, Notice, Panel, Switch } from '../components/ui';
import { CameraView } from '../components/CameraView';
import { DPad, MotorBars, Proximity } from '../components/widgets';
import { ESTOP_LABEL, ROBOT_STATE_LABEL, fmtDistance, keyLabel } from '../lib/format';
import { useLatestTelemetry } from '../lib/store';
import { useDriveInput } from '../lib/useDriveInput';
import { report } from '../lib/toast';

export function Drive({ snap }: { snap: AppSnapshot }) {
  const d = snap.drive;
  const c = snap.connection;
  const s = snap.settings;
  const tel = useLatestTelemetry();
  const input = useDriveInput(s.drive, true);
  const [arming, setArming] = useState(false);
  const [cockpit, setCockpit] = useState(false);
  const quality = useLinkQuality(snap);
  useRumbleEvents(snap, s.drive.gamepad.enabled && s.drive.gamepad.rumble);

  // Cockpit: full screen; Esc (or leaving browser fullscreen) exits.
  useEffect(() => {
    if (!cockpit) return;
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCockpit(false);
    };
    const onFs = () => {
      if (!document.fullscreenElement) setCockpit(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [cockpit]);

  const linkUp = c.phase === 'connected' || c.phase === 'degraded';
  const canArm = linkUp && d.estop === 'clear' && !!c.firmware?.motorsVerified && d.robotState === 'D';
  const driveEnabled = d.armed && d.blockReason === null;
  const fresh = linkUp && c.telemetryFresh && !!tel;

  const onPointer = useCallback(
    (i: DriveIntent) => {
      input.core.pointer = i;
      input.core.update();
    },
    [input.core]
  );

  const stop = async () => {
    input.core.releaseAll();
    report(await window.rover.stop());
  };

  const arm = async () => {
    setArming(true);
    report(await window.rover.arm(), 'Armed: the robot will respond to drive input.');
    setArming(false);
  };

  const b = s.drive.keyBindings;
  const held = (codes: string[]) => codes.some((k) => input.pressed.includes(k));
  const intent = d.intent;
  const dist = tel && fresh ? fmtDistance(tel.distanceCm, s.display.distanceUnit) : null;
  const hud = <Hud snap={snap} tel={tel} quality={quality} recording={!!snap.routes.recording} />;

  if (cockpit) {
    return (
      <div className="cockpit">
        <CameraView snap={snap} overlay={hud} />
        <div className="cockpit-bar">
          {d.armed ? (
            <Button onClick={() => void window.rover.disarm().then((r) => report(r, 'Disarmed.'))} icon={<Lock size={15} />}>
              Disarm
            </Button>
          ) : (
            <div style={{ width: 170 }}>
              <HoldButton holdMs={800} variant="ok" label="Hold to arm motors" disabled={!canArm || arming} onConfirm={arm} icon={<ShieldCheck size={16} />}>
                {arming ? 'Arming…' : 'Hold to arm'}
              </HoldButton>
            </div>
          )}
          <Button variant="danger" icon={<Square size={13} />} onClick={stop} disabled={!linkUp}>
            Stop
          </Button>
          <span className="muted" style={{ fontSize: 12 }}>
            Speed {d.speedPct}%
          </span>
          <input
            className="range"
            type="range"
            min={5}
            max={d.maxSpeedPct}
            value={d.speedPct}
            aria-label="Speed limit percent"
            style={{ ['--fill' as string]: `${((d.speedPct - 5) / Math.max(1, d.maxSpeedPct - 5)) * 100}%` }}
            onChange={(e) => void window.rover.setSpeed(Number(e.target.value))}
          />
          <span className="spacer" />
          <span className="muted" style={{ fontSize: 12 }}>
            W A S D · Space = E-STOP · Esc = exit
          </span>
          <Button icon={<Minimize size={15} />} onClick={() => setCockpit(false)}>
            Exit
          </Button>
          <EstopButton snap={snap} />
        </div>
      </div>
    );
  }

  return (
    <div className="drive-layout">
      <div className="drive-main">
        <Panel
          flush
          title="Camera"
          actions={
            <Button size="sm" variant="ghost" icon={<Maximize size={14} />} onClick={() => setCockpit(true)} title="Full-screen cockpit (Esc to exit)">
              Cockpit
            </Button>
          }
        >
          <div style={{ height: '100%', padding: 8, minHeight: 0 }}>
            <CameraView snap={snap} overlay={hud} />
          </div>
        </Panel>
        <div className="drive-metrics">
          <Metric icon={<Battery size={12} />} label="Battery (est.)" value={fresh ? tel!.batteryV.toFixed(2) : '—'} unit="V" missing={!fresh} tone={fresh && tel!.batteryV < s.safety.lowBatteryV ? 'warn' : undefined} />
          <Metric icon={<Radar size={12} />} label="Forward distance" value={dist ? dist.value : '—'} unit={dist?.unit} missing={!dist || tel?.distanceCm === null} />
          <Metric icon={<Clock size={12} />} label="Round trip" value={c.latencyMs ?? '—'} unit="ms" missing={c.latencyMs === null} />
          <Metric
            label="Applied L / R"
            value={d.applied ? `${d.applied.left} / ${d.applied.right}` : '—'}
            unit="%"
            missing={!d.applied}
            foot={d.guardBlocking ? <span className="text-danger">guard blocking</span> : 'reported by firmware'}
          />
        </div>
      </div>

      <aside className="drive-side" aria-label="Drive controls">
        {/* ---------------------------------------------------- arming */}
        <section className={`armbox ${d.estop !== 'clear' ? 'is-estop' : d.armed ? 'is-armed' : ''}`} aria-live="polite">
          <div className="row">
            {d.estop !== 'clear' ? <OctagonX size={20} className="text-danger" /> : d.armed ? <LockOpen size={20} className="text-ok" /> : <Lock size={20} className="muted" />}
            <span className={`armstate ${d.estop !== 'clear' ? 'text-danger' : d.armed ? 'text-ok' : ''}`}>
              {d.estop !== 'clear' ? 'E-STOP' : d.armed ? 'ARMED' : d.robotState ? ROBOT_STATE_LABEL[d.robotState].toUpperCase() : 'OFFLINE'}
            </span>
            <span className="spacer" />
            {c.transport === 'simulator' && <Badge tone="sim">SIM</Badge>}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {d.estop !== 'clear' ? ESTOP_LABEL[d.estop] : d.blockReason ?? 'Ready. Input moves the robot.'}
          </div>
          {d.armed ? (
            <Button block onClick={() => void window.rover.disarm().then((r) => report(r, 'Disarmed.'))} icon={<Lock size={15} />}>
              Disarm
            </Button>
          ) : (
            <HoldButton holdMs={800} variant="ok" label="Hold to arm motors" disabled={!canArm || arming} onConfirm={arm} icon={<ShieldCheck size={16} />}>
              {arming ? 'Arming…' : 'Hold to arm'}
            </HoldButton>
          )}
          {linkUp && c.firmware && !c.firmware.motorsVerified && (
            <Notice tone="warn">
              Firmware reports <b>MOTOR_PINMAP_VERIFIED = 0</b>. Motion is disabled at the controller until the pin map is confirmed (docs/HARDWARE.md §3).
            </Notice>
          )}
        </section>

        {/* ---------------------------------------------------- input */}
        <Panel
          title="Manual control"
          icon={<Keyboard size={14} />}
          actions={
            <Button size="sm" variant="danger" icon={<Square size={13} />} onClick={stop} disabled={!linkUp}>
              Stop
            </Button>
          }
        >
          <div className="stack">
            <DPad onIntent={onPointer} onStop={stop} disabled={!driveEnabled} active={intent} />
            <div className="input-indicator" style={{ justifyContent: 'center' }}>
              {s.drive.keyboardEnabled ? (
                <>
                  <Kbd on={held(b.forward)}>{keyLabel(b.forward[0] ?? '?')}</Kbd>
                  <Kbd on={held(b.left)}>{keyLabel(b.left[0] ?? '?')}</Kbd>
                  <Kbd on={held(b.backward)}>{keyLabel(b.backward[0] ?? '?')}</Kbd>
                  <Kbd on={held(b.right)}>{keyLabel(b.right[0] ?? '?')}</Kbd>
                  <span style={{ marginLeft: 6 }}>stop</span>
                  <Kbd>{keyLabel(b.stop[0] ?? '?')}</Kbd>
                  <span style={{ marginLeft: 6 }}>speed</span>
                  <Kbd>{keyLabel(b.speedDown[0] ?? '?')}</Kbd>
                  <Kbd>{keyLabel(b.speedUp[0] ?? '?')}</Kbd>
                </>
              ) : (
                <span>Keyboard driving is disabled in Settings.</span>
              )}
            </div>
            <div className="input-indicator" style={{ justifyContent: 'center' }}>
              <Gamepad2 size={13} />
              {!s.drive.gamepad.enabled ? 'Gamepad disabled' : input.gamepad.connected ? <span title={input.gamepad.id ?? ''}>Gamepad connected</span> : 'No gamepad (press a button to detect)'}
              {d.intent.source && <Badge tone="accent">input: {d.intent.source}</Badge>}
            </div>
          </div>
        </Panel>

        {/* ---------------------------------------------------- speed */}
        <Panel title="Speed limit" icon={<Clock size={14} />} actions={<span className="num">{d.speedPct}%</span>}>
          <div className="stack">
            <input
              className="range"
              type="range"
              min={5}
              max={d.maxSpeedPct}
              step={1}
              value={d.speedPct}
              aria-label="Speed limit percent"
              style={{ ['--fill' as string]: `${((d.speedPct - 5) / Math.max(1, d.maxSpeedPct - 5)) * 100}%` }}
              onChange={(e) => void window.rover.setSpeed(Number(e.target.value))}
            />
            <div className="row">
              {s.drive.speedPresets.map((p) => (
                <Button key={p} size="sm" variant={d.speedPct === p ? 'primary' : 'default'} onClick={() => void window.rover.setSpeed(p)}>
                  {p}%
                </Button>
              ))}
              <span className="spacer" />
              <span className="muted" style={{ fontSize: 11 }}>
                ceiling {d.maxSpeedPct}% · turn {d.turnRatePct}%
              </span>
            </div>
            <div className="field-help">Percent of the firmware PWM cap, not a physical speed: the robot has no wheel encoders.</div>
          </div>
        </Panel>

        <RoutesPanel snap={snap} />

        <RadarPanel snap={snap} />

        {/* ---------------------------------------------------- motors */}
        <Panel title="Motors" icon={<Gamepad2 size={14} />} actions={<span className="muted" style={{ fontSize: 11 }}>line = commanded · bar = applied</span>}>
          <MotorBars commanded={d.commanded} applied={d.applied} />
        </Panel>

        {/* ---------------------------------------------------- guard */}
        <Panel title="Collision guard" icon={<Radar size={14} />} actions={d.guardBlocking ? <Badge tone="danger">BLOCKING</Badge> : d.guardEnabled ? <Badge tone="ok">ON</Badge> : <Badge>OFF</Badge>}>
          <div className="stack">
            <Proximity cm={fresh ? (tel?.distanceCm ?? null) : null} guardCm={d.guardCm} guardOn={d.guardEnabled} />
            <Switch
              checked={d.guardEnabled}
              onChange={(v) => void window.rover.setCollisionGuard(v).then((r) => report(r))}
              label={`Block forward motion under ${d.guardCm} cm`}
            />
            <div className="field-help">Enforced in firmware. A missing or stale ultrasonic reading also blocks forward motion while the guard is on.</div>
          </div>
        </Panel>
      </aside>
    </div>
  );
}
