import { describe, expect, it } from 'vitest';
import { mixDifferential, resolveKeys, shapeAxis, slewCommand, slewSide } from '@shared/drive';

const P = { speedPct: 50, maxSpeedPct: 50, turnRatePct: 60 };

describe('resolveKeys', () => {
  it('maps single directions', () => {
    expect(resolveKeys({ forward: true, backward: false, left: false, right: false })).toEqual({ throttle: 1, turn: 0 });
    expect(resolveKeys({ forward: false, backward: false, left: true, right: false })).toEqual({ throttle: 0, turn: -1 });
  });
  it('cancels opposing inputs to neutral instead of letting one win', () => {
    expect(resolveKeys({ forward: true, backward: true, left: true, right: true })).toEqual({ throttle: 0, turn: 0 });
  });
});

describe('mixDifferential', () => {
  it('drives straight at the selected speed', () => {
    expect(mixDifferential({ throttle: 1, turn: 0 }, P)).toEqual({ left: 50, right: 50 });
    expect(mixDifferential({ throttle: -1, turn: 0 }, P)).toEqual({ left: -50, right: -50 });
  });

  it('spins in place with opposite sides for a pure turn', () => {
    const c = mixDifferential({ throttle: 0, turn: 1 }, P);
    expect(c.left).toBe(30);
    expect(c.right).toBe(-30);
  });

  it('never exceeds the speed limit when turning while driving', () => {
    const c = mixDifferential({ throttle: 1, turn: 1 }, P);
    expect(Math.max(Math.abs(c.left), Math.abs(c.right))).toBeLessThanOrEqual(50);
    expect(c.left).toBeGreaterThan(c.right);
  });

  it('cannot be pushed past maxSpeedPct by any input', () => {
    for (const intent of [
      { throttle: 1e9, turn: 0 },
      { throttle: -1e9, turn: 1e9 },
      { throttle: Number.NaN, turn: Number.POSITIVE_INFINITY }
    ]) {
      const c = mixDifferential(intent, { speedPct: 100, maxSpeedPct: 40, turnRatePct: 100 });
      expect(Math.abs(c.left)).toBeLessThanOrEqual(40);
      expect(Math.abs(c.right)).toBeLessThanOrEqual(40);
      expect(Number.isInteger(c.left) && Number.isInteger(c.right)).toBe(true);
    }
  });

  it('speedPct above the ceiling is clamped to the ceiling', () => {
    expect(mixDifferential({ throttle: 1, turn: 0 }, { speedPct: 90, maxSpeedPct: 35, turnRatePct: 60 })).toEqual({ left: 35, right: 35 });
  });

  it('zero intent always yields zero', () => {
    expect(mixDifferential({ throttle: 0, turn: 0 }, P)).toEqual({ left: 0, right: 0 });
  });
});

describe('slew limiter', () => {
  it('ramps acceleration', () => {
    expect(slewSide(0, 50, 10)).toBe(10);
    expect(slewSide(40, 50, 20)).toBe(50);
  });
  it('stops immediately', () => {
    expect(slewSide(80, 0, 1)).toBe(0);
  });
  it('decelerates immediately in the same direction', () => {
    expect(slewSide(80, 20, 1)).toBe(20);
  });
  it('passes through zero on direction reversal', () => {
    expect(slewSide(50, -50, 1000)).toBe(0);
  });
  it('is disabled by a zero ramp rate', () => {
    expect(slewCommand({ left: 0, right: 0 }, { left: 60, right: 60 }, 0, 50)).toEqual({ left: 60, right: 60 });
  });
});

describe('shapeAxis', () => {
  it('applies a dead zone', () => {
    expect(shapeAxis(0.05, 0.1, 0)).toBe(0);
    expect(shapeAxis(-0.09, 0.1, 0)).toBe(0);
  });
  it('rescales so full deflection still reaches 1', () => {
    expect(shapeAxis(1, 0.2, 0.5)).toBeCloseTo(1);
    expect(shapeAxis(-1, 0.2, 0)).toBeCloseTo(-1);
  });
  it('expo reduces small inputs', () => {
    expect(shapeAxis(0.5, 0, 1)).toBeLessThan(shapeAxis(0.5, 0, 0));
  });
});
