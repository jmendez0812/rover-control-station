import { useState } from 'react';
import { Activity, Info, Trash } from 'lucide-react';
import type { AppSnapshot } from '@shared/types';
import { METRICS } from '@shared/metrics';
import { Badge, Button, Empty, Metric, Panel, Segmented } from '../components/ui';
import { LineChart } from '../components/widgets';
import { fmtDistance, fmtDuration } from '../lib/format';
import { store, useLatestTelemetry, useTelemetryHistory } from '../lib/store';

const WINDOWS = [30, 60, 120, 300] as const;

export function Telemetry({ snap }: { snap: AppSnapshot }) {
  const [win, setWin] = useState<number>(Math.min(snap.settings.telemetry.historySeconds, 60));
  const { samples, latency } = useTelemetryHistory(win);
  const tel = useLatestTelemetry();
  const c = snap.connection;
  const linkUp = c.phase === 'connected' || c.phase === 'degraded';
  const fresh = linkUp && c.telemetryFresh && !!tel;
  const sim = tel?.origin === 'simulation';
  const unit = snap.settings.display.distanceUnit;
  const conv = (cm: number | null) => (cm === null ? null : unit === 'in' ? cm / 2.54 : cm);
  const raw = snap.settings.display.showRawValues;

  if (!tel) {
    return (
      <div className="page">
        <Panel>
          <Empty icon={<Activity size={28} />} title="No telemetry yet">
            Charts appear once a controller is connected. Only data actually received is shown: nothing is interpolated or invented.
          </Empty>
        </Panel>
        <ProvenanceTable />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <Badge tone={sim ? 'sim' : fresh ? 'ok' : 'warn'} dot>
            {sim ? 'SIMULATED DATA' : fresh ? 'LIVE HARDWARE DATA' : 'STALE: no fresh telemetry'}
          </Badge>
          <span className="muted">
            {samples.length} samples · controller uptime {fmtDuration(tel.uptimeMs)}
          </span>
        </div>
        <div className="row">
          <Segmented label="History window" value={String(win)} options={WINDOWS.map((w) => ({ value: String(w), label: w < 60 ? `${w}s` : `${w / 60}m` }))} onChange={(v) => setWin(Number(v))} />
          <Button size="sm" variant="ghost" icon={<Trash size={14} />} onClick={() => store.clearHistory()}>
            Clear
          </Button>
        </div>
      </div>

      <div className="grid-4">
        <Metric label="Battery (estimated)" value={fresh ? tel.batteryV.toFixed(2) : '—'} unit="V" missing={!fresh} foot={raw ? `raw ${tel.batteryRaw}` : snap.settings.telemetry.batteryCalibrated ? 'calibrated scale' : 'uncalibrated scale'} tone={fresh && tel.batteryV < snap.settings.safety.lowBatteryV ? 'warn' : undefined} />
        <Metric label="Forward distance" value={fresh ? fmtDistance(tel.distanceCm, unit).value : '—'} unit={tel.distanceCm !== null ? unit : undefined} missing={!fresh || tel.distanceCm === null} foot="ultrasonic, measured" />
        <Metric label="Yaw rate" value={fresh && tel.imu ? tel.imu.gyroZdps.toFixed(1) : '—'} unit="°/s" missing={!fresh || !tel.imu} foot={tel.imu ? `accel z ${tel.imu.az.toFixed(2)} g` : 'no IMU detected at boot'} />
        <Metric label="Firmware counters" value={`${tel.badFrames} / ${tel.watchdogTrips}`} foot="malformed frames / watchdog trips" />
      </div>

      <div className="grid-2">
        <Panel title="Battery voltage (estimated)">
          <LineChart windowSec={win} unit=" V" series={[{ label: 'Battery V', color: 'var(--accent)', points: samples.map((s) => ({ t: s.at, v: s.batteryV })) }]} refLines={[{ v: snap.settings.safety.lowBatteryV, color: 'var(--warn)', label: 'low' }]} />
        </Panel>
        <Panel title={`Forward distance (${unit})`}>
          <LineChart
            windowSec={win}
            yMin={0}
            series={[{ label: 'Distance (gaps = no echo)', color: 'var(--ok)', points: samples.map((s) => ({ t: s.at, v: conv(s.distanceCm) })) }]}
            refLines={snap.drive.guardEnabled ? [{ v: conv(snap.drive.guardCm) ?? 0, color: 'var(--danger)', label: 'guard' }] : []}
          />
        </Panel>
        <Panel title="Motor command applied by firmware (%)">
          <LineChart
            windowSec={win}
            yMin={-100}
            yMax={100}
            series={[
              { label: 'Left', color: 'var(--accent)', points: samples.map((s) => ({ t: s.at, v: s.applied.left })) },
              { label: 'Right', color: 'var(--warn)', points: samples.map((s) => ({ t: s.at, v: s.applied.right })) }
            ]}
          />
        </Panel>
        <Panel title="Round-trip latency (ms)">
          <LineChart windowSec={win} yMin={0} series={[{ label: 'RTT', color: 'var(--sim)', points: latency.map((l) => ({ t: l.at, v: l.ms })) }]} />
        </Panel>
        {tel.imu && (
          <Panel title="Yaw rate (°/s)">
            <LineChart windowSec={win} series={[{ label: 'Gyro Z', color: 'var(--accent-hi)', points: samples.map((s) => ({ t: s.at, v: s.imu ? s.imu.gyroZdps : null })) }]} />
          </Panel>
        )}
        <Panel title="Line sensors (raw ADC)">
          <LineChart
            windowSec={win}
            yMin={0}
            yMax={1023}
            series={[
              { label: 'Left', color: 'var(--accent)', points: samples.map((s) => ({ t: s.at, v: s.line[0] })) },
              { label: 'Middle', color: 'var(--ok)', points: samples.map((s) => ({ t: s.at, v: s.line[1] })) },
              { label: 'Right', color: 'var(--warn)', points: samples.map((s) => ({ t: s.at, v: s.line[2] })) }
            ]}
          />
        </Panel>
      </div>

      <ProvenanceTable />
    </div>
  );
}

function ProvenanceTable() {
  return (
    <Panel title="Metric definitions" icon={<Info size={14} />} flush>
      <div className="scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Metric</th>
              <th>Kind</th>
              <th>Source</th>
              <th>Units</th>
              <th>Rate</th>
              <th>Valid range</th>
              <th>When missing</th>
              <th>Verified on hardware</th>
            </tr>
          </thead>
          <tbody>
            {METRICS.map((m) => (
              <tr key={m.id} title={m.note}>
                <td>
                  <b>{m.label}</b>
                  {m.note && <div className="muted" style={{ fontSize: 11, maxWidth: 260 }}>{m.note}</div>}
                </td>
                <td>
                  <Badge tone={m.kind === 'estimated' ? 'warn' : m.kind === 'commanded' ? 'accent' : 'neutral'}>{m.kind}</Badge>
                </td>
                <td>{m.source}</td>
                <td className="mono">{m.unit}</td>
                <td>{m.rate}</td>
                <td>{m.range}</td>
                <td>{m.missing}</td>
                <td>{m.verified ? <Badge tone="ok">yes</Badge> : <Badge tone="warn">not yet</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
