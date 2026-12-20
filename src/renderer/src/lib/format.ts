import type { CameraPhase, ConnectionPhase, EstopStatus, RobotReportedState } from '@shared/types';

export type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'neutral' | 'sim';

export const PHASE_LABEL: Record<ConnectionPhase, string> = {
  disconnected: 'Disconnected',
  connecting: 'Connecting',
  connected: 'Connected',
  degraded: 'Degraded',
  reconnecting: 'Reconnecting',
  error: 'Error'
};

export const PHASE_TONE: Record<ConnectionPhase, Tone> = {
  disconnected: 'neutral',
  connecting: 'accent',
  connected: 'ok',
  degraded: 'warn',
  reconnecting: 'warn',
  error: 'danger'
};

export const CAMERA_LABEL: Record<CameraPhase, string> = {
  idle: 'Off',
  connecting: 'Connecting',
  streaming: 'Live',
  stalled: 'Stalled',
  reconnecting: 'Reconnecting',
  error: 'Error'
};

export const CAMERA_TONE: Record<CameraPhase, Tone> = {
  idle: 'neutral',
  connecting: 'accent',
  streaming: 'ok',
  stalled: 'warn',
  reconnecting: 'warn',
  error: 'danger'
};

export const ROBOT_STATE_LABEL: Record<RobotReportedState, string> = { D: 'Disarmed', A: 'Armed', E: 'E-stop latched' };

export const ESTOP_LABEL: Record<EstopStatus, string> = {
  clear: 'Clear',
  requested: 'E-stop requested: awaiting acknowledgement',
  acknowledged: 'E-stop acknowledged by controller',
  unreachable: 'E-stop NOT delivered: robot unreachable'
};

export function fmtAge(at: number | null, now = Date.now()): string {
  if (at === null) return 'never';
  const s = (now - at) / 1000;
  if (s < 1) return 'just now';
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

export function fmtClock(at: number): string {
  const d = new Date(at);
  return d.toLocaleTimeString(undefined, { hour12: false });
}

export function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

export function fmtDistance(cm: number | null, unit: 'cm' | 'in'): { value: string; unit: string } {
  if (cm === null) return { value: 'no echo', unit: '' };
  return unit === 'in' ? { value: (cm / 2.54).toFixed(1), unit: 'in' } : { value: String(cm), unit: 'cm' };
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

export function keyLabel(code: string): string {
  const map: Record<string, string> = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Space: 'Space',
    Equal: '=',
    Minus: '-',
    NumpadAdd: 'Num +',
    NumpadSubtract: 'Num -',
    Escape: 'Esc',
    Enter: 'Enter',
    ShiftLeft: 'L-Shift',
    ShiftRight: 'R-Shift'
  };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}
