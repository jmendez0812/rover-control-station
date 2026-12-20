/**
 * AppController — composition root for the main process. Owns settings, the
 * event log, the robot session, the drive controller and the camera, and
 * exposes a single snapshot to the UI. Contains no Electron imports so it can
 * be exercised in integration tests; platform services are injected.
 */
import path from 'node:path';
import { Emitter } from '@shared/emitter';
import type { TelemetryMessage } from '@shared/protocol';
import { defaultSettings, validateCameraUrl, type Settings, type SettingsPatch } from '@shared/settings';
import type { AppSnapshot, CameraStatus, DriveIntentMessage, LogEvent, RadarStatus, Result, RouteSummary, SerialPortInfo, SimFault, TelemetrySample } from '@shared/types';
import { EventLog } from './logging/eventLog';
import { RobotSession } from './robot/session';
import { DriveController, type DriveConfig } from './robot/driveController';
import { RouteManager } from './robot/routes';
import { SerialTransport, listSerialPorts } from './transports/serialTransport';
import { SimTransport } from './transports/simTransport';
import { TcpTransport } from './transports/tcpTransport';
import type { Transport } from './transports/transport';
import { CameraClient } from './camera/cameraClient';
import { SimCamera, type JpegEncoder } from './camera/simCamera';
import { applyPatch, loadSettings, saveSettings } from './settings/settingsStore';

export interface PlatformServices {
  userDataDir: string;
  appVersion: string;
  encodeJpeg: JpegEncoder;
  saveFile(defaultName: string, content: string, filters: Array<{ name: string; extensions: string[] }>): Promise<Result<string>>;
  copyText(text: string): void;
  listPorts?: () => Promise<SerialPortInfo[]>;
  /** Override transports in tests. */
  createTransport?: (settings: Settings) => Transport;
  /** Disable disk logging in tests. */
  memoryOnlyLog?: boolean;
}

type CameraSource = CameraClient | SimCamera;

type AppEvents = {
  snapshot: (s: AppSnapshot) => void;
  telemetry: (t: TelemetrySample) => void;
  log: (e: LogEvent) => void;
  cameraFrame: (jpeg: Buffer) => void;
};

const IDLE_CAMERA: CameraStatus = {
  phase: 'idle',
  url: '',
  mode: 'mjpeg',
  error: null,
  measuredFps: null,
  kbps: null,
  frameCount: 0,
  lastFrameAt: null,
  reconnectAttempt: 0,
  contentType: null
};

export class AppController extends Emitter<AppEvents> {
  readonly log: EventLog;
  readonly session: RobotSession;
  readonly drive: DriveController;
  readonly routes: RouteManager;
  private settings: Settings;
  private settingsNotice: string | null;
  private readonly settingsFile: string;
  private camera: CameraSource | null = null;
  private cameraStatus: CameraStatus = { ...IDLE_CAMERA };
  private cameraViewing = false;
  private simTransport: SimTransport | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapshotAt = 0;
  private disposed = false;
  private lastSample: TelemetrySample | null = null;
  private radar: RadarStatus = { scanning: false, points: [], lastScanAt: null, error: null };
  private radarTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly platform: PlatformServices) {
    super();
    this.settingsFile = path.join(platform.userDataDir, 'settings.json');
    this.log = new EventLog(platform.memoryOnlyLog ? {} : { dir: path.join(platform.userDataDir, 'logs') });
    this.log.on('event', (e) => this.emit('log', e));

    const loaded = loadSettings(this.settingsFile);
    this.settings = loaded.settings;
    this.settingsNotice = loaded.notice;
    if (loaded.notice) this.log.warn('config', loaded.notice);

    this.session = new RobotSession(this.sessionOptions(), this.log);
    this.drive = new DriveController(this.session, this.log, this.driveConfig());
    this.routes = new RouteManager(this.drive, this.log, platform.memoryOnlyLog ? null : path.join(platform.userDataDir, 'routes'));
    this.routes.on('status', () => this.scheduleSnapshot());

    this.session.on('status', () => this.scheduleSnapshot());
    this.session.on('telemetry', (t, at) => {
      const sample = this.toSample(t, at);
      this.lastSample = sample;
      this.emit('telemetry', sample);
    });
    this.session.on('linkDown', (reason) => {
      // Record the robot's last known power state: drops that coincide with motor
      // load and a sagging battery point to a power problem rather than the radio.
      const s = this.lastSample;
      if (s && reason !== 'User disconnected' && reason !== 'Application shutting down') {
        this.log.warn('connection', 'State at link loss', {
          batteryV: s.batteryV,
          motorL: s.applied.left,
          motorR: s.applied.right,
          robotState: s.state,
          secondsSinceTelemetry: Math.round((Date.now() - s.at) / 100) / 10
        });
      }
      this.scheduleSnapshot();
    });
    this.session.on('message', (m) => {
      if (m.t === 'sc') this.onScanPoint(m.a, m.d);
      else if (m.t === 'evt' && m.e === 'astrip') this.log.warn('drive', 'Straight assist disengaged: heading error exceeded 30°. It re-engages on the next straight segment.');
    });
    this.session.on('linkDown', () => this.endScan('link lost'));
    this.drive.on('status', () => this.scheduleSnapshot());
    this.log.info('system', `Rover Control Station ${platform.appVersion} started.`);
  }

  // ---------------------------------------------------------------- config

  /**
   * The stock Elegoo relay runs the UNO link at 9600 baud (~960 bytes/s each way),
   * so that link gets slower cadences and more generous timeouts. Safety rules are
   * unchanged; only the numbers are scaled to what the link can carry.
   */
  private get slowLink(): boolean {
    return this.settings.connection.method === 'elegoo';
  }
  private effectiveWatchdogMs(s = this.settings): number {
    return s.connection.method === 'elegoo' ? Math.max(s.safety.commandTimeoutMs, 500) : s.safety.commandTimeoutMs;
  }
  private effectiveTelemetryMs(s = this.settings): number {
    return s.connection.method === 'elegoo' ? Math.max(s.telemetry.telemetryPeriodMs, 400) : s.telemetry.telemetryPeriodMs;
  }

  private sessionOptions() {
    const s = this.settings;
    return {
      // The UNO alternates its UART speed every 1.2 s until it hears a valid frame.
      handshakeTimeoutMs: this.slowLink ? Math.max(s.connection.handshakeTimeoutMs, 8000) : s.connection.handshakeTimeoutMs,
      autoReconnect: s.connection.autoReconnect,
      maxReconnectAttempts: s.connection.maxReconnectAttempts,
      framing: this.slowLink ? ('braced' as const) : ('line' as const),
      heartbeatMs: this.slowLink ? 500 : 250,
      initialConfig: () => [
        { k: 'wd' as const, v: this.effectiveWatchdogMs() },
        { k: 'tp' as const, v: this.effectiveTelemetryMs() },
        { k: 'mx' as const, v: this.settings.drive.maxSpeedPct },
        { k: 'gd' as const, v: this.settings.safety.collisionGuardEnabled ? this.settings.safety.collisionGuardCm : 0 },
        // Firmware boots with assist off; only send when on so older firmware isn't sent an unknown key.
        ...(this.settings.drive.straightAssist ? [{ k: 'as' as const, v: 1 }] : [])
      ]
    };
  }

  private driveConfig(): DriveConfig {
    const { drive, safety } = this.settings;
    return {
      maxSpeedPct: drive.maxSpeedPct,
      defaultSpeedPct: drive.defaultSpeedPct,
      turnRatePct: drive.turnRatePct,
      rampPctPerSec: drive.rampPctPerSec,
      stopOnFocusLoss: drive.stopOnFocusLoss,
      intentTimeoutMs: safety.intentTimeoutMs,
      guardEnabled: safety.collisionGuardEnabled,
      guardCm: safety.collisionGuardCm,
      driveIntervalMs: this.slowLink ? 100 : 50
    };
  }

  getSettings(): Settings {
    return this.settings;
  }

  updateSettings(patch: SettingsPatch): Result<Settings> {
    const res = applyPatch(this.settings, patch);
    if (!res.ok) return res;
    // Choosing the robot's own Wi-Fi: its camera lives on the same board (measured
    // http://192.168.4.1:81/stream). Fill it in unless the user already set one.
    const c = res.value.connection;
    if (c.method === 'elegoo' && this.settings.connection.method !== 'elegoo' && !res.value.camera.url && res.value.camera.source === 'network') {
      res.value.camera = { ...res.value.camera, url: `http://${c.elegooHost}:81/stream`, mode: 'mjpeg' };
    }
    return this.commit(res.value, `Settings updated (${Object.keys(patch).join(', ')}).`);
  }

  resetSettings(): Result<Settings> {
    return this.commit(defaultSettings(), 'All settings reset to defaults.');
  }

  private commit(next: Settings, message: string): Result<Settings> {
    const prev = this.settings;
    this.settings = next;
    let saveError: string | null = null;
    try {
      saveSettings(this.settingsFile, next);
    } catch (err) {
      saveError = (err as Error).message;
      this.log.error('config', `Settings could not be saved: ${saveError}`);
    }
    this.settingsNotice = null;
    this.session.setOptions(this.sessionOptions());
    this.drive.updateConfig(this.driveConfig());
    if (this.session.isLinkUp) {
      if (this.effectiveWatchdogMs(prev) !== this.effectiveWatchdogMs(next)) void this.pushCfg('wd', this.effectiveWatchdogMs(next));
      if (this.effectiveTelemetryMs(prev) !== this.effectiveTelemetryMs(next)) void this.pushCfg('tp', this.effectiveTelemetryMs(next));
      if (prev.drive.straightAssist !== next.drive.straightAssist) void this.pushCfg('as', next.drive.straightAssist ? 1 : 0);
    }
    this.log.info('config', message);
    this.scheduleSnapshot();
    if (saveError) return { ok: false, error: `Settings applied for this session but not saved: ${saveError}` };
    return { ok: true, value: next };
  }

  private async pushCfg(k: 'wd' | 'tp' | 'as', v: number): Promise<void> {
    const r = await this.session.request({ t: 'cfg', k, v });
    if (!r.ok) this.log.error('config', `Controller rejected ${k}=${v} (${r.code}).`);
    else this.log.info('config', `Controller ${k} set to ${v}.`);
  }

  // ------------------------------------------------------------ connection

  async listPorts(): Promise<Result<SerialPortInfo[]>> {
    try {
      const ports = await (this.platform.listPorts ?? listSerialPorts)();
      return { ok: true, value: ports };
    } catch (err) {
      return { ok: false, error: `Could not enumerate serial ports: ${(err as Error).message}` };
    }
  }

  private makeTransport(): Transport {
    if (this.platform.createTransport) {
      const t = this.platform.createTransport(this.settings);
      this.simTransport = t instanceof SimTransport ? t : null;
      return t;
    }
    const c = this.settings.connection;
    if (c.method === 'simulator') {
      const t = new SimTransport();
      this.simTransport = t;
      return t;
    }
    this.simTransport = null;
    if (c.method === 'elegoo') {
      if (!c.elegooHost) throw new Error('No robot address set. Enter it in Settings → Connection.');
      return new TcpTransport(c.elegooHost, c.elegooPort, 4000, true);
    }
    if (c.method === 'wifi') {
      if (!c.wifiHost) throw new Error('No robot address set. Enter it in Settings → Connection.');
      return new TcpTransport(c.wifiHost, c.wifiPort);
    }
    if (!c.serialPath) throw new Error('No serial port selected. Choose one in Settings → Connection.');
    return new SerialTransport(c.serialPath, c.baudRate);
  }

  async connect(): Promise<Result> {
    const c = this.settings.connection;
    if (c.method === 'serial' && !c.serialPath && !this.platform.createTransport) {
      return { ok: false, error: 'No serial port selected. Choose one in Settings → Connection.' };
    }
    if (c.method === 'wifi' && !c.wifiHost && !this.platform.createTransport) {
      return { ok: false, error: 'No robot address set. Enter it in Settings → Connection.' };
    }
    this.log.info(
      'connection',
      c.method === 'simulator'
        ? 'Connecting to SIMULATOR…'
        : c.method === 'elegoo'
          ? `Connecting over the robot's Wi-Fi (Elegoo relay ${c.elegooHost}:${c.elegooPort})…`
          : c.method === 'wifi'
            ? `Connecting over Wi-Fi to ${c.wifiHost}:${c.wifiPort}…`
            : `Connecting to ${c.serialPath} @ ${c.baudRate} baud…`
    );
    // Framing/timing depend on the method: make sure the session uses the current one.
    this.session.setOptions(this.sessionOptions());
    this.drive.updateConfig(this.driveConfig());
    const res = await this.session.connect(() => this.makeTransport(), { baudRate: c.method === 'serial' ? c.baudRate : null });
    if (!res.ok) this.log.error('connection', `Connection failed: ${res.error}`);
    this.scheduleSnapshot();
    return res.ok ? { ok: true, value: undefined } : res;
  }

  async disconnect(): Promise<Result> {
    if (this.session.isLinkUp) {
      // Best effort: leave the robot stopped and disarmed rather than relying on its link timeout.
      this.session.send({ t: 'stp' });
      if (!this.drive.isEstopLatched) await this.session.request({ t: 'dis' }, 300);
    }
    await this.session.disconnect();
    if (this.camera instanceof SimCamera) this.stopCamera();
    this.simTransport = null;
    this.scheduleSnapshot();
    return { ok: true, value: undefined };
  }

  // ---------------------------------------------------------------- drive

  setDriveIntent(m: DriveIntentMessage): void {
    const intent = { throttle: m.throttle, turn: m.turn };
    // Manual input always wins over a replay.
    if (this.routes.isReplaying && (intent.throttle !== 0 || intent.turn !== 0)) this.routes.stopReplay('manual input');
    this.routes.onManualIntent(intent);
    this.drive.setIntent(intent, m.source);
  }

  // ---------------------------------------------------------------- routes
  routeRecordStart(): Result {
    return this.routes.startRecording();
  }
  routeRecordStop(name: string): Result<RouteSummary> {
    return this.routes.stopRecording(name);
  }
  routeRecordCancel(): Result {
    return this.routes.cancelRecording();
  }
  routeDelete(id: string): Result {
    return this.routes.delete(id);
  }
  routeReplay(id: string, confirmation: string): Result {
    return this.routes.startReplay(id, confirmation);
  }
  routeReplayStop(): Result {
    return this.routes.stopReplay('stopped by operator');
  }

  // ----------------------------------------------------------------- radar
  async radarScan(): Promise<Result> {
    if (!this.session.isLinkUp) return { ok: false, error: 'Not connected to the robot.' };
    if (this.radar.scanning) return { ok: false, error: 'A scan is already running.' };
    const applied = this.drive.status.applied;
    if (applied && (applied.left !== 0 || applied.right !== 0)) {
      return { ok: false, error: 'Stop the robot first: the sensor points sideways during a scan.' };
    }
    const r = await this.session.request({ t: 'scn' });
    if (!r.ok) {
      const why = r.code === 'state' ? 'The robot is moving or already scanning.' : r.code === 'type' ? 'This firmware has no radar scan. Upload the latest controller firmware.' : `Controller refused the scan (${r.code}).`;
      return { ok: false, error: why };
    }
    this.radar = { ...this.radar, scanning: true, points: [], error: null };
    // 9 points at ~0.4 s each plus the return; generous for the slow relay link.
    this.radarTimer = setTimeout(() => this.endScan('no end-of-sweep marker received'), 10000);
    this.log.info('drive', 'Radar scan started (motors held at zero by firmware).');
    this.scheduleSnapshot();
    return { ok: true, value: undefined };
  }

  private onScanPoint(a: number, d: number): void {
    if (a < 0) {
      if (this.radarTimer) clearTimeout(this.radarTimer);
      this.radarTimer = null;
      this.radar = { ...this.radar, scanning: false, lastScanAt: Date.now(), error: null };
      this.log.info('drive', `Radar scan complete (${this.radar.points.length} points).`);
    } else {
      const points = this.radar.points.filter((p) => p.angle !== a);
      points.push({ angle: a, cm: d >= 0 ? d : null });
      this.radar = { ...this.radar, scanning: true, points };
    }
    this.scheduleSnapshot();
  }

  private endScan(reason: string): void {
    if (this.radarTimer) clearTimeout(this.radarTimer);
    this.radarTimer = null;
    if (!this.radar.scanning) return;
    this.radar = { ...this.radar, scanning: false, error: `Scan ended early: ${reason}.` };
    this.log.warn('drive', `Radar scan ended early: ${reason}.`);
    this.scheduleSnapshot();
  }

  async setCollisionGuard(enabled: boolean): Promise<Result> {
    const res = this.updateSettings({ safety: { collisionGuardEnabled: enabled } });
    if (!res.ok) return res;
    this.log.info('safety', `Collision guard ${enabled ? `enabled (${this.settings.safety.collisionGuardCm} cm)` : 'disabled'}.`);
    return { ok: true, value: undefined };
  }

  // --------------------------------------------------------------- camera

  cameraConnect(): Result {
    this.stopCamera();
    const cs = this.settings.camera;
    let source: CameraSource;
    if (cs.source === 'simulated') {
      if (!this.simTransport) return { ok: false, error: 'The simulated camera needs the simulator connection. Connect the simulator first.' };
      source = new SimCamera(() => this.simTransport?.firmware?.world ?? null, this.platform.encodeJpeg);
    } else {
      const v = validateCameraUrl(cs.url);
      if (!v.ok) return { ok: false, error: v.error };
      source = new CameraClient({ url: v.url, mode: cs.mode, snapshotIntervalMs: cs.snapshotIntervalMs, autoReconnect: cs.autoReconnect });
    }
    this.camera = source;
    source.on('status', (s) => {
      const prev = this.cameraStatus.phase;
      this.cameraStatus = s;
      if (prev !== s.phase) this.logCameraPhase(s);
      this.scheduleSnapshot();
    });
    source.on('frame', (jpeg) => {
      if (this.cameraViewing) this.emit('cameraFrame', jpeg);
    });
    this.log.info('camera', `Connecting camera: ${source.status.url}`);
    source.start();
    return { ok: true, value: undefined };
  }

  private logCameraPhase(s: CameraStatus): void {
    if (s.phase === 'streaming') this.log.info('camera', `Camera streaming (${s.contentType ?? 'unknown type'}).`);
    else if (s.phase === 'stalled') this.log.warn('camera', 'Camera stream stalled: no frames for 3 s.');
    else if (s.phase === 'reconnecting') this.log.warn('camera', `Camera reconnecting (attempt ${s.reconnectAttempt}): ${s.error ?? ''}`);
    else if (s.phase === 'error') this.log.error('camera', `Camera error: ${s.error ?? 'unknown'}`);
  }

  stopCamera(): void {
    if (this.camera) {
      this.camera.stop();
      this.camera.removeAllListeners();
      this.camera = null;
      this.log.info('camera', 'Camera disconnected.');
    }
    this.cameraStatus = { ...IDLE_CAMERA, url: this.settings.camera.url };
    this.scheduleSnapshot();
  }

  setCameraViewing(v: boolean): void {
    this.cameraViewing = v;
  }

  // ------------------------------------------------------------ simulation

  simInject(fault: SimFault): Result {
    if (!this.simTransport) return { ok: false, error: 'Fault injection is only available while connected to the simulator.' };
    this.simTransport.inject(fault);
    this.log.warn('system', `Simulator fault injected: ${fault.kind}`, { detail: JSON.stringify(fault) });
    this.scheduleSnapshot();
    return { ok: true, value: undefined };
  }

  // ----------------------------------------------------------- telemetry

  private toSample(t: TelemetryMessage, at: number): TelemetrySample {
    const scale = this.settings.telemetry.batteryScaleVPerCount;
    const hasImu = t.gz !== undefined && t.ax !== undefined && t.ay !== undefined && t.az !== undefined;
    return {
      at,
      origin: this.session.status.transport === 'simulator' ? 'simulation' : 'hardware',
      uptimeMs: t.ms,
      state: t.st,
      applied: { left: t.l, right: t.r },
      lastSeq: t.ls,
      batteryRaw: t.vb,
      batteryV: Math.round(t.vb * scale * 100) / 100,
      distanceCm: t.us >= 0 ? t.us : null,
      line: [t.la, t.lm, t.lr],
      imu: hasImu ? { gyroZdps: (t.gz as number) / 131, ax: (t.ax as number) / 16384, ay: (t.ay as number) / 16384, az: (t.az as number) / 16384 } : null,
      headingDeg: t.hd ?? null,
      faults: t.f,
      badFrames: t.bad,
      watchdogTrips: t.wdc
    };
  }

  // ------------------------------------------------------------- snapshot

  snapshot(): AppSnapshot {
    return {
      connection: this.session.status,
      drive: this.drive.status,
      camera: { ...this.cameraStatus, url: this.camera ? this.cameraStatus.url : this.settings.camera.url },
      sim: this.simTransport ? this.simTransport.status() : null,
      routes: this.routes.status,
      radar: this.radar,
      settings: this.settings,
      settingsNotice: this.settingsNotice,
      appVersion: this.platform.appVersion,
      logFile: this.log.currentFile
    };
  }

  /** Coalesce bursts of state changes into ≤ 20 snapshots/s. */
  private scheduleSnapshot(): void {
    if (this.snapshotTimer || this.disposed) return;
    const wait = Math.max(0, 50 - (Date.now() - this.lastSnapshotAt));
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.lastSnapshotAt = Date.now();
      this.emit('snapshot', this.snapshot());
    }, wait);
  }

  // ------------------------------------------------------------------ misc

  async exportLog(format: 'json' | 'csv'): Promise<Result<string>> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const content = format === 'json' ? this.log.toJSON() : this.log.toCSV();
    const res = await this.platform.saveFile(`rover-events-${stamp}.${format}`, content, [{ name: format.toUpperCase(), extensions: [format] }]);
    if (res.ok) this.log.info('system', `Event log exported to ${res.value}`);
    return res;
  }

  copyText(text: string): Result {
    this.platform.copyText(text.slice(0, 100_000));
    return { ok: true, value: undefined };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    if (this.radarTimer) clearTimeout(this.radarTimer);
    this.stopCamera();
    this.routes.dispose();
    await this.drive.shutdown();
    await this.session.dispose();
    this.log.info('system', 'Shutdown complete.');
    this.removeAllListeners();
  }
}
