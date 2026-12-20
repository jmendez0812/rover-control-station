/**
 * Gamepad rumble feedback (Chromium GamepadHapticActuator 'dual-rumble').
 * Fired on state *transitions* only, never continuously. Silently does nothing on
 * controllers without vibration support.
 */
import { useEffect, useRef } from 'react';
import type { AppSnapshot } from '@shared/types';

export type RumbleKind = 'arm' | 'guard' | 'estop' | 'link';

interface Pulse {
  duration: number;
  strong: number;
  weak: number;
  gapAfter?: number;
}

export const RUMBLE_PATTERNS: Record<RumbleKind, Pulse[]> = {
  arm: [{ duration: 90, strong: 0, weak: 0.6 }],
  guard: [{ duration: 160, strong: 0.9, weak: 0.4 }],
  estop: [{ duration: 600, strong: 1, weak: 1 }],
  link: [
    { duration: 110, strong: 0.5, weak: 0.5, gapAfter: 120 },
    { duration: 110, strong: 0.5, weak: 0.5 }
  ]
};

type Actuator = { playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> };

function connectedPad(): (Gamepad & { vibrationActuator?: Actuator }) | null {
  const pads = navigator.getGamepads?.() ?? [];
  return (pads.find((p) => p && p.connected) as (Gamepad & { vibrationActuator?: Actuator }) | undefined) ?? null;
}

export function playRumble(kind: RumbleKind): void {
  const act = connectedPad()?.vibrationActuator;
  if (!act?.playEffect) return;
  let delay = 0;
  for (const p of RUMBLE_PATTERNS[kind]) {
    void act
      .playEffect('dual-rumble', { startDelay: delay, duration: p.duration, strongMagnitude: p.strong, weakMagnitude: p.weak })
      .catch(() => undefined); // unsupported/interrupted: feedback is best-effort
    delay += p.duration + (p.gapAfter ?? 0);
  }
}

/** Which rumble (if any) a snapshot change deserves. Pure, for tests. */
export function rumbleFor(prev: AppSnapshot | null, next: AppSnapshot): RumbleKind | null {
  if (!prev) return null;
  if (prev.drive.estop === 'clear' && next.drive.estop !== 'clear') return 'estop';
  if (!prev.drive.guardBlocking && next.drive.guardBlocking) return 'guard';
  const up = (p: AppSnapshot['connection']['phase']) => p === 'connected';
  if (up(prev.connection.phase) && (next.connection.phase === 'degraded' || next.connection.phase === 'reconnecting')) return 'link';
  if (!prev.drive.armed && next.drive.armed) return 'arm';
  return null;
}

export function useRumbleEvents(snap: AppSnapshot | null, enabled: boolean): void {
  const prev = useRef<AppSnapshot | null>(null);
  useEffect(() => {
    if (!snap) return;
    const kind = enabled ? rumbleFor(prev.current, snap) : null;
    prev.current = snap;
    if (kind) playRumble(kind);
  }, [snap, enabled]);
}
