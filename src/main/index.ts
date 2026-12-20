/**
 * Electron entry point: window creation, security hardening, lifecycle and
 * safety hooks (focus loss, renderer crash, suspend, shutdown).
 */
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, powerMonitor, session, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppController } from './appController';
import { registerIpc } from './ipc';
import { IPC } from '@shared/ipc';

let mainWindow: BrowserWindow | null = null;
let controller: AppController | null = null;
let quitting = false;

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;

// Developer UI smoke run (src/main/smoke.ts). Uses a throwaway profile so it never touches real settings.
const SMOKE_DIR = !app.isPackaged ? process.env.ROVER_SMOKE_DIR : undefined;
if (SMOKE_DIR) app.setPath('userData', path.join(SMOKE_DIR, 'profile'));

// One instance only: two instances would fight over the same COM port.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  void app.whenReady().then(start);
}

function hardenSession(): void {
  // Deny every permission (camera/mic/geolocation/notifications…) except element
  // fullscreen, which the camera view uses.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'fullscreen'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'fullscreen');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    show: false,
    backgroundColor: '#0a0c0f',
    title: 'Rover Control Station',
    icon: path.join(__dirname, '../../resources/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      backgroundThrottling: false // keep input/heartbeat timers accurate when partially occluded
    }
  });

  win.once('ready-to-show', () => win.show());

  const wc = win.webContents;
  const allowedOrigin = isDev ? new URL(process.env.ELECTRON_RENDERER_URL as string).origin : 'file://';
  wc.on('will-navigate', (e, url) => {
    if (!url.startsWith(allowedOrigin)) e.preventDefault();
  });
  wc.on('will-redirect', (e, url) => {
    if (!url.startsWith(allowedOrigin)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    // Only well-formed https links open externally (e.g. documentation); everything else is refused.
    try {
      if (new URL(url).protocol === 'https:') void shell.openExternal(url);
    } catch {
      controller?.log.warn('system', 'Blocked a malformed window.open request.');
    }
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());

  // Safety hooks: any loss of operator attention stops motion.
  win.on('blur', () => controller?.drive.onFocusLost('window lost focus'));
  win.on('minimize', () => controller?.drive.onFocusLost('window minimised', true));
  win.on('hide', () => controller?.drive.onFocusLost('window hidden', true));
  wc.on('render-process-gone', (_e, details) => {
    controller?.drive.onFocusLost(`UI process gone (${details.reason})`, true);
    controller?.log.critical('system', `UI process terminated (${details.reason}). Motion stopped. Reloading UI.`);
    if (!quitting) wc.reload();
  });
  win.on('unresponsive', () => {
    controller?.drive.onFocusLost('UI unresponsive', true);
    controller?.log.error('system', 'UI became unresponsive; motion stopped.');
  });

  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL as string);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  return win;
}

async function start(): Promise<void> {
  Menu.setApplicationMenu(null);
  hardenSession();

  controller = new AppController({
    userDataDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    encodeJpeg: (bgra, width, height) => nativeImage.createFromBitmap(bgra, { width, height }).toJPEG(72),
    saveFile: async (defaultName, content, filters) => {
      const opts = { defaultPath: path.join(app.getPath('documents'), defaultName), filters };
      const res = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) return { ok: false, error: 'Export cancelled.' };
      await fs.writeFile(res.filePath, content, 'utf8');
      return { ok: true, value: res.filePath };
    },
    copyText: (text) => clipboard.writeText(text)
  });

  const send = (channel: string, payload: unknown) => {
    const wc = mainWindow?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  };
  controller.on('snapshot', (s) => send(IPC.evSnapshot, s));
  controller.on('telemetry', (t) => send(IPC.evTelemetry, t));
  controller.on('log', (e) => send(IPC.evLog, e));
  controller.on('cameraFrame', (jpeg) => send(IPC.evFrame, jpeg));

  registerIpc(controller, () => mainWindow?.webContents ?? null);

  powerMonitor.on('suspend', () => {
    controller?.drive.onFocusLost('system suspend', true);
    void controller?.disconnect();
  });
  powerMonitor.on('lock-screen', () => controller?.drive.onFocusLost('screen locked', true));

  mainWindow = createWindow();
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (SMOKE_DIR) {
    const win = mainWindow;
    const ctl = controller;
    win.once('ready-to-show', () => void import('./smoke').then((m) => m.runSmoke(win, ctl, SMOKE_DIR)));
  }
}

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (e) => {
  if (quitting || !controller) return;
  // Stop and disarm the robot, close the port, then quit for real.
  e.preventDefault();
  quitting = true;
  const c = controller;
  const timeout = new Promise<void>((r) => setTimeout(r, 2000));
  void Promise.race([c.dispose(), timeout]).finally(() => {
    controller = null;
    app.quit();
  });
});
