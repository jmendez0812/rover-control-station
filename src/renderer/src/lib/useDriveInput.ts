/**
 * Wires keyboard, pointer and gamepad to DriveInputCore while the Drive screen is
 * mounted. Leaving the screen, blurring the window or hiding the page releases
 * every input and sends zero.
 */
import { useEffect, useRef, useState } from 'react';
import type { Settings } from '@shared/settings';
import { DriveInputCore, KEEPALIVE_MS, gamepadToIntent } from './driveInput';
import { store } from './store';

export interface DriveInputState {
  pressed: string[];
  gamepad: { connected: boolean; id: string | null };
  core: DriveInputCore;
}

function isEditable(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) return !['checkbox', 'radio', 'range', 'button'].includes(t.type);
  return false;
}

export function useDriveInput(settings: Settings['drive'], enabled: boolean): DriveInputState {
  const coreRef = useRef<DriveInputCore | null>(null);
  if (!coreRef.current) coreRef.current = new DriveInputCore(settings.keyBindings, (m) => window.rover.setDriveIntent(m));
  const core = coreRef.current;
  const [pressed, setPressed] = useState<string[]>([]);
  const [pad, setPad] = useState<{ connected: boolean; id: string | null }>({ connected: false, id: null });

  // Settings arrive as a fresh object with every snapshot (~20/s while driving).
  // Handlers read them through a ref so the listeners are NOT torn down and
  // re-attached on each snapshot; re-attaching would release held keys and stop the robot.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => core.setBindings(settings.keyBindings), [core, settings.keyBindings]);

  // Keyboard
  useEffect(() => {
    if (!enabled || !settings.keyboardEnabled) return;
    const sync = () => setPressed([...core.pressed]);

    const down = (e: KeyboardEvent) => {
      if (store.capturingKeys || isEditable(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
      const b = settingsRef.current.keyBindings;
      if (core.directionFor(e.code)) {
        e.preventDefault();
        if (e.repeat || core.pressed.has(e.code)) return; // auto-repeat never adds commands
        core.pressed.add(e.code);
        core.update();
        sync();
      } else if (b.stop.includes(e.code)) {
        e.preventDefault();
        core.releaseAll();
        sync();
        void window.rover.stop();
      } else if (b.speedUp.includes(e.code) || b.speedDown.includes(e.code)) {
        e.preventDefault();
        const cur = store.snapshot?.drive.speedPct ?? settingsRef.current.defaultSpeedPct;
        void window.rover.setSpeed(cur + (b.speedUp.includes(e.code) ? 5 : -5));
      }
    };
    const up = (e: KeyboardEvent) => {
      if (core.pressed.delete(e.code)) {
        core.update();
        sync();
      }
    };
    const release = () => {
      core.releaseAll();
      sync();
    };
    const vis = () => {
      if (document.hidden) release();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', vis);
      release();
    };
  }, [core, enabled, settings.keyboardEnabled]);

  // Keep-alive for held inputs
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => core.update(), KEEPALIVE_MS);
    return () => {
      clearInterval(id);
      core.releaseAll();
    };
  }, [core, enabled]);

  // Gamepad (polled; the Gamepad API has no input events)
  const gp = settings.gamepad;
  useEffect(() => {
    if (!enabled || !gp.enabled) {
      setPad({ connected: false, id: null });
      return;
    }
    let raf = 0;
    let lastId: string | null = null;
    let estopHeld = false;
    const poll = () => {
      const pads = navigator.getGamepads?.() ?? [];
      const p = pads.find((x) => x && x.connected) ?? null;
      const id = p?.id ?? null;
      if (id !== lastId) {
        lastId = id;
        setPad({ connected: !!p, id });
        if (!p) {
          core.gamepad = { throttle: 0, turn: 0 };
          core.update();
        }
      }
      if (p) {
        core.gamepad = gamepadToIntent(
          p.axes,
          p.buttons.map((b) => b.value),
          settingsRef.current.gamepad
        );
        core.update();
        const btn = p.buttons[gp.emergencyStopButton];
        if (btn?.pressed && !estopHeld) window.rover.emergencyStop('gamepad');
        estopHeld = !!btn?.pressed;
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => {
      cancelAnimationFrame(raf);
      core.gamepad = { throttle: 0, turn: 0 };
      core.update();
    };
  }, [core, enabled, gp.enabled, gp.throttleAxis, gp.turnAxis, gp.invertThrottle, gp.deadZone, gp.expo, gp.emergencyStopButton, gp.throttleMode]);

  return { pressed, gamepad: pad, core };
}
