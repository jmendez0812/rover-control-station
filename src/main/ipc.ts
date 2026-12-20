/**
 * IPC handlers. Every payload from the renderer is validated here before it
 * reaches application logic, and only our own window may call in.
 */
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { z } from 'zod';
import { IPC } from '@shared/ipc';
import type { Result } from '@shared/types';
import type { AppController } from './appController';

const IntentSchema = z.object({
  throttle: z.number().finite().min(-1).max(1),
  turn: z.number().finite().min(-1).max(1),
  source: z.enum(['keyboard', 'gamepad', 'pointer'])
});

const SimFaultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dropTelemetry'), enabled: z.boolean() }),
  z.object({ kind: z.literal('latency'), ms: z.number().int().min(0).max(2000) }),
  z.object({ kind: z.literal('malformedBurst') }),
  z.object({ kind: z.literal('unplug') }),
  z.object({ kind: z.literal('reboot') }),
  z.object({ kind: z.literal('freezeFirmware'), enabled: z.boolean() }),
  z.object({ kind: z.literal('batteryV'), volts: z.number().min(0).max(15) })
]);

const bad = (error: string): Result<never> => ({ ok: false, error });

export function registerIpc(app: AppController, getWebContents: () => WebContents | null): () => void {
  const trusted = (e: IpcMainInvokeEvent | IpcMainEvent): boolean => {
    const wc = getWebContents();
    return !!wc && e.sender === wc && e.senderFrame === wc.mainFrame;
  };

  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!trusted(e)) return bad('Untrusted sender');
      try {
        return await fn(...args);
      } catch (err) {
        app.log.error('system', `IPC ${channel} failed: ${(err as Error).message}`);
        return bad((err as Error).message);
      }
    });
  };
  const on = (channel: string, fn: (...args: unknown[]) => void) => {
    ipcMain.on(channel, (e, ...args) => {
      if (!trusted(e)) return;
      try {
        fn(...args);
      } catch (err) {
        app.log.error('system', `IPC ${channel} failed: ${(err as Error).message}`);
      }
    });
  };

  handle(IPC.getSnapshot, () => app.snapshot());
  handle(IPC.getLog, () => app.log.entries());
  handle(IPC.listPorts, () => app.listPorts());
  handle(IPC.connect, () => app.connect());
  handle(IPC.disconnect, () => app.disconnect());
  handle(IPC.arm, () => app.drive.arm());
  handle(IPC.disarm, () => app.drive.disarm());
  handle(IPC.stop, () => app.drive.stop());
  handle(IPC.resetEstop, (c) => (typeof c === 'string' ? app.drive.resetEstop(c) : bad('Invalid confirmation')));
  handle(IPC.setSpeed, (p) => (typeof p === 'number' ? app.drive.setSpeed(p) : bad('Invalid speed')));
  handle(IPC.setGuard, (v) => (typeof v === 'boolean' ? app.setCollisionGuard(v) : bad('Invalid value')));
  handle(IPC.updateSettings, (patch) => app.updateSettings(patch as never));
  handle(IPC.resetSettings, () => app.resetSettings());
  handle(IPC.cameraConnect, () => app.cameraConnect());
  handle(IPC.cameraDisconnect, () => {
    app.stopCamera();
    return { ok: true, value: undefined };
  });
  handle(IPC.exportLog, (f) => (f === 'json' || f === 'csv' ? app.exportLog(f) : bad('Invalid format')));
  handle(IPC.copyText, (t) => (typeof t === 'string' ? app.copyText(t) : bad('Invalid text')));
  handle(IPC.simInject, (f) => {
    const p = SimFaultSchema.safeParse(f);
    return p.success ? app.simInject(p.data) : bad('Invalid fault');
  });

  const isRouteId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);
  handle(IPC.routeRecordStart, () => app.routeRecordStart());
  handle(IPC.routeRecordStop, (name) => app.routeRecordStop(typeof name === 'string' ? name.slice(0, 60) : ''));
  handle(IPC.routeRecordCancel, () => app.routeRecordCancel());
  handle(IPC.routeDelete, (id) => (isRouteId(id) ? app.routeDelete(id) : bad('Invalid route')));
  handle(IPC.routeReplay, (id, c) => (isRouteId(id) && typeof c === 'string' ? app.routeReplay(id, c) : bad('Invalid request')));
  handle(IPC.routeReplayStop, () => app.routeReplayStop());
  handle(IPC.radarScan, () => app.radarScan());

  on(IPC.intent, (i) => {
    const p = IntentSchema.safeParse(i);
    if (p.success) app.setDriveIntent(p.data);
    else app.drive.setIntent({ throttle: 0, turn: 0 }, 'pointer'); // malformed input → neutral
  });
  // E-stop is accepted with any payload: refusing a malformed e-stop would be the wrong failure mode.
  on(IPC.estop, (source) => app.drive.emergencyStop(typeof source === 'string' ? source.slice(0, 32) : 'ui'));
  on(IPC.cameraViewing, (v) => app.setCameraViewing(v === true));

  return () => {
    for (const ch of Object.values(IPC)) {
      ipcMain.removeHandler(ch);
      ipcMain.removeAllListeners(ch);
    }
  };
}
