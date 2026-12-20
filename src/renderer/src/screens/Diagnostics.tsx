import { useMemo, useState } from 'react';
import { Copy, Cpu, Download, FlaskConical, Link2, ListFilter, Search, Video } from 'lucide-react';
import type { AppSnapshot, LogLevel } from '@shared/types';
import { Badge, Button, Notice, Panel, Segmented, Switch } from '../components/ui';
import { EventList } from '../components/widgets';
import { CAMERA_LABEL, ESTOP_LABEL, PHASE_LABEL, fmtAge, fmtClock } from '../lib/format';
import { useLatestTelemetry, useLogs, useNow } from '../lib/store';
import { pushToast, report } from '../lib/toast';

const LEVELS: LogLevel[] = ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'];

export function Diagnostics({ snap }: { snap: AppSnapshot }) {
  const logs = useLogs();
  const tel = useLatestTelemetry();
  const now = useNow(1000);
  const [minLevel, setMinLevel] = useState<LogLevel>('INFO');
  const [query, setQuery] = useState('');
  const c = snap.connection;
  const fw = c.firmware;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? logs.filter((e) => e.message.toLowerCase().includes(q) || e.category.includes(q)) : logs;
  }, [logs, query]);
  const safetyEvents = logs.filter((e) => e.category === 'safety').slice(-8);

  const diagText = () =>
    [
      `Rover Control Station ${snap.appVersion} — diagnostics ${new Date().toISOString()}`,
      `Connection: ${c.phase}${c.error ? ` (${c.error})` : ''} via ${c.transport ?? '—'} ${c.port ?? ''} ${c.baudRate ?? ''}`,
      `Firmware: ${fw ? `${fw.hardwareProfile} ${fw.firmwareVersion} protocol v${fw.protocolVersion} motorsVerified=${fw.motorsVerified} imu=${fw.imuDetected} wd=${fw.watchdogMs}ms mx=${fw.maxMotorPct}% tp=${fw.telemetryPeriodMs}ms gd=${fw.guardCm}cm` : '—'}`,
      `Latency: ${c.latencyMs ?? '—'} ms · telemetry fresh: ${c.telemetryFresh} · last rx ${fmtAge(c.lastRxAt, now)}`,
      `Host counters: malformed=${c.hostMalformedFrames} invalid=${c.hostInvalidMessages} reconnects=${c.totalReconnects} controllerRestarts=${c.controllerRestarts}`,
      `Firmware counters: ${tel ? `bad=${tel.badFrames} wdTrips=${tel.watchdogTrips} faults=0x${tel.faults.toString(16)}` : '—'}`,
      `Drive: robot=${snap.drive.robotState ?? '—'} armed=${snap.drive.armed} estop=${snap.drive.estop} speed=${snap.drive.speedPct}/${snap.drive.maxSpeedPct}%`,
      `Camera: ${snap.camera.phase} ${snap.camera.url} fps=${snap.camera.measuredFps ?? '—'} err=${snap.camera.error ?? '—'}`,
      '',
      'Recent warnings/errors:',
      ...logs
        .filter((e) => e.level !== 'DEBUG' && e.level !== 'INFO')
        .slice(-20)
        .map((e) => `${new Date(e.at).toISOString()} ${e.level} [${e.category}] ${e.message}`)
    ].join('\n');

  return (
    <div className="page">
      <div className="grid-3">
        <Panel title="Link" icon={<Link2 size={14} />}>
          <div className="kv">
            <div>State</div>
            <div>{PHASE_LABEL[c.phase]}</div>
            <div>Transport</div>
            <div>{c.transport ?? '—'}</div>
            <div>Port / baud</div>
            <div>{c.port ? `${c.port}${c.baudRate ? ` @ ${c.baudRate}` : ''}` : '—'}</div>
            <div>Connected since</div>
            <div>{c.connectedAt ? fmtClock(c.connectedAt) : '—'}</div>
            <div>Last valid message</div>
            <div>{fmtAge(c.lastRxAt, now)}</div>
            <div>Last telemetry</div>
            <div>{fmtAge(c.lastTelemetryAt, now)}</div>
            <div>Round-trip latency</div>
            <div>{c.latencyMs !== null ? `${c.latencyMs} ms` : '—'}</div>
            <div>Malformed frames (host)</div>
            <div>{c.hostMalformedFrames}</div>
            <div>Invalid messages (host)</div>
            <div>{c.hostInvalidMessages}</div>
            <div>Reconnects</div>
            <div>{c.totalReconnects}</div>
            <div>Controller restarts</div>
            <div className={c.controllerRestarts ? 'text-danger' : ''}>{c.controllerRestarts}</div>
            <div>Last error</div>
            <div>{c.error ?? '—'}</div>
          </div>
        </Panel>

        <Panel title="Controller" icon={<Cpu size={14} />}>
          {fw ? (
            <div className="kv">
              <div>Hardware profile</div>
              <div>{fw.hardwareProfile}</div>
              <div>Firmware version</div>
              <div>{fw.firmwareVersion}</div>
              <div>Protocol</div>
              <div>v{fw.protocolVersion}</div>
              <div>Motor pin map</div>
              <div className={fw.motorsVerified ? 'text-ok' : 'text-warn'}>{fw.motorsVerified ? 'verified (flag set)' : 'NOT verified, motion disabled'}</div>
              <div>IMU</div>
              <div>{fw.imuDetected ? 'MPU-6050 detected' : 'not detected'}</div>
              <div>Command watchdog</div>
              <div>{fw.watchdogMs} ms</div>
              <div>Motor cap</div>
              <div>{fw.maxMotorPct}%</div>
              <div>Telemetry period</div>
              <div>{fw.telemetryPeriodMs} ms</div>
              <div>Firmware bad frames</div>
              <div>{tel?.badFrames ?? '—'}</div>
              <div>Watchdog trips</div>
              <div>{tel?.watchdogTrips ?? '—'}</div>
              <div>Last ack</div>
              <div>{c.lastAck ? `${c.lastAck.type} #${c.lastAck.seq} · ${fmtAge(c.lastAck.at, now)}` : '—'}</div>
              <div>Last rejection</div>
              <div>{c.lastError ? `${c.lastError.type}: ${c.lastError.code} · ${fmtAge(c.lastError.at, now)}` : '—'}</div>
            </div>
          ) : (
            <div className="muted">No controller identified. Identification needs a valid handshake.</div>
          )}
        </Panel>

        <div className="stack" style={{ alignContent: 'start' }}>
          <Panel title="Camera" icon={<Video size={14} />}>
            <div className="kv">
              <div>Status</div>
              <div>{CAMERA_LABEL[snap.camera.phase]}</div>
              <div>Endpoint</div>
              <div>{snap.camera.url || '—'}</div>
              <div>Measured fps</div>
              <div>{snap.camera.measuredFps ?? '—'}</div>
              <div>Error</div>
              <div>{snap.camera.error ?? '—'}</div>
            </div>
          </Panel>
          <Panel title="Safety">
            <div className="kv">
              <div>E-stop</div>
              <div>{ESTOP_LABEL[snap.drive.estop]}</div>
              <div>Robot state</div>
              <div>{snap.drive.robotState ?? '—'}</div>
            </div>
            <div style={{ marginTop: 8 }}>
              <EventList events={safetyEvents} limit={8} minLevel="DEBUG" />
            </div>
          </Panel>
        </div>
      </div>

      {snap.sim && <SimPanel snap={snap} />}

      <Panel
        title="Event log"
        icon={<ListFilter size={14} />}
        flush
        actions={
          <>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <Search size={14} className="muted" />
              <input className="input" style={{ width: 200, height: 28 }} placeholder="Filter…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter events" />
            </div>
            <Segmented label="Minimum level" value={minLevel} options={LEVELS.map((l) => ({ value: l, label: l === 'WARNING' ? 'WARN' : l === 'CRITICAL' ? 'CRIT' : l }))} onChange={setMinLevel} />
            <Button
              size="sm"
              icon={<Copy size={14} />}
              onClick={async () => {
                if (report(await window.rover.copyText(diagText()))) pushToast('success', 'Diagnostic summary copied to clipboard.');
              }}
            >
              Copy diagnostics
            </Button>
            <Button size="sm" icon={<Download size={14} />} onClick={async () => report(await window.rover.exportLog('json'), 'Log exported.')}>
              JSON
            </Button>
            <Button size="sm" icon={<Download size={14} />} onClick={async () => report(await window.rover.exportLog('csv'), 'Log exported.')}>
              CSV
            </Button>
          </>
        }
      >
        <div className="scroll" style={{ maxHeight: 420 }}>
          <EventList events={filtered} limit={400} minLevel={minLevel} />
        </div>
        {snap.logFile && (
          <div className="field-help" style={{ padding: '8px 16px', borderTop: '1px solid var(--line-1)' }}>
            Persistent log (INFO and above, rotated at 2 MB × 5): <code className="selectable">{snap.logFile}</code>
          </div>
        )}
      </Panel>
    </div>
  );
}

function SimPanel({ snap }: { snap: AppSnapshot }) {
  const sim = snap.sim!;
  const inj = async (f: Parameters<typeof window.rover.simInject>[0]) => report(await window.rover.simInject(f));
  return (
    <Panel title="Simulator fault injection" icon={<FlaskConical size={14} />} actions={<Badge tone="sim">SIMULATION ONLY</Badge>}>
      <div className="stack">
        <Notice tone="sim">Use these to see how the app and the firmware's safety logic react. Simulator behaviour is not evidence that the real hardware behaves the same.</Notice>
        <div className="row">
          <Switch checked={sim.dropTelemetry} onChange={(v) => inj({ kind: 'dropTelemetry', enabled: v })} label="Drop telemetry" />
          <Switch checked={sim.frozen} onChange={(v) => inj({ kind: 'freezeFirmware', enabled: v })} label="Freeze firmware (hung MCU)" />
          <span className="spacer" />
          <span className="muted">Latency</span>
          <Segmented label="Simulated latency" value={String(sim.latencyMs)} options={[0, 50, 150, 400].map((m) => ({ value: String(m), label: `${m} ms` }))} onChange={(v) => inj({ kind: 'latency', ms: Number(v) })} />
        </div>
        <div className="row">
          <Button size="sm" onClick={() => inj({ kind: 'malformedBurst' })}>
            Inject malformed frames
          </Button>
          <Button size="sm" onClick={() => inj({ kind: 'reboot' })}>
            Reboot controller (brownout)
          </Button>
          <Button size="sm" onClick={() => inj({ kind: 'batteryV', volts: 6.6 })}>
            Low battery 6.6 V
          </Button>
          <Button size="sm" onClick={() => inj({ kind: 'batteryV', volts: 0 })}>
            Restore battery
          </Button>
          <Button size="sm" variant="danger" onClick={() => inj({ kind: 'unplug' })}>
            Unplug cable
          </Button>
        </div>
      </div>
    </Panel>
  );
}
