/**
 * Renderer-side store. Mirrors main-process state (snapshot) and keeps bounded
 * histories for charts. The renderer holds no authority: every action goes to main.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AppSnapshot, LogEvent, TelemetrySample } from '@shared/types';

export class RingBuffer<T> {
  private buf: T[] = [];
  constructor(private readonly capacity: number) {}
  push(v: T): void {
    this.buf.push(v);
    if (this.buf.length > this.capacity) this.buf.splice(0, this.buf.length - this.capacity);
  }
  toArray(): T[] {
    return this.buf.slice();
  }
  clear(): void {
    this.buf = [];
  }
  get length(): number {
    return this.buf.length;
  }
}

type Listener = () => void;

const MAX_TELEMETRY = 6000; // 10 min at 10 Hz
const MAX_LOGS = 1000;

class Store {
  snapshot: AppSnapshot | null = null;
  latest: TelemetrySample | null = null;
  readonly telemetry = new RingBuffer<TelemetrySample>(MAX_TELEMETRY);
  readonly latency = new RingBuffer<{ at: number; ms: number }>(MAX_TELEMETRY);
  logs: LogEvent[] = [];
  telVersion = 0;
  private snapListeners = new Set<Listener>();
  private telListeners = new Set<Listener>();
  private logListeners = new Set<Listener>();
  private started = false;
  /** Incremented while the camera is displayed anywhere; main only forwards frames when > 0. */
  private cameraViewers = 0;
  /** Set while a key-binding capture is active so global hotkeys stand down. */
  capturingKeys = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    const api = window.rover;
    api.onSnapshot((s) => this.setSnapshot(s));
    api.onTelemetry((t) => this.addTelemetry(t));
    api.onLog((e) => this.addLog(e));
    void api.getSnapshot().then((s) => this.setSnapshot(s));
    void api.getLog().then((l) => {
      this.logs = l.slice(-MAX_LOGS);
      this.emit(this.logListeners);
    });
  }

  private emit(set: Set<Listener>): void {
    for (const l of set) l();
  }

  private setSnapshot(s: AppSnapshot): void {
    this.snapshot = s;
    document.documentElement.dataset.theme = s.settings.display.theme;
    this.emit(this.snapListeners);
  }

  private addTelemetry(t: TelemetrySample): void {
    // Never mix simulated and hardware data in one history.
    if (this.latest && this.latest.origin !== t.origin) {
      this.telemetry.clear();
      this.latency.clear();
    }
    this.latest = t;
    this.telemetry.push(t);
    const lat = this.snapshot?.connection.latencyMs;
    if (lat !== null && lat !== undefined) this.latency.push({ at: t.at, ms: lat });
    this.telVersion++;
    this.emit(this.telListeners);
  }

  private addLog(e: LogEvent): void {
    this.logs = this.logs.length >= MAX_LOGS ? [...this.logs.slice(-MAX_LOGS + 1), e] : [...this.logs, e];
    this.emit(this.logListeners);
  }

  clearHistory(): void {
    this.telemetry.clear();
    this.latency.clear();
    this.telVersion++;
    this.emit(this.telListeners);
  }

  subscribeSnapshot = (l: Listener) => {
    this.snapListeners.add(l);
    return () => this.snapListeners.delete(l);
  };
  subscribeTelemetry = (l: Listener) => {
    this.telListeners.add(l);
    return () => this.telListeners.delete(l);
  };
  subscribeLogs = (l: Listener) => {
    this.logListeners.add(l);
    return () => this.logListeners.delete(l);
  };

  addCameraViewer(): () => void {
    this.cameraViewers++;
    window.rover.cameraSetViewing(true);
    return () => {
      this.cameraViewers = Math.max(0, this.cameraViewers - 1);
      if (this.cameraViewers === 0) window.rover.cameraSetViewing(false);
    };
  }
}

export const store = new Store();

export function useSnapshot(): AppSnapshot | null {
  return useSyncExternalStore(store.subscribeSnapshot, () => store.snapshot);
}

export function useLatestTelemetry(): TelemetrySample | null {
  return useSyncExternalStore(store.subscribeTelemetry, () => store.latest);
}

export function useLogs(): LogEvent[] {
  return useSyncExternalStore(store.subscribeLogs, () => store.logs);
}

/** History within the configured window, refreshed at most every `intervalMs` to keep charts cheap. */
export function useTelemetryHistory(windowSec: number, intervalMs = 250): { samples: TelemetrySample[]; latency: Array<{ at: number; ms: number }> } {
  const [state, setState] = useState(() => read(windowSec));
  useEffect(() => {
    let seen = -1;
    const id = setInterval(() => {
      if (store.telVersion !== seen) {
        seen = store.telVersion;
        setState(read(windowSec));
      }
    }, intervalMs);
    return () => clearInterval(id);
  }, [windowSec, intervalMs]);
  return state;
}

function read(windowSec: number) {
  const cutoff = Date.now() - windowSec * 1000;
  return {
    samples: store.telemetry.toArray().filter((s) => s.at >= cutoff),
    latency: store.latency.toArray().filter((s) => s.at >= cutoff)
  };
}

/** Re-render periodically (for "x seconds ago" labels). */
export function useNow(intervalMs = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
