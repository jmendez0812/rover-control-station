/**
 * Pure drive math for a differential (skid-steer) robot. No I/O, fully unit tested.
 *
 * Conventions:
 *   throttle  -1 … 1   (+ = forward)
 *   turn      -1 … 1   (+ = rotate clockwise / to the right, seen from above)
 *   motor %   -100 … 100 (sent as `drv.l` / `drv.r`)
 */

export interface DriveIntent {
  throttle: number;
  turn: number;
}

export const ZERO_INTENT: Readonly<DriveIntent> = Object.freeze({ throttle: 0, turn: 0 });

export interface DirectionalKeys {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
}

export interface MotorCommand {
  left: number;
  right: number;
}

export const ZERO_COMMAND: Readonly<MotorCommand> = Object.freeze({ left: 0, right: 0 });

export function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.min(hi, Math.max(lo, v));
}

/** Opposing keys cancel to neutral rather than letting one win. */
export function resolveKeys(keys: DirectionalKeys): DriveIntent {
  return {
    throttle: (keys.forward ? 1 : 0) - (keys.backward ? 1 : 0),
    turn: (keys.right ? 1 : 0) - (keys.left ? 1 : 0)
  };
}

export function isZeroIntent(i: DriveIntent): boolean {
  return i.throttle === 0 && i.turn === 0;
}

export function sanitizeIntent(i: DriveIntent): DriveIntent {
  return { throttle: clamp(i.throttle, -1, 1), turn: clamp(i.turn, -1, 1) };
}

export interface MixParams {
  /** Operator-selected speed, % of firmware cap. */
  speedPct: number;
  /** Hard ceiling from settings; speedPct can never exceed it. */
  maxSpeedPct: number;
  /** Scales the turn component, 0–100 %. */
  turnRatePct: number;
}

/** Arcade mixing with normalisation so the dominant side never exceeds the speed limit. */
export function mixDifferential(intent: DriveIntent, p: MixParams): MotorCommand {
  const { throttle, turn } = sanitizeIntent(intent);
  const limit = clamp(Math.min(p.speedPct, p.maxSpeedPct), 0, 100) / 100;
  const w = turn * (clamp(p.turnRatePct, 0, 100) / 100);
  let l = throttle + w;
  let r = throttle - w;
  const scale = Math.max(1, Math.abs(l), Math.abs(r));
  l /= scale;
  r /= scale;
  const cap = clamp(p.maxSpeedPct, 0, 100);
  return {
    left: clamp(Math.round(l * limit * 100), -cap, cap) || 0,
    right: clamp(Math.round(r * limit * 100), -cap, cap) || 0
  };
}

/**
 * Acceleration limiter. Deceleration, stopping and direction reversal pass through
 * to zero immediately: only speeding up in the same direction is ramped.
 */
export function slewSide(current: number, target: number, maxStep: number): number {
  if (target === 0) return 0;
  if (current !== 0 && Math.sign(current) !== Math.sign(target)) return 0;
  if (Math.abs(target) <= Math.abs(current)) return target;
  const step = Math.max(1, maxStep);
  const next = current + Math.sign(target) * step;
  return Math.abs(next) > Math.abs(target) ? target : Math.round(next);
}

export function slewCommand(current: MotorCommand, target: MotorCommand, rampPctPerSec: number, dtMs: number): MotorCommand {
  if (rampPctPerSec <= 0) return { ...target };
  const step = (rampPctPerSec * dtMs) / 1000;
  return { left: slewSide(current.left, target.left, step), right: slewSide(current.right, target.right, step) };
}

/** Gamepad axis shaping: dead zone with rescale, then expo curve (0 = linear, 1 = cubic). */
export function shapeAxis(raw: number, deadZone: number, expo: number): number {
  const v = clamp(raw, -1, 1);
  const dz = clamp(deadZone, 0, 0.9);
  const mag = Math.abs(v);
  if (mag <= dz) return 0;
  const scaled = (mag - dz) / (1 - dz);
  const e = clamp(expo, 0, 1);
  const curved = (1 - e) * scaled + e * scaled * scaled * scaled;
  return Math.sign(v) * clamp(curved, 0, 1);
}

export function commandsEqual(a: MotorCommand, b: MotorCommand): boolean {
  return a.left === b.left && a.right === b.right;
}
