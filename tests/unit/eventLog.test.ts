import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventLog } from '../../src/main/logging/eventLog';

afterEach(() => vi.useRealTimers());

describe('EventLog', () => {
  it('is bounded', () => {
    const log = new EventLog({ capacity: 10 });
    for (let i = 0; i < 25; i++) log.info('system', `m${i}`);
    const e = log.entries();
    expect(e).toHaveLength(10);
    expect(e[0].message).toBe('m15');
  });

  it('throttles repeated messages', () => {
    vi.useFakeTimers();
    const log = new EventLog();
    for (let i = 0; i < 50; i++) log.logThrottled('k', 1000, 'WARNING', 'protocol', 'bad');
    expect(log.entries()).toHaveLength(1);
    vi.advanceTimersByTime(1001);
    log.logThrottled('k', 1000, 'WARNING', 'protocol', 'bad');
    expect(log.entries()).toHaveLength(2);
  });

  it('never stores secret-looking fields', () => {
    const log = new EventLog();
    log.info('config', 'x', { wifiPassword: 'hunter2', apiToken: 'abc', port: 'COM5' });
    expect(log.entries()[0].data).toEqual({ wifiPassword: '[redacted]', apiToken: '[redacted]', port: 'COM5' });
  });

  it('escapes CSV correctly', () => {
    const log = new EventLog();
    log.warn('protocol', 'quote " and, comma');
    const csv = log.toCSV().split('\n');
    expect(csv[0]).toBe('id,timestamp,level,category,message,data');
    expect(csv[1]).toContain('"quote "" and, comma"');
  });

  it('writes INFO+ to disk and rotates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rover-log-'));
    try {
      const log = new EventLog({ dir, maxFileBytes: 400, maxFiles: 3 });
      log.debug('system', 'debug is memory-only');
      for (let i = 0; i < 20; i++) log.info('system', `entry ${i} ${'x'.repeat(20)}`);
      const files = fs.readdirSync(dir).sort();
      expect(files).toContain('events.jsonl');
      expect(files).toContain('events.1.jsonl');
      expect(files.length).toBeLessThanOrEqual(3);
      const all = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
      expect(all).not.toContain('debug is memory-only');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
