/**
 * UI smoke run (developer tooling). Active only when ROVER_SMOKE_DIR is set:
 * drives the real app against the simulator, captures every screen as PNG and
 * records renderer console errors to report.json, then quits.
 *
 *   npm run smoke            (see scripts/smoke.mjs)
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { AppController } from './appController';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSmoke(win: BrowserWindow, controller: AppController, outDir: string): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  const consoleErrors: string[] = [];
  win.webContents.on('console-message', (...args: unknown[]) => {
    const ev = args[0] as { level?: string; message?: string };
    const legacyLevel = args[1] as number | undefined;
    const msg = ev?.message ?? (args[2] as string | undefined) ?? '';
    if (ev?.level === 'error' || legacyLevel === 3) consoleErrors.push(msg);
  });
  const steps: string[] = [];
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  const shot = async (name: string) => {
    await wait(350);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
    steps.push(name);
  };
  const nav = (n: number) =>
    win.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit${n}', ctrlKey: true, bubbles: true }))`);
  const drive = async (throttle: number, turn: number, ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      controller.setDriveIntent({ throttle, turn, source: 'keyboard' });
      await wait(100);
    }
  };

  try {
    await wait(1200);
    await shot('01-dashboard-disconnected');
    await nav(7);
    await shot('02-settings-connection');

    controller.updateSettings({ connection: { method: 'simulator' }, camera: { source: 'simulated' } });
    const c = await controller.connect();
    if (!c.ok) throw new Error(`connect failed: ${c.error}`);
    await wait(800);
    controller.cameraConnect();
    await nav(1);
    await wait(1200);
    await shot('03-dashboard-sim-connected');

    await nav(2);
    await wait(500);
    await shot('04-drive-disarmed');
    const armed = await controller.drive.arm();
    if (!armed.ok) throw new Error(`arm failed: ${armed.error}`);

    // End-to-end keyboard check through the real renderer: hold W, motion must be
    // continuous; release W, motion must stop promptly.
    win.focus();
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W' });
    let interruptions = 0;
    let movingSamples = 0;
    for (let t = 0; t < 1600; t += 100) {
      await wait(100);
      const cmd = controller.drive.status.commanded;
      if (t >= 300) {
        if (cmd.left === 0 && cmd.right === 0) interruptions++;
        else movingSamples++;
      }
    }
    await shot('05-drive-armed-moving');
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'W' });
    await wait(150);
    const afterRelease = controller.drive.status.commanded;
    checks.push({ name: 'keyboard hold gives continuous motion', ok: movingSamples > 0 && interruptions === 0, detail: `${movingSamples} moving samples, ${interruptions} interruptions` });
    checks.push({ name: 'key release stops within 150 ms', ok: afterRelease.left === 0 && afterRelease.right === 0, detail: JSON.stringify(afterRelease) });
    await drive(0, 0, 200);

    await nav(3);
    await shot('06-camera');
    await nav(4);
    await drive(1, -0.5, 1500);
    await wait(1500);
    await shot('07-telemetry');
    await nav(5);
    await shot('08-autonomy');
    await nav(6);
    await shot('09-diagnostics');

    // Global e-stop hotkey from a non-drive screen, through the real renderer.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await wait(500);
    checks.push({ name: 'Space triggers e-stop from Diagnostics screen', ok: controller.drive.status.estop === 'acknowledged', detail: controller.drive.status.estop });
    await nav(2);
    await shot('10-drive-estop-latched');
    // Held drive keys must not move the robot while latched.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W' });
    await wait(400);
    const latchedCmd = controller.drive.status.commanded;
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'W' });
    checks.push({ name: 'drive keys ignored while e-stop latched', ok: latchedCmd.left === 0 && latchedCmd.right === 0, detail: JSON.stringify(latchedCmd) });

    // Reset procedure through the real UI: open dialog, tick the box, press-and-hold
    // with real mouse events while telemetry keeps the UI re-rendering.
    await wait(400);
    await win.webContents.executeJavaScript(`document.querySelector('button.estop.latched')?.click()`);
    await wait(300);
    await win.webContents.executeJavaScript(`document.querySelector('.dialog input[type=checkbox]')?.click()`);
    await wait(300);
    const rect = (await win.webContents.executeJavaScript(
      `(() => { const b = document.querySelector('.dialog .hold-btn'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), disabled: b.disabled }; })()`
    )) as { x: number; y: number; disabled: boolean } | null;
    if (rect && !rect.disabled) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await wait(2200);
      win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await wait(600);
    }
    await shot('10b-after-estop-reset');
    checks.push({ name: 'hold-to-reset clears the e-stop', ok: controller.drive.status.estop === 'clear', detail: rect ? `estop=${controller.drive.status.estop}` : 'reset button not found' });

    win.setSize(1120, 700);
    await wait(500);
    await nav(1);
    await shot('11-dashboard-min-window');
    await nav(2);
    await shot('12-drive-min-window');

    await controller.updateSettings({ display: { theme: 'light' } });
    win.setSize(1480, 920);
    await nav(1);
    await wait(400);
    await shot('13-dashboard-light');
    await controller.updateSettings({ display: { theme: 'dark' } });
  } catch (err) {
    consoleErrors.push(`SMOKE FAILURE: ${(err as Error).message}`);
  }

  const snap = controller.snapshot();
  fs.writeFileSync(
    path.join(outDir, 'report.json'),
    JSON.stringify(
      {
        steps,
        checks,
        consoleErrors: [...consoleErrors, ...checks.filter((c) => !c.ok).map((c) => `CHECK FAILED: ${c.name} (${c.detail})`)],
        final: { connection: snap.connection.phase, estop: snap.drive.estop, camera: snap.camera.phase, frames: snap.camera.frameCount },
        log: controller.log.entries().filter((e) => e.level !== 'DEBUG').map((e) => `${e.level} ${e.message}`)
      },
      null,
      2
    )
  );
  app.quit();
}
