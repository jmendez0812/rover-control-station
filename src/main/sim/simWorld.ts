/**
 * Simple 2-D physical model used only by the simulator. All numbers here are
 * invented for UI development and tests; none describe the real robot.
 */
export interface Pose {
  x: number; // m
  y: number; // m
  heading: number; // rad, 0 = +x, CCW positive
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const ROOM = { width: 4, height: 3 };
export const OBSTACLES: Box[] = [{ x0: 2.6, y0: 1.2, x1: 3.0, y1: 1.8 }];
/** Floor line: circle centred in the room. */
export const LINE_CIRCLE = { cx: 1.4, cy: 1.5, r: 0.8, halfWidth: 0.015 };

const MAX_WHEEL_SPEED = 0.6; // m/s at 100 %
const TRACK_WIDTH = 0.2; // m effective (skid steer)
const ROBOT_RADIUS = 0.13; // m
const NOMINAL_BATTERY_V = 8.1;
const SENSOR_OFFSET = 0.12; // ultrasonic ahead of centre

export class SimWorld {
  pose: Pose = { x: 0.8, y: 0.8, heading: 0 };
  batteryV = NOMINAL_BATTERY_V;
  batteryOverride: number | null = null;
  yawRate = 0; // rad/s
  accelX = 0; // m/s²
  private lastV = 0;
  private rng: () => number;

  constructor(seed = 1) {
    let s = seed >>> 0 || 1;
    this.rng = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return ((s >>> 0) % 100000) / 100000;
    };
  }

  noise(amplitude: number): number {
    return (this.rng() * 2 - 1) * amplitude;
  }

  reset(): void {
    this.pose = { x: 0.8, y: 0.8, heading: 0 };
    this.yawRate = 0;
    this.accelX = 0;
    this.lastV = 0;
  }

  step(leftPct: number, rightPct: number, dtS: number): void {
    if (dtS <= 0) return;
    const vl = (leftPct / 100) * MAX_WHEEL_SPEED;
    const vr = (rightPct / 100) * MAX_WHEEL_SPEED;
    const v = (vl + vr) / 2;
    const w = (vr - vl) / TRACK_WIDTH; // CCW positive
    const nh = this.pose.heading + w * dtS;
    let nx = this.pose.x + v * Math.cos(nh) * dtS;
    let ny = this.pose.y + v * Math.sin(nh) * dtS;
    if (this.collides(nx, ny)) {
      nx = this.pose.x;
      ny = this.pose.y;
    }
    this.accelX = (v - this.lastV) / dtS;
    this.lastV = v;
    this.yawRate = w;
    this.pose = { x: nx, y: ny, heading: ((nh % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) };

    // Battery: slow drain proportional to load.
    const load = (Math.abs(leftPct) + Math.abs(rightPct)) / 200;
    this.batteryV = Math.max(6.2, this.batteryV - (0.00002 + 0.0004 * load) * dtS);
  }

  /** Terminal voltage with load sag. */
  terminalVoltage(leftPct: number, rightPct: number): number {
    if (this.batteryOverride !== null) return this.batteryOverride;
    const load = (Math.abs(leftPct) + Math.abs(rightPct)) / 200;
    return this.batteryV - 0.55 * load + this.noise(0.02);
  }

  private collides(x: number, y: number): boolean {
    if (x < ROBOT_RADIUS || y < ROBOT_RADIUS || x > ROOM.width - ROBOT_RADIUS || y > ROOM.height - ROBOT_RADIUS) return true;
    return OBSTACLES.some((b) => x > b.x0 - ROBOT_RADIUS && x < b.x1 + ROBOT_RADIUS && y > b.y0 - ROBOT_RADIUS && y < b.y1 + ROBOT_RADIUS);
  }

  /** Forward ray distance in cm from the ultrasonic sensor; −1 beyond 400 cm. */
  ultrasonicCm(): number {
    return this.ultrasonicCmAt(0);
  }

  /** Ray distance with the sensor panned `offsetRad` from straight ahead (counter-clockwise positive). */
  ultrasonicCmAt(offsetRad: number): number {
    const { x, y } = this.pose;
    const heading = this.pose.heading + offsetRad;
    const sx = x + Math.cos(heading) * SENSOR_OFFSET;
    const sy = y + Math.sin(heading) * SENSOR_OFFSET;
    const dx = Math.cos(heading);
    const dy = Math.sin(heading);
    let best = Infinity;
    const boxes: Box[] = [...OBSTACLES];
    // Walls as boxes outside the room
    for (const b of boxes) best = Math.min(best, rayBox(sx, sy, dx, dy, b));
    best = Math.min(best, rayRoom(sx, sy, dx, dy));
    const cm = best * 100 + this.noise(0.8);
    if (!Number.isFinite(cm) || cm > 400) return -1;
    return Math.max(2, Math.round(cm));
  }

  /** Line sensors (L, M, R). Simulated polarity: high reading = over the line. */
  lineSensors(): [number, number, number] {
    const { x, y, heading } = this.pose;
    const fwd = 0.1;
    const lat = 0.02;
    const pts: Array<[number, number]> = [-1, 0, 1].map((side) => {
      const px = x + Math.cos(heading) * fwd - Math.sin(heading) * lat * -side;
      const py = y + Math.sin(heading) * fwd + Math.cos(heading) * lat * -side;
      return [px, py];
    });
    return pts.map(([px, py]) => {
      const d = Math.abs(Math.hypot(px - LINE_CIRCLE.cx, py - LINE_CIRCLE.cy) - LINE_CIRCLE.r);
      const on = d < LINE_CIRCLE.halfWidth;
      return Math.round((on ? 820 : 95) + this.noise(on ? 20 : 12));
    }) as [number, number, number];
  }
}

function rayBox(ox: number, oy: number, dx: number, dy: number, b: Box): number {
  let tmin = -Infinity;
  let tmax = Infinity;
  for (const [o, d, lo, hi] of [
    [ox, dx, b.x0, b.x1],
    [oy, dy, b.y0, b.y1]
  ] as const) {
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return Infinity;
    } else {
      const t1 = (lo - o) / d;
      const t2 = (hi - o) / d;
      tmin = Math.max(tmin, Math.min(t1, t2));
      tmax = Math.min(tmax, Math.max(t1, t2));
    }
  }
  if (tmax < Math.max(tmin, 0)) return Infinity;
  return tmin >= 0 ? tmin : Infinity;
}

function rayRoom(ox: number, oy: number, dx: number, dy: number): number {
  const ts: number[] = [];
  if (dx > 1e-9) ts.push((ROOM.width - ox) / dx);
  if (dx < -1e-9) ts.push(-ox / dx);
  if (dy > 1e-9) ts.push((ROOM.height - oy) / dy);
  if (dy < -1e-9) ts.push(-oy / dy);
  return ts.length ? Math.min(...ts.filter((t) => t >= 0)) : Infinity;
}
