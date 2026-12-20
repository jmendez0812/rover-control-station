/**
 * Preload bridge. Exposes a narrow, typed API as `window.rover`; the renderer
 * never sees ipcRenderer, Node, or arbitrary channels.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC } from '@shared/ipc';
import type { RoverApi } from '@shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: RoverApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  onSnapshot: (cb) => subscribe(IPC.evSnapshot, cb),
  onTelemetry: (cb) => subscribe(IPC.evTelemetry, cb),
  onLog: (cb) => subscribe(IPC.evLog, cb),
  getLog: () => ipcRenderer.invoke(IPC.getLog),

  listSerialPorts: () => ipcRenderer.invoke(IPC.listPorts),
  connect: () => ipcRenderer.invoke(IPC.connect),
  disconnect: () => ipcRenderer.invoke(IPC.disconnect),

  arm: () => ipcRenderer.invoke(IPC.arm),
  disarm: () => ipcRenderer.invoke(IPC.disarm),
  setDriveIntent: (intent) => ipcRenderer.send(IPC.intent, intent),
  stop: () => ipcRenderer.invoke(IPC.stop),
  emergencyStop: (source) => ipcRenderer.send(IPC.estop, source),
  resetEmergencyStop: (confirmation) => ipcRenderer.invoke(IPC.resetEstop, confirmation),
  setSpeed: (pct) => ipcRenderer.invoke(IPC.setSpeed, pct),
  setCollisionGuard: (enabled) => ipcRenderer.invoke(IPC.setGuard, enabled),

  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  resetSettings: () => ipcRenderer.invoke(IPC.resetSettings),

  cameraConnect: () => ipcRenderer.invoke(IPC.cameraConnect),
  cameraDisconnect: () => ipcRenderer.invoke(IPC.cameraDisconnect),
  cameraSetViewing: (viewing) => ipcRenderer.send(IPC.cameraViewing, viewing),
  onCameraFrame: (cb) => subscribe<Uint8Array>(IPC.evFrame, cb),

  exportLog: (format) => ipcRenderer.invoke(IPC.exportLog, format),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
  simInject: (fault) => ipcRenderer.invoke(IPC.simInject, fault),

  routeRecordStart: () => ipcRenderer.invoke(IPC.routeRecordStart),
  routeRecordStop: (name) => ipcRenderer.invoke(IPC.routeRecordStop, name),
  routeRecordCancel: () => ipcRenderer.invoke(IPC.routeRecordCancel),
  routeDelete: (id) => ipcRenderer.invoke(IPC.routeDelete, id),
  routeReplay: (id, confirmation) => ipcRenderer.invoke(IPC.routeReplay, id, confirmation),
  routeReplayStop: () => ipcRenderer.invoke(IPC.routeReplayStop),
  radarScan: () => ipcRenderer.invoke(IPC.radarScan)
};

contextBridge.exposeInMainWorld('rover', api);
