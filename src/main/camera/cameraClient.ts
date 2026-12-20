/**
 * Camera client for ESP32-CAM style endpoints.
 *
 * - `mjpeg`: one long-lived HTTP response of type multipart/x-mixed-replace.
 *   Frames are extracted by JPEG SOI/EOI markers, which works regardless of
 *   boundary formatting quirks in embedded servers.
 * - `snapshot`: repeated GETs of a single image/jpeg.
 *
 * Everything here is asynchronous I/O plus a linear byte scan, so a stalled or
 * hostile stream cannot block the drive loop. Frame size and buffer growth are bounded.
 */
import http from 'node:http';
import https from 'node:https';
import { Emitter } from '@shared/emitter';
import type { CameraStatus } from '@shared/types';

export interface CameraClientOptions {
  url: string;
  mode: 'mjpeg' | 'snapshot';
  snapshotIntervalMs: number;
  autoReconnect: boolean;
  maxReconnectAttempts?: number;
  maxFrameBytes?: number;
  connectTimeoutMs?: number;
  stallMs?: number;
  deadMs?: number;
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const BACKOFF_MS = [1000, 2000, 4000, 8000];

type Events = { status: (s: CameraStatus) => void; frame: (jpeg: Buffer) => void };

export class CameraClient extends Emitter<Events> {
  private req: http.ClientRequest | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private running = false;
  private gen = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private frameTimes: number[] = [];
  private byteLog: Array<{ at: number; n: number }> = [];
  private readonly o: Required<CameraClientOptions>;
  private st: CameraStatus;

  constructor(opts: CameraClientOptions) {
    super();
    this.o = {
      maxReconnectAttempts: 5,
      maxFrameBytes: 1_500_000,
      connectTimeoutMs: 5000,
      stallMs: 3000,
      deadMs: 8000,
      ...opts
    };
    this.st = {
      phase: 'idle',
      url: opts.url,
      mode: opts.mode,
      error: null,
      measuredFps: null,
      kbps: null,
      frameCount: 0,
      lastFrameAt: null,
      reconnectAttempt: 0,
      contentType: null
    };
  }

  get status(): CameraStatus {
    return { ...this.st };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.st.reconnectAttempt = 0;
    this.watchdog = setInterval(() => this.checkStall(), 500);
    this.open();
  }

  stop(): void {
    this.running = false;
    this.gen++;
    this.abortRequest();
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.watchdog = this.retryTimer = null;
    this.set({ phase: 'idle', error: null, measuredFps: null, kbps: null });
  }

  private set(patch: Partial<CameraStatus>): void {
    Object.assign(this.st, patch);
    this.emit('status', this.status);
  }

  private abortRequest(): void {
    const r = this.req;
    this.req = null;
    if (r) r.destroy();
    this.buf = Buffer.alloc(0);
  }

  private open(): void {
    const gen = ++this.gen;
    this.abortRequest();
    if (this.st.phase !== 'streaming' && this.st.phase !== 'stalled') {
      this.set({ phase: this.st.reconnectAttempt > 0 ? 'reconnecting' : 'connecting' });
    }
    let url: URL;
    try {
      url = new URL(this.o.url);
    } catch {
      return this.fail(gen, 'Invalid camera URL.', false);
    }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, { timeout: this.o.connectTimeoutMs, headers: { Accept: 'multipart/x-mixed-replace, image/jpeg' } }, (res) => {
      if (gen !== this.gen) return res.destroy();
      const ct = String(res.headers['content-type'] ?? '');
      this.st.contentType = ct || null;
      if (res.statusCode === 401 || res.statusCode === 403) {
        res.resume();
        return this.fail(gen, `Camera requires authentication (HTTP ${res.statusCode}); not supported.`, false);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return this.fail(gen, `Camera returned HTTP ${res.statusCode}.`, true);
      }
      if (this.o.mode === 'mjpeg' && !/multipart\/x-mixed-replace/i.test(ct)) {
        res.resume();
        const hint = /image\/jpeg/i.test(ct) ? ' This endpoint serves single images: switch the camera mode to "Snapshot".' : '';
        return this.fail(gen, `Expected an MJPEG stream but got "${ct || 'no content type'}".${hint}`, false);
      }
      if (this.o.mode === 'snapshot' && !/image\/jpeg/i.test(ct)) {
        res.resume();
        return this.fail(gen, `Expected image/jpeg but got "${ct || 'no content type'}".`, false);
      }
      req.setTimeout(0); // stream may legitimately idle between frames; the stall watchdog covers it
      res.on('data', (chunk: Buffer) => {
        if (gen !== this.gen) return;
        this.byteLog.push({ at: Date.now(), n: chunk.length });
        this.ingest(chunk, gen);
      });
      res.on('end', () => {
        if (gen !== this.gen) return;
        if (this.o.mode === 'snapshot') {
          this.flushSnapshot(gen);
        } else {
          this.fail(gen, 'Camera closed the stream.', true);
        }
      });
      res.on('error', (e) => this.fail(gen, `Stream error: ${e.message}`, true));
    });
    req.on('timeout', () => {
      req.destroy(new Error(`no response within ${this.o.connectTimeoutMs / 1000}s`));
    });
    req.on('error', (e) => {
      if (gen !== this.gen) return;
      this.fail(gen, `Cannot reach camera: ${e.message}. Is this computer on the camera's Wi-Fi network?`, true);
    });
    this.req = req;
  }

  private ingest(chunk: Buffer, gen: number): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    if (this.o.mode === 'snapshot') {
      if (this.buf.length > this.o.maxFrameBytes) this.fail(gen, 'Snapshot exceeds the maximum frame size.', false);
      return;
    }
    for (;;) {
      const start = this.buf.indexOf(SOI);
      if (start < 0) {
        // Keep only a possible partial marker.
        if (this.buf.length > 1) this.buf = this.buf.subarray(this.buf.length - 1);
        return;
      }
      const end = this.buf.indexOf(EOI, start + 2);
      if (end < 0) {
        if (this.buf.length - start > this.o.maxFrameBytes) {
          return this.fail(gen, 'Stream frame exceeds the maximum size (not an MJPEG camera?).', true);
        }
        if (start > 0) this.buf = this.buf.subarray(start);
        return;
      }
      const frame = Buffer.from(this.buf.subarray(start, end + 2));
      this.buf = this.buf.subarray(end + 2);
      this.onFrame(frame);
    }
  }

  private flushSnapshot(gen: number): void {
    const data = this.buf;
    this.buf = Buffer.alloc(0);
    this.req = null;
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) {
      return this.fail(gen, 'Snapshot is not a JPEG image.', false);
    }
    this.onFrame(Buffer.from(data));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.running && gen === this.gen) this.open();
    }, this.o.snapshotIntervalMs);
  }

  private onFrame(frame: Buffer): void {
    const now = Date.now();
    this.frameTimes.push(now);
    this.st.frameCount++;
    this.st.lastFrameAt = now;
    const cutoff = now - 2000;
    while (this.frameTimes.length && this.frameTimes[0] < cutoff) this.frameTimes.shift();
    while (this.byteLog.length && this.byteLog[0].at < cutoff) this.byteLog.shift();
    const fps = this.frameTimes.length >= 2 ? (this.frameTimes.length - 1) / ((now - this.frameTimes[0]) / 1000) : null;
    const bytes = this.byteLog.reduce((a, b) => a + b.n, 0);
    const wasStreaming = this.st.phase === 'streaming';
    this.st.measuredFps = fps !== null && Number.isFinite(fps) ? Math.round(fps * 10) / 10 : null;
    this.st.kbps = Math.round((bytes * 8) / 2 / 1000);
    if (!wasStreaming) this.set({ phase: 'streaming', error: null, reconnectAttempt: 0 });
    this.emit('frame', frame);
    // Status (fps) is refreshed at most every ~500 ms by checkStall to avoid flooding IPC.
  }

  private lastStatusPush = 0;
  private checkStall(): void {
    if (!this.running) return;
    const now = Date.now();
    if (this.st.phase === 'streaming' || this.st.phase === 'stalled') {
      const age = now - (this.st.lastFrameAt ?? now);
      if (age > this.o.deadMs) {
        this.fail(this.gen, `No frames for ${Math.round(age / 1000)}s.`, true);
        return;
      }
      if (age > this.o.stallMs && this.st.phase === 'streaming') {
        this.set({ phase: 'stalled', measuredFps: 0 });
        return;
      }
      if (age <= this.o.stallMs && this.st.phase === 'stalled') {
        this.set({ phase: 'streaming' });
        return;
      }
    }
    if (now - this.lastStatusPush > 1000) {
      this.lastStatusPush = now;
      this.emit('status', this.status);
    }
  }

  private fail(gen: number, message: string, retryable: boolean): void {
    if (gen !== this.gen || !this.running) return;
    this.gen++;
    this.abortRequest();
    const attempt = this.st.reconnectAttempt + 1;
    if (retryable && this.o.autoReconnect && attempt <= this.o.maxReconnectAttempts) {
      const delay = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
      this.set({ phase: 'reconnecting', error: message, reconnectAttempt: attempt, measuredFps: null });
      const myGen = this.gen;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.running && myGen === this.gen) this.open();
      }, delay);
    } else {
      const suffix = retryable && this.o.autoReconnect ? ` Gave up after ${this.o.maxReconnectAttempts} attempts.` : '';
      this.set({ phase: 'error', error: message + suffix, measuredFps: null, kbps: null });
      this.running = false;
      if (this.watchdog) clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }
}
