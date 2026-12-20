import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, validateCameraUrl } from '@shared/settings';
import { applyPatch, loadSettings, saveSettings } from '../../src/main/settings/settingsStore';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rover-settings-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('defaults', () => {
  it('are conservative', () => {
    const s = defaultSettings();
    expect(s.drive.defaultSpeedPct).toBeLessThanOrEqual(30);
    expect(s.drive.maxSpeedPct).toBeLessThanOrEqual(50);
    expect(s.drive.stopOnFocusLoss).toBe(true);
    expect(s.safety.collisionGuardEnabled).toBe(false);
    expect(s.connection.method).toBe('serial');
    expect(s.camera.url).toBe('');
  });
});

describe('loadSettings', () => {
  it('returns defaults when no file exists', () => {
    const r = loadSettings(path.join(dir, 'none.json'));
    expect(r.notice).toBeNull();
    expect(r.settings).toEqual(defaultSettings());
  });

  it('restores defaults and keeps a backup when the file is corrupt', () => {
    const f = path.join(dir, 'settings.json');
    fs.writeFileSync(f, '{ not json');
    const r = loadSettings(f);
    expect(r.settings).toEqual(defaultSettings());
    expect(r.notice).toMatch(/unreadable/);
    expect(fs.readdirSync(dir).some((n) => n.includes('.corrupt-'))).toBe(true);
  });

  it('resets only the invalid section', () => {
    const f = path.join(dir, 'settings.json');
    const s = defaultSettings();
    s.drive.maxSpeedPct = 42;
    fs.writeFileSync(f, JSON.stringify({ ...s, safety: { commandTimeoutMs: 999999 } }));
    const r = loadSettings(f);
    expect(r.settings.drive.maxSpeedPct).toBe(42);
    expect(r.settings.safety).toEqual(defaultSettings().safety);
    expect(r.notice).toMatch(/safety/);
  });

  it('round-trips through saveSettings', () => {
    const f = path.join(dir, 'settings.json');
    const s = defaultSettings();
    s.camera.url = 'http://192.168.4.1:81/stream';
    saveSettings(f, s);
    expect(loadSettings(f).settings).toEqual(s);
  });
});

describe('applyPatch', () => {
  it('rejects unknown sections and keys', () => {
    expect(applyPatch(defaultSettings(), { bogus: {} }).ok).toBe(false);
    expect(applyPatch(defaultSettings(), { drive: { turbo: true } }).ok).toBe(false);
  });

  it('rejects out-of-range safety values', () => {
    expect(applyPatch(defaultSettings(), { safety: { commandTimeoutMs: 0 } }).ok).toBe(false);
    expect(applyPatch(defaultSettings(), { safety: { commandTimeoutMs: 5000 } }).ok).toBe(false);
    expect(applyPatch(defaultSettings(), { drive: { maxSpeedPct: 150 } }).ok).toBe(false);
  });

  it('clamps the default speed and presets to a lowered ceiling', () => {
    const r = applyPatch(defaultSettings(), { drive: { maxSpeedPct: 20 } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.drive.defaultSpeedPct).toBe(20);
      expect(Math.max(...r.value.drive.speedPresets)).toBe(20);
    }
  });

  it('rejects non-object patches', () => {
    expect(applyPatch(defaultSettings(), null).ok).toBe(false);
    expect(applyPatch(defaultSettings(), 'x').ok).toBe(false);
  });
});

describe('validateCameraUrl', () => {
  it.each([
    ['', false],
    ['192.168.4.1', false],
    ['file:///c:/x.jpg', false],
    ['javascript:alert(1)', false],
    ['http://user:pw@192.168.4.1/stream', false],
    ['http://192.168.4.1:81/stream', true],
    ['https://cam.local/capture', true]
  ])('%s → %s', (url, ok) => {
    expect(validateCameraUrl(url).ok).toBe(ok);
  });
});
