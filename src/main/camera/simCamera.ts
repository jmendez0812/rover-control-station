/**
 * Simulated camera: renders a top-down view of the simulator world as JPEG
 * frames so the full video pipeline (encode → IPC → canvas) can be exercised
 * offline. The UI labels this feed SIMULATED; it is never a real image.
 */
import { Emitter } from '@shared/emitter';
import type { CameraStatus } from '@shared/types';
import { LINE_CIRCLE, OBSTACLES, ROOM, type SimWorld } from '../sim/simWorld';

export type JpegEncoder = (bgra: Buffer, width: number, height: number) => Buffer;

const W = 480;
const H = 360;
const SCALE = Math.min(W / ROOM.width, H / ROOM.height) * 0.94;
const OX = (W - ROOM.width * SCALE) / 2;
const OY = (H - ROOM.height * SCALE) / 2;

type RGB = [number, number, number];

export class SimCamera extends Emitter<{ status: (s: CameraStatus) => void; frame: (jpeg: Buffer) => void }> {
  private timer: ReturnType<typeof setInterval> | null = null;
  private st: CameraStatus = {
    phase: 'idle',
    url: 'simulator://top-down',
    mode: 'simulated',
    error: null,
    measuredFps: null,
    kbps: null,
    frameCount: 0,
    lastFrameAt: null,
    reconnectAttempt: 0,
    contentType: 'image/jpeg (generated)'
  };
  private px = Buffer.alloc(W * H * 4);
  private times: number[] = [];

  constructor(
    private readonly world: () => SimWorld | null,
    private readonly encode: JpegEncoder
  ) {
    super();
  }

  get status(): CameraStatus {
    return { ...this.st };
  }

  start(): void {
    if (this.timer) return;
    this.st.phase = 'connecting';
    this.emit('status', this.status);
    this.timer = setInterval(() => this.renderFrame(), 100);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    Object.assign(this.st, { phase: 'idle', measuredFps: null, kbps: null });
    this.emit('status', this.status);
  }

  private renderFrame(): void {
    const w = this.world();
    if (!w) {
      if (this.st.phase !== 'error') {
        Object.assign(this.st, { phase: 'error', error: 'Simulator is not connected.' });
        this.emit('status', this.status);
      }
      return;
    }
    this.fill([14, 16, 20]);
    // grid
    for (let gx = 0; gx <= ROOM.width; gx += 0.5) this.line(gx, 0, gx, ROOM.height, [28, 32, 40]);
    for (let gy = 0; gy <= ROOM.height; gy += 0.5) this.line(0, gy, ROOM.width, gy, [28, 32, 40]);
    // floor line
    for (let a = 0; a < Math.PI * 2; a += 0.01) {
      const x = LINE_CIRCLE.cx + Math.cos(a) * LINE_CIRCLE.r;
      const y = LINE_CIRCLE.cy + Math.sin(a) * LINE_CIRCLE.r;
      this.dot(x, y, 2, [70, 74, 82]);
    }
    // walls + obstacles
    this.rect(0, 0, ROOM.width, ROOM.height, [120, 128, 140]);
    for (const b of OBSTACLES) this.fillRect(b.x0, b.y0, b.x1, b.y1, [90, 96, 108]);
    // ultrasonic ray
    const { x, y, heading } = w.pose;
    const d = w.ultrasonicCm();
    const reach = d > 0 ? d / 100 : 4;
    this.line(x, y, x + Math.cos(heading) * (reach + 0.12), y + Math.sin(heading) * (reach + 0.12), d > 0 ? [60, 140, 255] : [80, 80, 90]);
    // robot body
    const r = 0.11;
    for (let a = 0; a < Math.PI * 2; a += 0.05) this.dot(x + Math.cos(a) * r, y + Math.sin(a) * r, 1, [230, 232, 236]);
    this.line(x, y, x + Math.cos(heading) * r * 1.4, y + Math.sin(heading) * r * 1.4, [255, 255, 255]);

    let jpeg: Buffer;
    try {
      jpeg = this.encode(this.px, W, H);
    } catch (err) {
      Object.assign(this.st, { phase: 'error', error: `Frame encode failed: ${(err as Error).message}` });
      this.emit('status', this.status);
      this.stop();
      return;
    }
    const now = Date.now();
    this.times.push(now);
    while (this.times.length && this.times[0] < now - 2000) this.times.shift();
    const fps = this.times.length >= 2 ? (this.times.length - 1) / ((now - this.times[0]) / 1000) : null;
    const first = this.st.phase !== 'streaming';
    Object.assign(this.st, {
      phase: 'streaming',
      error: null,
      frameCount: this.st.frameCount + 1,
      lastFrameAt: now,
      measuredFps: fps ? Math.round(fps * 10) / 10 : null,
      kbps: Math.round((jpeg.length * 8 * (fps ?? 10)) / 1000)
    });
    if (first || this.st.frameCount % 10 === 0) this.emit('status', this.status);
    this.emit('frame', jpeg);
  }

  // ------------------------------------------------------------ raster helpers
  private toPx(x: number, y: number): [number, number] {
    // world y up → image y down
    return [Math.round(OX + x * SCALE), Math.round(H - (OY + y * SCALE))];
  }

  private put(px: number, py: number, c: RGB): void {
    if (px < 0 || py < 0 || px >= W || py >= H) return;
    const i = (py * W + px) * 4;
    this.px[i] = c[2];
    this.px[i + 1] = c[1];
    this.px[i + 2] = c[0];
    this.px[i + 3] = 255;
  }

  private fill(c: RGB): void {
    for (let i = 0; i < W * H; i++) {
      this.px[i * 4] = c[2];
      this.px[i * 4 + 1] = c[1];
      this.px[i * 4 + 2] = c[0];
      this.px[i * 4 + 3] = 255;
    }
  }

  private dot(x: number, y: number, size: number, c: RGB): void {
    const [px, py] = this.toPx(x, y);
    for (let dx = -size + 1; dx < size; dx++) for (let dy = -size + 1; dy < size; dy++) this.put(px + dx, py + dy, c);
  }

  private line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    const [ax, ay] = this.toPx(x0, y0);
    const [bx, by] = this.toPx(x1, y1);
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let i = 0; i <= n; i++) this.put(Math.round(ax + ((bx - ax) * i) / n), Math.round(ay + ((by - ay) * i) / n), c);
  }

  private rect(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    this.line(x0, y0, x1, y0, c);
    this.line(x1, y0, x1, y1, c);
    this.line(x1, y1, x0, y1, c);
    this.line(x0, y1, x0, y0, c);
  }

  private fillRect(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    const [ax, ay] = this.toPx(x0, y1);
    const [bx, by] = this.toPx(x1, y0);
    for (let px = ax; px <= bx; px++) for (let py = ay; py <= by; py++) this.put(px, py, c);
  }
}
