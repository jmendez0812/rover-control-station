import fs from 'node:fs';
import path from 'node:path';
import { Emitter } from '@shared/emitter';
import type { LogCategory, LogEvent, LogLevel } from '@shared/types';

const LEVEL_RANK: Record<LogLevel, number> = { DEBUG: 0, INFO: 1, WARNING: 2, ERROR: 3, CRITICAL: 4 };
const SECRET_KEY = /pass|secret|token|key|auth/i;

export interface EventLogOptions {
  capacity?: number;
  /** Directory for rotating JSONL files; omit for memory-only (tests). */
  dir?: string;
  maxFileBytes?: number;
  maxFiles?: number;
  /** Minimum level written to disk. DEBUG stays in memory only. */
  fileLevel?: LogLevel;
}

/**
 * Bounded in-memory ring + rotating JSONL file. High-frequency control traffic is
 * never logged per-message; callers log state changes and failures only.
 */
export class EventLog extends Emitter<{ event: (e: LogEvent) => void }> {
  private ring: LogEvent[] = [];
  private nextId = 1;
  private readonly capacity: number;
  private readonly dir?: string;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;
  private readonly fileLevel: LogLevel;
  private filePath: string | null = null;
  private fileBytes = 0;
  /** Suppresses repeats of the same message within a window. */
  private lastByKey = new Map<string, number>();

  constructor(opts: EventLogOptions = {}) {
    super();
    this.capacity = opts.capacity ?? 1000;
    this.dir = opts.dir;
    this.maxFileBytes = opts.maxFileBytes ?? 2 * 1024 * 1024;
    this.maxFiles = opts.maxFiles ?? 5;
    this.fileLevel = opts.fileLevel ?? 'INFO';
    if (this.dir) this.openFile();
  }

  get currentFile(): string | null {
    return this.filePath;
  }

  log(level: LogLevel, category: LogCategory, message: string, data?: LogEvent['data']): LogEvent {
    const e: LogEvent = { id: this.nextId++, at: Date.now(), level, category, message, data: data ? scrub(data) : undefined };
    this.ring.push(e);
    if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity);
    if (this.filePath && LEVEL_RANK[level] >= LEVEL_RANK[this.fileLevel]) this.writeFile(e);
    this.emit('event', e);
    return e;
  }

  /** Log at most once per `windowMs` for a given key (e.g. repeated malformed frames). */
  logThrottled(key: string, windowMs: number, level: LogLevel, category: LogCategory, message: string, data?: LogEvent['data']): void {
    const now = Date.now();
    const last = this.lastByKey.get(key) ?? -Infinity;
    if (now - last < windowMs) return;
    this.lastByKey.set(key, now);
    this.log(level, category, message, data);
  }

  debug(c: LogCategory, m: string, d?: LogEvent['data']) {
    return this.log('DEBUG', c, m, d);
  }
  info(c: LogCategory, m: string, d?: LogEvent['data']) {
    return this.log('INFO', c, m, d);
  }
  warn(c: LogCategory, m: string, d?: LogEvent['data']) {
    return this.log('WARNING', c, m, d);
  }
  error(c: LogCategory, m: string, d?: LogEvent['data']) {
    return this.log('ERROR', c, m, d);
  }
  critical(c: LogCategory, m: string, d?: LogEvent['data']) {
    return this.log('CRITICAL', c, m, d);
  }

  entries(): LogEvent[] {
    return [...this.ring];
  }

  toJSON(): string {
    return JSON.stringify(this.ring, null, 2);
  }

  toCSV(): string {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = ['id,timestamp,level,category,message,data'];
    for (const e of this.ring) {
      rows.push([e.id, new Date(e.at).toISOString(), e.level, e.category, esc(e.message), esc(e.data ? JSON.stringify(e.data) : '')].join(','));
    }
    return rows.join('\n');
  }

  // ------------------------------------------------------------------ files
  private openFile(): void {
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.filePath = path.join(this.dir, 'events.jsonl');
      this.fileBytes = fs.existsSync(this.filePath) ? fs.statSync(this.filePath).size : 0;
    } catch (err) {
      this.filePath = null;
      // Memory logging continues; record why the file sink is unavailable.
      this.ring.push({ id: this.nextId++, at: Date.now(), level: 'ERROR', category: 'system', message: `Log file unavailable: ${(err as Error).message}` });
    }
  }

  private writeFile(e: LogEvent): void {
    if (!this.filePath) return;
    const line = JSON.stringify(e) + '\n';
    try {
      if (this.fileBytes + line.length > this.maxFileBytes) this.rotate();
      fs.appendFileSync(this.filePath, line);
      this.fileBytes += line.length;
    } catch (err) {
      const msg = (err as Error).message;
      this.filePath = null;
      this.ring.push({ id: this.nextId++, at: Date.now(), level: 'ERROR', category: 'system', message: `Log file write failed, disk logging disabled: ${msg}` });
    }
  }

  private rotate(): void {
    if (!this.dir || !this.filePath) return;
    for (let i = this.maxFiles - 1; i >= 1; i--) {
      const src = path.join(this.dir, i === 1 ? 'events.jsonl' : `events.${i - 1}.jsonl`);
      const dst = path.join(this.dir, `events.${i}.jsonl`);
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    }
    this.fileBytes = 0;
  }
}

function scrub(data: NonNullable<LogEvent['data']>): NonNullable<LogEvent['data']> {
  const out: NonNullable<LogEvent['data']> = {};
  for (const [k, v] of Object.entries(data)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : v;
  return out;
}
