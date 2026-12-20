import { describe, expect, it } from 'vitest';
import { DriveInputCore, KEEPALIVE_MS } from '../../src/renderer/src/lib/driveInput';
import { defaultSettings } from '@shared/settings';
import type { DriveIntentMessage } from '@shared/types';

function make() {
  let now = 0;
  const sent: DriveIntentMessage[] = [];
  const core = new DriveInputCore(defaultSettings().drive.keyBindings, (m) => sent.push(m), () => now);
  return { core, sent, advance: (ms: number) => (now += ms) };
}

describe('DriveInputCore', () => {
  it('sends on change and not on idle updates', () => {
    const { core, sent } = make();
    core.update();
    expect(sent).toHaveLength(0);
    core.pressed.add('KeyW');
    core.update();
    expect(sent).toEqual([{ throttle: 1, turn: 0, source: 'keyboard' }]);
  });

  it('keeps a held input alive at the keepalive interval only', () => {
    const { core, sent, advance } = make();
    core.pressed.add('KeyW');
    core.update();
    core.update();
    expect(sent).toHaveLength(1);
    advance(KEEPALIVE_MS);
    core.update();
    expect(sent).toHaveLength(2);
  });

  it('opposing keys cancel', () => {
    const { core } = make();
    core.pressed.add('KeyW');
    core.pressed.add('ArrowDown');
    expect(core.current()).toMatchObject({ throttle: 0, turn: 0 });
  });

  it('arbitrates sources instead of summing them', () => {
    const { core } = make();
    core.pressed.add('KeyW');
    core.gamepad = { throttle: 1, turn: 1 };
    core.pointer = { throttle: -1, turn: 0 };
    expect(core.current()).toEqual({ throttle: -1, turn: 0, source: 'pointer' });
    core.pointer = { throttle: 0, turn: 0 };
    expect(core.current()).toEqual({ throttle: 1, turn: 0, source: 'keyboard' });
    core.pressed.clear();
    expect(core.current()).toEqual({ throttle: 1, turn: 1, source: 'gamepad' });
  });

  it('releaseAll clears every source and always sends zero', () => {
    const { core, sent } = make();
    core.pressed.add('KeyD');
    core.gamepad = { throttle: 0.5, turn: 0 };
    core.update();
    core.releaseAll();
    expect(sent[sent.length - 1]).toMatchObject({ throttle: 0, turn: 0 });
    expect(core.pressed.size).toBe(0);
  });

  it('maps only bound keys to directions', () => {
    const { core } = make();
    expect(core.directionFor('KeyW')).toBe('forward');
    expect(core.directionFor('ArrowLeft')).toBe('left');
    expect(core.directionFor('Space')).toBeNull();
    expect(core.directionFor('KeyQ')).toBeNull();
  });
});
