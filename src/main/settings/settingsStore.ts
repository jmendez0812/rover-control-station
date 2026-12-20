/**
 * Settings persistence. Loads section by section so one corrupt section does not
 * wipe the rest; unreadable files are preserved as *.corrupt-<ts>.json for
 * inspection. Writes are atomic (temp file + rename).
 */
import fs from 'node:fs';
import path from 'node:path';
import { SECTION_SCHEMAS, SETTINGS_SECTIONS, SettingsSchema, defaultSettings, type Settings, type SettingsPatch } from '@shared/settings';
import type { Result } from '@shared/types';

export interface LoadOutcome {
  settings: Settings;
  /** Human-readable notice if anything had to be reset; null if the file was clean. */
  notice: string | null;
}

export function loadSettings(file: string): LoadOutcome {
  if (!fs.existsSync(file)) return { settings: defaultSettings(), notice: null };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const backup = preserveCorrupt(file);
    return {
      settings: defaultSettings(),
      notice: `Settings file was unreadable (${(err as Error).message}). Safe defaults restored${backup ? `; the old file was kept as ${path.basename(backup)}` : ''}.`
    };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    preserveCorrupt(file);
    return { settings: defaultSettings(), notice: 'Settings file had an unexpected format. Safe defaults restored.' };
  }
  const obj = raw as Record<string, unknown>;
  const defaults = defaultSettings();
  const reset: string[] = [];
  const result: Record<string, unknown> = { schemaVersion: 1 };
  for (const section of SETTINGS_SECTIONS) {
    const parsed = SECTION_SCHEMAS[section].safeParse(obj[section] ?? {});
    if (parsed.success) result[section] = parsed.data;
    else {
      result[section] = defaults[section];
      reset.push(section);
    }
  }
  const settings = SettingsSchema.parse(result);
  if (reset.length) {
    preserveCorrupt(file);
    return { settings, notice: `Invalid values found in: ${reset.join(', ')}. Those sections were reset to safe defaults.` };
  }
  return { settings, notice: null };
}

function preserveCorrupt(file: string): string | null {
  try {
    const backup = file.replace(/\.json$/, '') + `.corrupt-${Date.now()}.json`;
    fs.copyFileSync(file, backup);
    return backup;
  } catch {
    return null;
  }
}

export function saveSettings(file: string, settings: Settings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Merge a renderer patch into current settings and validate the result. Unknown sections/keys are rejected. */
export function applyPatch(current: Settings, patch: unknown): Result<Settings> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return { ok: false, error: 'Invalid settings patch.' };
  const next: Record<string, unknown> = { ...current };
  for (const [section, value] of Object.entries(patch as SettingsPatch)) {
    if (!(SETTINGS_SECTIONS as string[]).includes(section)) return { ok: false, error: `Unknown settings section "${section}".` };
    if (typeof value !== 'object' || value === null) return { ok: false, error: `Invalid value for "${section}".` };
    const schema = SECTION_SCHEMAS[section as keyof typeof SECTION_SCHEMAS];
    const merged = { ...(current[section as keyof typeof SECTION_SCHEMAS] as object), ...value };
    const res = schema.strict().safeParse(merged);
    if (!res.success) {
      const issue = res.error.issues[0];
      return { ok: false, error: `${section}.${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid'}` };
    }
    next[section] = res.data;
  }
  const full = SettingsSchema.safeParse(next);
  if (!full.success) return { ok: false, error: 'Settings failed validation.' };
  // Cross-field rule: the default speed can never exceed the ceiling.
  if (full.data.drive.defaultSpeedPct > full.data.drive.maxSpeedPct) {
    full.data.drive.defaultSpeedPct = full.data.drive.maxSpeedPct;
  }
  full.data.drive.speedPresets = full.data.drive.speedPresets.map((p) => Math.min(p, full.data.drive.maxSpeedPct));
  return { ok: true, value: full.data };
}
