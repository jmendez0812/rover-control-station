import { useEffect, useState } from 'react';
import { Circle, Play, Route as RouteIcon, Square, Trash } from 'lucide-react';
import type { AppSnapshot, RouteSummary } from '@shared/types';
import { Button, ConfirmDialog, Panel } from './ui';
import { useNow } from '../lib/store';
import { report } from '../lib/toast';

/** Record & replay. Replay commands, not positions: no encoders, so results vary. */
export function RoutesPanel({ snap }: { snap: AppSnapshot }) {
  const r = snap.routes;
  const d = snap.drive;
  const now = useNow(250);
  const [name, setName] = useState('');
  const [confirmPlay, setConfirmPlay] = useState<RouteSummary | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<RouteSummary | null>(null);
  useEffect(() => {
    if (!r.recording) setName('');
  }, [r.recording]);

  const recSecs = r.recording ? (now - r.recording.startedAt) / 1000 : 0;
  const replayPct = r.replay ? Math.min(100, ((now - r.replay.startedAt) / Math.max(1, r.replay.durationMs)) * 100) : 0;

  return (
    <Panel
      title="Routes"
      icon={<RouteIcon size={14} />}
      actions={
        r.recording ? (
          <span className="hud-pill danger rec" style={{ height: 22 }}>
            ● REC {recSecs.toFixed(0)}s
          </span>
        ) : null
      }
    >
      <div className="stack">
        {r.replay ? (
          <>
            <div className="row">
              <b style={{ fontSize: 13 }}>Replaying “{r.replay.name}”</b>
              <span className="spacer" />
              <Button size="sm" variant="danger" icon={<Square size={13} />} onClick={async () => report(await window.rover.routeReplayStop())}>
                Stop
              </Button>
            </div>
            <div className="proximity-track">
              <div className="proximity-fill" style={{ width: `${replayPct}%`, background: 'var(--accent)' }} />
            </div>
            <div className="field-help">Any drive input, the Stop button or the E-STOP ends the replay.</div>
          </>
        ) : r.recording ? (
          <div className="input-group">
            <input className="input" placeholder="Route name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Route name" />
            <Button variant="primary" onClick={async () => report(await window.rover.routeRecordStop(name), 'Route saved.')}>
              Save
            </Button>
            <Button onClick={async () => report(await window.rover.routeRecordCancel())}>Discard</Button>
          </div>
        ) : (
          <Button block icon={<Circle size={13} className="text-danger" />} disabled={!d.armed} onClick={async () => report(await window.rover.routeRecordStart())} title={d.armed ? 'Start recording your driving' : 'Arm the robot to record'}>
            Record a route
          </Button>
        )}

        {r.routes.length === 0 ? (
          <div className="field-help">No routes yet. Arm, press Record, drive, then Save.</div>
        ) : (
          <div className="routes-list">
            {r.routes.map((rt) => (
              <div key={rt.id} className="routes-item">
                <div style={{ minWidth: 0 }}>
                  <div className="routes-name">{rt.name}</div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {(rt.durationMs / 1000).toFixed(1)} s · {rt.speedPct}% speed
                  </div>
                </div>
                <span className="spacer" />
                <Button size="sm" variant="ghost" icon={<Play size={13} />} aria-label={`Replay ${rt.name}`} disabled={!d.armed || !!r.replay || !!r.recording} onClick={() => setConfirmPlay(rt)} />
                <Button size="sm" variant="ghost" icon={<Trash size={13} />} aria-label={`Delete ${rt.name}`} disabled={r.replay?.id === rt.id} onClick={() => setConfirmDelete(rt)} />
              </div>
            ))}
          </div>
        )}
        {r.lastStopReason && !r.replay && <div className="field-help">Last replay: {r.lastStopReason}.</div>}
      </div>

      {confirmPlay && (
        <ConfirmDialog title={`Replay “${confirmPlay.name}”?`} confirmLabel="Replay now" onClose={() => setConfirmPlay(null)} onConfirm={async () => report(await window.rover.routeReplay(confirmPlay.id, 'REPLAY'))}>
          The robot will drive on its own for {(confirmPlay.durationMs / 1000).toFixed(1)} s, repeating the recorded commands at {confirmPlay.speedPct}% speed. Without wheel encoders the path will not match exactly (battery and floor
          change it). Make sure the area is clear. Any key, the Stop button or the E-STOP ends it.
        </ConfirmDialog>
      )}
      {confirmDelete && (
        <ConfirmDialog title={`Delete “${confirmDelete.name}”?`} confirmLabel="Delete" danger onClose={() => setConfirmDelete(null)} onConfirm={async () => report(await window.rover.routeDelete(confirmDelete.id))}>
          This permanently removes the saved route.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
