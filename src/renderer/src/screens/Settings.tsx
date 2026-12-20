import { useEffect, useState, type ReactNode } from 'react';
import { Gamepad2, Monitor, Plus, RefreshCw, RotateCcw, Shield, SlidersHorizontal, Usb, Video, Activity } from 'lucide-react';
import type { AppSnapshot, SerialPortInfo } from '@shared/types';
import { BAUD_RATES, isValidHost, validateCameraUrl, type Settings, type SettingsSection } from '@shared/settings';
import { Badge, Button, ConfirmDialog, Field, Notice, Panel, Segmented, Switch } from '../components/ui';
import { keyLabel } from '../lib/format';
import { store, useLatestTelemetry } from '../lib/store';
import { pushToast, report } from '../lib/toast';

const SECTIONS: Array<{ id: SettingsSection; label: string; icon: ReactNode }> = [
  { id: 'connection', label: 'Connection', icon: <Usb size={15} /> },
  { id: 'camera', label: 'Camera', icon: <Video size={15} /> },
  { id: 'drive', label: 'Driving', icon: <Gamepad2 size={15} /> },
  { id: 'safety', label: 'Safety', icon: <Shield size={15} /> },
  { id: 'telemetry', label: 'Telemetry', icon: <Activity size={15} /> },
  { id: 'display', label: 'Display', icon: <Monitor size={15} /> }
];

/** Local editable copy of one settings section; saved through main, which validates it. */
function useDraft<K extends SettingsSection>(snap: AppSnapshot, key: K) {
  const saved = snap.settings[key];
  const [draft, setDraft] = useState<Settings[K]>(saved);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) setDraft(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const set = (patch: Partial<Settings[K]>) => setDraft((d) => ({ ...d, ...patch }));
  const save = async () => {
    const res = await window.rover.updateSettings({ [key]: draft } as never);
    if (report(res, 'Settings saved.')) setDraft(res.value[key]);
  };
  const revert = () => setDraft(saved);
  return { draft, set, dirty, save, revert };
}

function Foot({ dirty, onSave, onRevert, invalid }: { dirty: boolean; onSave: () => void; onRevert: () => void; invalid?: boolean }) {
  return (
    <div className="form-foot">
      {dirty && <span className="muted" style={{ marginRight: 'auto', fontSize: 12 }}>Unsaved changes</span>}
      <Button onClick={onRevert} disabled={!dirty}>
        Revert
      </Button>
      <Button variant="primary" onClick={onSave} disabled={!dirty || invalid}>
        Save
      </Button>
    </div>
  );
}

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

export function SettingsScreen({ snap }: { snap: AppSnapshot }) {
  const [section, setSection] = useState<SettingsSection>('connection');
  const [confirmReset, setConfirmReset] = useState(false);
  return (
    <div className="page">
      {snap.settingsNotice && <Notice tone="warn">{snap.settingsNotice}</Notice>}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button key={s.id} className="nav-item" aria-current={section === s.id ? 'page' : undefined} onClick={() => setSection(s.id)}>
              {s.icon}
              {s.label}
            </button>
          ))}
          <div style={{ height: 12 }} />
          <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => setConfirmReset(true)}>
            Reset all settings
          </Button>
        </nav>
        <div className="settings-section">
          {section === 'connection' && <ConnectionSection snap={snap} />}
          {section === 'camera' && <CameraSection snap={snap} />}
          {section === 'drive' && <DriveSection snap={snap} />}
          {section === 'safety' && <SafetySection snap={snap} />}
          {section === 'telemetry' && <TelemetrySection snap={snap} />}
          {section === 'display' && <DisplaySection snap={snap} />}
        </div>
      </div>
      {confirmReset && (
        <ConfirmDialog title="Reset all settings?" confirmLabel="Reset everything" danger onClose={() => setConfirmReset(false)} onConfirm={async () => report(await window.rover.resetSettings(), 'All settings restored to defaults.')}>
          Every section (port, camera endpoint, key bindings, speed limits, calibration) returns to its default value. This cannot be undone.
        </ConfirmDialog>
      )}
    </div>
  );
}

// ----------------------------------------------------------------- connection
function ConnectionSection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'connection');
  const [ports, setPorts] = useState<SerialPortInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const refresh = async () => {
    setLoading(true);
    const r = await window.rover.listSerialPorts();
    setLoading(false);
    if (report(r)) setPorts(r.value);
  };
  useEffect(() => {
    void refresh();
  }, []);
  const linkActive = snap.connection.phase !== 'disconnected' && snap.connection.phase !== 'error';
  const knownPath = ports?.some((p) => p.path === draft.serialPath);

  return (
    <Panel title="Connection" icon={<Usb size={14} />} flush>
      <div className="panel-body">
        <div className="form-grid">
          {linkActive && (
            <div className="span-2">
              <Notice tone="info">Changes apply the next time you connect.</Notice>
            </div>
          )}
          <Field
            label="Method"
            className="span-2"
            help={
              draft.method === 'simulator'
                ? 'Virtual controller with the same protocol. Everything it reports is synthetic and labelled SIMULATION.'
                : draft.method === 'elegoo'
                  ? 'Through the robot\'s own Wi-Fi (ELEGOO-xxxx), like the Elegoo phone app. Join that network on this PC first and put the shield switch on "cam". Slower link (10 drive updates/s); same safety rules: losing Wi-Fi stops the robot within about 1 s.'
                  : draft.method === 'wifi'
                  ? 'Over Wi-Fi through the custom ESP32 bridge (firmware/esp32_bridge, needs a USB-serial adapter to install). Shield switch on "cam".'
                  : 'USB cable to the Arduino UNO. Requires the Rover firmware (firmware/uno_controller). Shield switch on "upload".'
            }
          >
            <Segmented
              label="Connection method"
              value={draft.method}
              options={[
                { value: 'serial', label: 'USB serial' },
                { value: 'elegoo', label: 'Robot Wi-Fi' },
                { value: 'wifi', label: 'Wi-Fi bridge' },
                { value: 'simulator', label: 'Simulator' }
              ]}
              onChange={(v) => set({ method: v })}
            />
          </Field>
          {draft.method === 'elegoo' && (
            <>
              <Field label="Robot address" htmlFor="ehost" error={draft.elegooHost && !isValidHost(draft.elegooHost) ? 'Enter an IP address such as 192.168.4.1' : null} help="Measured on your robot: 192.168.4.1 (its own hotspot).">
                <input id="ehost" className="input mono" value={draft.elegooHost} spellCheck={false} onChange={(e) => set({ elegooHost: e.target.value.trim() })} />
              </Field>
              <Field label="Relay port" htmlFor="eport" help="Measured on your robot: 100.">
                <input id="eport" className="input mono" type="number" min={1} max={65535} value={draft.elegooPort} onChange={(e) => set({ elegooPort: num(e.target.value) })} />
              </Field>
            </>
          )}
          {draft.method === 'wifi' && (
            <>
              <Field label="Robot address" htmlFor="host" error={draft.wifiHost && !isValidHost(draft.wifiHost) ? 'Enter a hostname (rover.local) or an IP address (192.168.1.50), without http://' : null} help="The bridge announces itself as rover.local. If that isn't found, use the IP address shown in your router's device list.">
                <input id="host" className="input mono" value={draft.wifiHost} spellCheck={false} onChange={(e) => set({ wifiHost: e.target.value.trim() })} />
              </Field>
              <Field label="TCP port" htmlFor="tport" help="Must match BRIDGE_PORT in the bridge firmware (default 2323).">
                <input id="tport" className="input mono" type="number" min={1} max={65535} value={draft.wifiPort} onChange={(e) => set({ wifiPort: num(e.target.value) })} />
              </Field>
            </>
          )}
          {draft.method === 'serial' && (
            <>
              <Field label="Serial port" htmlFor="port" help={ports && ports.length === 0 ? 'No serial ports found. Plug in the UNO and refresh.' : 'USB-ID labels are a hint only; the handshake verifies the firmware.'}>
                <div className="input-group">
                  <select id="port" className="select" value={draft.serialPath ?? ''} onChange={(e) => set({ serialPath: e.target.value || null })}>
                    <option value="">Select a port…</option>
                    {draft.serialPath && !knownPath && <option value={draft.serialPath}>{draft.serialPath} (not currently present)</option>}
                    {ports?.map((p) => (
                      <option key={p.path} value={p.path}>
                        {p.path}
                        {p.manufacturer ? ` · ${p.manufacturer}` : ''}
                        {p.likelyArduino ? ' · likely Arduino' : ''}
                      </option>
                    ))}
                  </select>
                  <Button icon={<RefreshCw size={14} className={loading ? 'spin' : ''} />} onClick={refresh} aria-label="Refresh port list" />
                </div>
              </Field>
              <Field label="Baud rate" htmlFor="baud" help="Must match SERIAL_BAUD in firmware/uno_controller/config.h (default 115200).">
                <select id="baud" className="select" value={draft.baudRate} onChange={(e) => set({ baudRate: Number(e.target.value) })}>
                  {BAUD_RATES.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field label="Handshake timeout (ms)" htmlFor="hs" help="The UNO resets when the port opens; boot takes about 1.5–2 s.">
            <input id="hs" className="input mono" type="number" min={1000} max={15000} step={500} value={draft.handshakeTimeoutMs} onChange={(e) => set({ handshakeTimeoutMs: num(e.target.value) })} />
          </Field>
          <Field label="Reconnect attempts" htmlFor="ra" help="Bounded back-off: 1, 2, 4, 8 s… then stop and report.">
            <input id="ra" className="input mono" type="number" min={0} max={20} value={draft.maxReconnectAttempts} onChange={(e) => set({ maxReconnectAttempts: num(e.target.value) })} />
          </Field>
          <div className="span-2">
            <Switch checked={draft.autoReconnect} onChange={(v) => set({ autoReconnect: v })} label="Reconnect automatically after an unexpected disconnect (the robot is always left DISARMED)" />
          </div>
        </div>
      </div>
      <Foot dirty={dirty} onSave={save} onRevert={revert} />
    </Panel>
  );
}

// --------------------------------------------------------------------- camera
function CameraSection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'camera');
  const urlCheck = draft.url.trim() ? validateCameraUrl(draft.url) : null;
  const invalid = draft.source === 'network' && urlCheck !== null && !urlCheck.ok;
  return (
    <Panel title="Camera" icon={<Video size={14} />} flush>
      <div className="panel-body">
        <div className="form-grid">
          <Field label="Source" className="span-2">
            <Segmented
              label="Camera source"
              value={draft.source}
              options={[
                { value: 'network', label: 'Network camera (ESP32-CAM)' },
                { value: 'simulated', label: 'Simulated feed' }
              ]}
              onChange={(v) => set({ source: v })}
            />
          </Field>
          {draft.source === 'network' && (
            <>
              <Field label="Endpoint URL" htmlFor="url" className="span-2" error={invalid && urlCheck && !urlCheck.ok ? urlCheck.error : null} help="http(s) only; credentials in the URL are rejected.">
                <div className="input-group">
                  <input id="url" className="input mono" placeholder="http://192.168.4.1:81/stream" value={draft.url} aria-invalid={invalid} onChange={(e) => set({ url: e.target.value })} spellCheck={false} />
                  <Button onClick={() => set({ url: 'http://192.168.4.1:81/stream', mode: 'mjpeg' })} title="Fill the endpoint reported for the stock Elegoo firmware">
                    Elegoo default
                  </Button>
                </div>
              </Field>
              <div className="span-2">
                <Notice tone="warn">
                  The Elegoo default (<code>192.168.4.1:81/stream</code>, MJPEG, camera's own Wi-Fi access point) comes from vendor documentation and is <b>unverified</b> for your module. The app only reports "Live" after it has received
                  real JPEG frames.
                </Notice>
              </div>
              <Field label="Stream format" help="MJPEG = one continuous multipart stream. Snapshot = repeated single JPEG requests (e.g. /capture).">
                <Segmented
                  label="Stream format"
                  value={draft.mode}
                  options={[
                    { value: 'mjpeg', label: 'MJPEG' },
                    { value: 'snapshot', label: 'Snapshot' }
                  ]}
                  onChange={(v) => set({ mode: v })}
                />
              </Field>
              <Field label="Snapshot interval (ms)" htmlFor="si">
                <input id="si" className="input mono" type="number" min={100} max={5000} step={50} disabled={draft.mode !== 'snapshot'} value={draft.snapshotIntervalMs} onChange={(e) => set({ snapshotIntervalMs: num(e.target.value) })} />
              </Field>
            </>
          )}
          <div className="span-2 row" style={{ gap: 24 }}>
            <Switch checked={draft.autoReconnect} onChange={(v) => set({ autoReconnect: v })} label="Auto-reconnect (5 attempts)" />
            <Switch checked={draft.mirror} onChange={(v) => set({ mirror: v })} label="Mirror" />
            <Switch checked={draft.rotate180} onChange={(v) => set({ rotate180: v })} label="Rotate 180°" />
          </div>
        </div>
      </div>
      <Foot dirty={dirty} onSave={save} onRevert={revert} invalid={invalid} />
    </Panel>
  );
}

// ---------------------------------------------------------------------- drive
const BINDING_LABELS: Array<[keyof Settings['drive']['keyBindings'], string]> = [
  ['forward', 'Forward'],
  ['backward', 'Reverse'],
  ['left', 'Turn left'],
  ['right', 'Turn right'],
  ['stop', 'Stop'],
  ['emergencyStop', 'Emergency stop'],
  ['speedUp', 'Speed +5%'],
  ['speedDown', 'Speed −5%']
];

function DriveSection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'drive');
  const [capturing, setCapturing] = useState<keyof Settings['drive']['keyBindings'] | null>(null);
  const [presetText, setPresetText] = useState(draft.speedPresets.join(', '));
  useEffect(() => setPresetText(draft.speedPresets.join(', ')), [draft.speedPresets]);

  useEffect(() => {
    if (!capturing) return;
    store.capturingKeys = true;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setCapturing(null);
        return;
      }
      const all = Object.entries(draft.keyBindings);
      const clash = all.find(([action, codes]) => action !== capturing && codes.includes(e.code));
      if (clash) {
        pushToast('error', `${keyLabel(e.code)} is already bound to "${clash[0]}". Remove it there first.`);
      } else if (!draft.keyBindings[capturing].includes(e.code)) {
        set({ keyBindings: { ...draft.keyBindings, [capturing]: [...draft.keyBindings[capturing], e.code].slice(-4) } });
      }
      setCapturing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      store.capturingKeys = false;
    };
  }, [capturing, draft.keyBindings, set]);

  const removeKey = (action: keyof Settings['drive']['keyBindings'], code: string) => {
    if (action === 'emergencyStop' && draft.keyBindings.emergencyStop.length <= 1) {
      pushToast('error', 'At least one emergency-stop key must remain bound.');
      return;
    }
    set({ keyBindings: { ...draft.keyBindings, [action]: draft.keyBindings[action].filter((c) => c !== code) } });
  };

  const gp = draft.gamepad;
  const setGp = (p: Partial<typeof gp>) => set({ gamepad: { ...gp, ...p } });

  return (
    <>
      <Panel title="Speed & handling" icon={<SlidersHorizontal size={14} />} flush>
        <div className="panel-body">
          <div className="form-grid">
            <Field label="Maximum speed ceiling (%)" htmlFor="mx" help="Hard cap for every input source. Also sent to the firmware as its runtime cap.">
              <input id="mx" className="input mono" type="number" min={5} max={100} value={draft.maxSpeedPct} onChange={(e) => set({ maxSpeedPct: num(e.target.value) })} />
            </Field>
            <Field label="Starting speed (%)" htmlFor="ds" help="Speed selected each time the app starts. Keep it low during commissioning.">
              <input id="ds" className="input mono" type="number" min={5} max={100} value={draft.defaultSpeedPct} onChange={(e) => set({ defaultSpeedPct: num(e.target.value) })} />
            </Field>
            <Field label="Speed presets (%)" htmlFor="sp" help="Comma-separated, up to 5; clamped to the ceiling.">
              <input
                id="sp"
                className="input mono"
                value={presetText}
                onChange={(e) => setPresetText(e.target.value)}
                onBlur={() => {
                  const vals = presetText
                    .split(',')
                    .map((x) => Number(x.trim()))
                    .filter((x) => Number.isInteger(x) && x >= 5 && x <= 100)
                    .slice(0, 5);
                  if (vals.length) set({ speedPresets: vals });
                  else setPresetText(draft.speedPresets.join(', '));
                }}
              />
            </Field>
            <Field label="Turn rate (%)" htmlFor="tr" help="Scales the turning component of differential (skid-steer) mixing.">
              <input id="tr" className="input mono" type="number" min={10} max={100} value={draft.turnRatePct} onChange={(e) => set({ turnRatePct: num(e.target.value) })} />
            </Field>
            <Field label="Acceleration ramp (%/s)" htmlFor="rp" help="Limits how fast speed rises (reduces current spikes and brownouts). Stopping is never ramped. 0 = off.">
              <input id="rp" className="input mono" type="number" min={0} max={1000} step={25} value={draft.rampPctPerSec} onChange={(e) => set({ rampPctPerSec: num(e.target.value) })} />
            </Field>
            <div className="field">
              <span className="field-label">Focus loss</span>
              <Switch checked={draft.stopOnFocusLoss} onChange={(v) => set({ stopOnFocusLoss: v })} label="Stop when the window loses focus" />
              {!draft.stopOnFocusLoss && <div className="field-error">Not recommended. Minimising, hiding, locking the screen or a UI crash still stop the robot.</div>}
            </div>
            <div className="field">
              <span className="field-label">Straight assist (gyro)</span>
              <Switch checked={draft.straightAssist} onChange={(v) => set({ straightAssist: v })} label="Hold heading when driving straight" />
              <div className="field-help">Firmware trims the sides by up to ±15 % to keep the heading captured when both sides are commanded equally. It gives up past 30° error. Needs controller firmware with assist support.</div>
            </div>
          </div>
        </div>
        <Foot dirty={dirty} onSave={save} onRevert={revert} />
      </Panel>

      <Panel title="Keyboard" icon={<SlidersHorizontal size={14} />} actions={<Switch checked={draft.keyboardEnabled} onChange={(v) => set({ keyboardEnabled: v })} label="Keyboard driving" />} flush>
        <div className="panel-body">
          {BINDING_LABELS.map(([action, label]) => (
            <div className="binding-row" key={action}>
              <span>
                {label}
                {action === 'emergencyStop' && (
                  <Badge tone="danger">
                    <span>global</span>
                  </Badge>
                )}
              </span>
              <div className="binding-keys">
                {draft.keyBindings[action].map((code) => (
                  <button key={code} className="kbd removable" onClick={() => removeKey(action, code)} title="Click to remove" aria-label={`Remove ${keyLabel(code)} from ${label}`}>
                    {keyLabel(code)}
                  </button>
                ))}
                {capturing === action && <span className="kbd capturing">press a key…</span>}
              </div>
              <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setCapturing(action)} disabled={capturing !== null || draft.keyBindings[action].length >= 4}>
                Add
              </Button>
            </div>
          ))}
          <div className="field-help" style={{ marginTop: 10 }}>
            Driving keys only act on the Drive screen. The emergency-stop key works on every screen except while typing in a text field. Bindings use physical key positions, independent of keyboard layout.
          </div>
        </div>
        <Foot dirty={dirty} onSave={save} onRevert={revert} />
      </Panel>

      <Panel title="Gamepad" icon={<Gamepad2 size={14} />} actions={<Switch checked={gp.enabled} onChange={(v) => setGp({ enabled: v })} label="Enabled" />} flush>
        <div className="panel-body">
          <div className="form-grid">
            <Field label={`Dead zone (${Math.round(gp.deadZone * 100)}%)`} htmlFor="dz">
              <input id="dz" className="range" type="range" min={0} max={0.5} step={0.01} value={gp.deadZone} style={{ ['--fill' as string]: `${(gp.deadZone / 0.5) * 100}%` }} onChange={(e) => setGp({ deadZone: Number(e.target.value) })} />
            </Field>
            <Field label={`Expo (${Math.round(gp.expo * 100)}%)`} htmlFor="ex" help="Softer response around centre.">
              <input id="ex" className="range" type="range" min={0} max={1} step={0.05} value={gp.expo} style={{ ['--fill' as string]: `${gp.expo * 100}%` }} onChange={(e) => setGp({ expo: Number(e.target.value) })} />
            </Field>
            <Field label="Throttle axis index" htmlFor="ta" help="Standard mapping: 1 = left stick Y.">
              <input id="ta" className="input mono" type="number" min={0} max={7} value={gp.throttleAxis} onChange={(e) => setGp({ throttleAxis: num(e.target.value) })} />
            </Field>
            <Field label="Turn axis index" htmlFor="ya" help="Standard mapping: 0 = left stick X, 2 = right stick X.">
              <input id="ya" className="input mono" type="number" min={0} max={7} value={gp.turnAxis} onChange={(e) => setGp({ turnAxis: num(e.target.value) })} />
            </Field>
            <Field label="Emergency-stop button index" htmlFor="eb" help="Standard mapping: 1 = B / Circle.">
              <input id="eb" className="input mono" type="number" min={0} max={31} value={gp.emergencyStopButton} onChange={(e) => setGp({ emergencyStopButton: num(e.target.value) })} />
            </Field>
            <div className="field">
              <span className="field-label">Direction</span>
              <Switch checked={gp.invertThrottle} onChange={(v) => setGp({ invertThrottle: v })} label="Invert throttle (stick up = forward)" />
            </div>
            <Field label="Throttle control" help="Triggers: right trigger = forward, left trigger = reverse, pressure-sensitive; steer with the turn axis.">
              <Segmented
                label="Throttle control"
                value={gp.throttleMode}
                options={[
                  { value: 'stick', label: 'Stick' },
                  { value: 'triggers', label: 'Triggers (RT / LT)' }
                ]}
                onChange={(v) => setGp({ throttleMode: v })}
              />
            </Field>
            <div className="field">
              <span className="field-label">Vibration</span>
              <Switch checked={gp.rumble} onChange={(v) => setGp({ rumble: v })} label="Rumble on arm, collision-guard block, e-stop and weak link" />
            </div>
          </div>
        </div>
        <Foot dirty={dirty} onSave={save} onRevert={revert} />
      </Panel>
    </>
  );
}

// --------------------------------------------------------------------- safety
function SafetySection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'safety');
  return (
    <Panel title="Safety" icon={<Shield size={14} />} flush>
      <div className="panel-body">
        <div className="form-grid">
          <div className="span-2">
            <Notice tone="info">
              <b>Enforced by the firmware, and not switchable from here:</b> boots disarmed with the motor driver in standby; command watchdog (100–1000 ms, cannot be disabled); 1 s link timeout that disarms; latched e-stop cleared only by an
              explicit reset or a power cycle; malformed frames ignored.
            </Notice>
          </div>
          <Field label="Command watchdog (ms)" htmlFor="wd" help="Firmware stops the motors if no drive command arrives within this time. The app sends commands every 50 ms.">
            <input id="wd" className="input mono" type="number" min={100} max={1000} step={50} value={draft.commandTimeoutMs} onChange={(e) => set({ commandTimeoutMs: num(e.target.value) })} />
          </Field>
          <Field label="UI input timeout (ms)" htmlFor="it" help="The app commands zero if the UI stops refreshing a held input (frozen or crashed UI).">
            <input id="it" className="input mono" type="number" min={100} max={1000} step={50} value={draft.intentTimeoutMs} onChange={(e) => set({ intentTimeoutMs: num(e.target.value) })} />
          </Field>
          <Field label="Collision guard distance (cm)" htmlFor="gd" help="Used when the guard is enabled (Drive or Autonomous Modes).">
            <input id="gd" className="input mono" type="number" min={5} max={100} value={draft.collisionGuardCm} onChange={(e) => set({ collisionGuardCm: num(e.target.value) })} />
          </Field>
          <Field label="Low-battery warning (V)" htmlFor="lb" help="Compared against the estimated voltage. For a 2-cell Li-ion pack, 7.0 V (3.5 V per cell) is a common warning level.">
            <input id="lb" className="input mono" type="number" min={3} max={15} step={0.1} value={draft.lowBatteryV} onChange={(e) => set({ lowBatteryV: num(e.target.value) })} />
          </Field>
          <div className="span-2">
            <Notice tone="warn">This app is not a substitute for a physical emergency stop. Keep the robot's battery switch within reach during every test.</Notice>
          </div>
        </div>
      </div>
      <Foot dirty={dirty} onSave={save} onRevert={revert} />
    </Panel>
  );
}

// ------------------------------------------------------------------ telemetry
function TelemetrySection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'telemetry');
  const tel = useLatestTelemetry();
  const [measured, setMeasured] = useState('');
  const raw = tel && snap.connection.telemetryFresh && tel.origin === 'hardware' ? tel.batteryRaw : null;
  const calibrate = () => {
    const v = Number(measured);
    if (!raw || !Number.isFinite(v) || v <= 0) return;
    set({ batteryScaleVPerCount: Math.round((v / raw) * 1e5) / 1e5, batteryCalibrated: true });
  };
  return (
    <Panel title="Telemetry" icon={<Activity size={14} />} flush>
      <div className="panel-body">
        <div className="form-grid">
          <Field label="Battery scale (V per ADC count)" htmlFor="bs" help="Default 0.0405 is derived from Elegoo reference code (0.0375 × 1.08) and is not verified for your board.">
            <input id="bs" className="input mono" type="number" min={0.001} max={0.2} step={0.0001} value={draft.batteryScaleVPerCount} onChange={(e) => set({ batteryScaleVPerCount: num(e.target.value), batteryCalibrated: false })} />
          </Field>
          <Field label="Calibrate against a multimeter" htmlFor="mm" help={raw ? `Current raw reading: ${raw}. Enter the voltage measured at the battery terminals right now.` : 'Needs fresh telemetry from real hardware (not the simulator).'}>
            <div className="input-group">
              <input id="mm" className="input mono" type="number" step={0.01} placeholder="e.g. 7.86" value={measured} disabled={!raw} onChange={(e) => setMeasured(e.target.value)} />
              <Button onClick={calibrate} disabled={!raw || !(Number(measured) > 0)}>
                Compute
              </Button>
            </div>
          </Field>
          <div className="span-2">
            {draft.batteryCalibrated ? <Badge tone="ok">Scale marked as calibrated</Badge> : <Badge tone="warn">Scale not calibrated: voltages are estimates</Badge>}
          </div>
          <Field label="Telemetry period (ms)" htmlFor="tp" help="Sent to the firmware. 100 ms = 10 Hz.">
            <input id="tp" className="input mono" type="number" min={50} max={1000} step={10} value={draft.telemetryPeriodMs} onChange={(e) => set({ telemetryPeriodMs: num(e.target.value) })} />
          </Field>
          <Field label="Default chart window (s)" htmlFor="hw" help="History is held in memory only and capped at 10 minutes.">
            <input id="hw" className="input mono" type="number" min={10} max={600} value={draft.historySeconds} onChange={(e) => set({ historySeconds: num(e.target.value) })} />
          </Field>
        </div>
      </div>
      <Foot dirty={dirty} onSave={save} onRevert={revert} />
    </Panel>
  );
}

// -------------------------------------------------------------------- display
function DisplaySection({ snap }: { snap: AppSnapshot }) {
  const { draft, set, dirty, save, revert } = useDraft(snap, 'display');
  return (
    <Panel title="Display" icon={<Monitor size={14} />} flush>
      <div className="panel-body">
        <div className="form-grid">
          <Field label="Theme">
            <Segmented
              label="Theme"
              value={draft.theme}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' }
              ]}
              onChange={(v) => set({ theme: v })}
            />
          </Field>
          <Field label="Distance units">
            <Segmented
              label="Distance units"
              value={draft.distanceUnit}
              options={[
                { value: 'cm', label: 'Centimetres' },
                { value: 'in', label: 'Inches' }
              ]}
              onChange={(v) => set({ distanceUnit: v })}
            />
          </Field>
          <div className="span-2">
            <Switch checked={draft.showRawValues} onChange={(v) => set({ showRawValues: v })} label="Show raw sensor values next to converted ones" />
          </div>
        </div>
      </div>
      <Foot dirty={dirty} onSave={save} onRevert={revert} />
    </Panel>
  );
}
