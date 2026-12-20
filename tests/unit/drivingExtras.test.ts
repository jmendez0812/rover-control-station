import { describe, expect, it } from 'vitest';
import { linkQuality } from '../../src/renderer/src/lib/linkQuality';
import { gamepadToIntent, type PadMapping } from '../../src/renderer/src/lib/driveInput';

const base = { phase: 'connected' as const, latencyMs: 30, telemetryFresh: true, expectedPeriodMs: 400, receivedInWindow: 12, windowMs: 5000, recentDrops: 0, recentMalformed: 0 };

describe('linkQuality', () => {
  it('rates a clean link excellent', () => {
    expect(linkQuality(base)).toMatchObject({ grade: 'excellent', bars: 4, reasons: ['Stable link'] });
  });
  it('is offline when not connected', () => {
    expect(linkQuality({ ...base, phase: 'disconnected' }).bars).toBe(0);
    expect(linkQuality({ ...base, phase: 'reconnecting' }).reasons).toEqual(['Reconnecting']);
  });
  it('penalises delay, data loss, drops and corruption with readable reasons', () => {
    const q = linkQuality({ ...base, latencyMs: 450, receivedInWindow: 3, recentDrops: 2, recentMalformed: 1 });
    expect(q.grade).toBe('poor');
    expect(q.reasons.join(' ')).toMatch(/High delay.*Losing data.*2 drops.*Corrupted/);
  });
  it('never claims better than fair while degraded', () => {
    expect(['fair', 'poor']).toContain(linkQuality({ ...base, phase: 'degraded' }).grade);
  });
  it('does not expect more than the 9600-baud link can carry', () => {
    // 100 ms configured, but the relay link self-throttles to ~230 ms: 21 frames/5 s is full rate.
    expect(linkQuality({ ...base, expectedPeriodMs: 100, receivedInWindow: 21 }).grade).toBe('excellent');
  });
});

describe('gamepadToIntent', () => {
  const stick: PadMapping = { throttleMode: 'stick', throttleAxis: 1, turnAxis: 0, invertThrottle: true, deadZone: 0.1, expo: 0 };
  const trig: PadMapping = { ...stick, throttleMode: 'triggers' };
  const buttons = (lt: number, rt: number) => Object.assign(new Array(17).fill(0), { 6: lt, 7: rt });

  it('stick mode: up on the stick is forward', () => {
    expect(gamepadToIntent([0, -1], buttons(0, 0), stick)).toEqual({ throttle: 1, turn: 0 });
  });
  it('trigger mode: RT forward, LT reverse, proportional', () => {
    expect(gamepadToIntent([0, 0], buttons(0, 1), trig).throttle).toBe(1);
    expect(gamepadToIntent([0, 0], buttons(1, 0), trig).throttle).toBe(-1);
    const half = gamepadToIntent([0, 0], buttons(0, 0.5), trig).throttle;
    expect(half).toBeGreaterThan(0.3);
    expect(half).toBeLessThan(0.7);
  });
  it('trigger mode ignores the throttle stick and cancels opposing triggers', () => {
    expect(gamepadToIntent([0, -1], buttons(0, 0), trig).throttle).toBe(0);
    expect(gamepadToIntent([0, 0], buttons(1, 1), trig).throttle).toBe(0);
  });
  it('steers from the turn axis with the dead zone applied', () => {
    expect(gamepadToIntent([0.05, 0], buttons(0, 0), trig).turn).toBe(0);
    expect(gamepadToIntent([1, 0], buttons(0, 0), trig).turn).toBe(1);
  });
});
