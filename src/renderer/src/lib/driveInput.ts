/**
 * Operator input → drive intent. One instance, owned by the Drive screen.
 *
 * Sources are arbitrated (pointer > keyboard > gamepad) rather than summed, so
 * two devices can never add up to more than either one alone. A non-zero intent
 * is re-sent every 100 ms; main zeroes it if refreshes stop for 300 ms, so a
 * crashed or frozen UI cannot keep the robot moving.
 */
import { isZeroIntent, resolveKeys, shapeAxis, ZERO_INTENT, type DriveIntent } from '@shared/drive';
import type { DriveIntentMessage, InputSource } from '@shared/types';
import type { Settings } from '@shared/settings';

export const KEEPALIVE_MS = 100;

export interface PadMapping {
  throttleMode: 'stick' | 'triggers';
  throttleAxis: number;
  turnAxis: number;
  invertThrottle: boolean;
  deadZone: number;
  expo: number;
}

/** Standard-mapping trigger buttons (W3C Gamepad API): LT = 6, RT = 7, values 0…1. */
const LT = 6;
const RT = 7;

/**
 * Gamepad → drive intent. 'triggers' mode: right trigger forward, left trigger
 * reverse (pressure-sensitive, like a racing game), steering on the turn axis.
 * Pressing both triggers cancels out, like opposing keys.
 */
export function gamepadToIntent(axes: readonly number[], buttons: readonly number[], m: PadMapping): DriveIntent {
  const turn = shapeAxis(axes[m.turnAxis] ?? 0, m.deadZone, m.expo);
  let throttle: number;
  if (m.throttleMode === 'triggers') {
    const fwd = shapeAxis(buttons[RT] ?? 0, m.deadZone / 2, m.expo);
    const rev = shapeAxis(buttons[LT] ?? 0, m.deadZone / 2, m.expo);
    throttle = fwd - rev;
  } else {
    const raw = axes[m.throttleAxis] ?? 0;
    throttle = shapeAxis(m.invertThrottle ? -raw : raw, m.deadZone, m.expo);
  }
  return { throttle: Math.round(throttle * 100) / 100, turn: Math.round(turn * 100) / 100 };
}

type Bindings = Settings['drive']['keyBindings'];
type Direction = 'forward' | 'backward' | 'left' | 'right';
const DIRECTIONS: Direction[] = ['forward', 'backward', 'left', 'right'];

export class DriveInputCore {
  readonly pressed = new Set<string>();
  pointer: DriveIntent = { ...ZERO_INTENT };
  gamepad: DriveIntent = { ...ZERO_INTENT };
  private last: DriveIntentMessage = { throttle: 0, turn: 0, source: 'keyboard' };
  private lastSentAt = 0;

  constructor(
    private bindings: Bindings,
    private readonly send: (m: DriveIntentMessage) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  setBindings(b: Bindings): void {
    this.bindings = b;
  }

  directionFor(code: string): Direction | null {
    for (const d of DIRECTIONS) if (this.bindings[d].includes(code)) return d;
    return null;
  }

  keyboardIntent(): DriveIntent {
    const held = (d: Direction) => this.bindings[d].some((c) => this.pressed.has(c));
    return resolveKeys({ forward: held('forward'), backward: held('backward'), left: held('left'), right: held('right') });
  }

  current(): DriveIntentMessage {
    const candidates: Array<[InputSource, DriveIntent]> = [
      ['pointer', this.pointer],
      ['keyboard', this.keyboardIntent()],
      ['gamepad', this.gamepad]
    ];
    for (const [source, i] of candidates) if (!isZeroIntent(i)) return { ...i, source };
    return { throttle: 0, turn: 0, source: this.last.source };
  }

  /** Send on change; keep a non-zero intent alive. Call on every input event and on a timer. */
  update(force = false): void {
    const next = this.current();
    const changed = next.throttle !== this.last.throttle || next.turn !== this.last.turn || next.source !== this.last.source;
    const due = !isZeroIntent(next) && this.now() - this.lastSentAt >= KEEPALIVE_MS;
    if (changed || due || force) {
      this.send(next);
      this.last = next;
      this.lastSentAt = this.now();
    }
  }

  /** Releases every source and sends a zero intent (blur, unmount, disable). */
  releaseAll(): void {
    this.pressed.clear();
    this.pointer = { ...ZERO_INTENT };
    this.gamepad = { ...ZERO_INTENT };
    this.update(true);
  }
}
