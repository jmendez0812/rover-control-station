import { useEffect, useRef, useState } from 'react';
import type { AppSnapshot } from '@shared/types';
import { linkQuality, type LinkQuality } from './linkQuality';
import { store } from './store';

const WINDOW_MS = 5000;

/** Live link-quality score, recomputed once a second from the snapshot and telemetry history. */
export function useLinkQuality(snap: AppSnapshot | null): LinkQuality {
  const drops = useRef<number[]>([]);
  const malformed = useRef<Array<{ at: number; total: number }>>([]);
  const lastDropCount = useRef<number | null>(null);
  const [q, setQ] = useState<LinkQuality>({ grade: 'offline', score: 0, bars: 0, reasons: ['Not connected'] });
  const snapRef = useRef(snap);
  snapRef.current = snap;

  useEffect(() => {
    const compute = () => {
      const s = snapRef.current;
      if (!s) return;
      const c = s.connection;
      const now = Date.now();
      // Reconnects and restarts arrive as running totals; turn them into timestamps.
      const dropCount = c.totalReconnects + c.controllerRestarts;
      if (lastDropCount.current !== null && dropCount > lastDropCount.current) {
        for (let k = lastDropCount.current; k < dropCount; k++) drops.current.push(now);
      }
      lastDropCount.current = dropCount;
      drops.current = drops.current.filter((t) => now - t < 60_000);
      malformed.current.push({ at: now, total: c.hostMalformedFrames });
      malformed.current = malformed.current.filter((m) => now - m.at <= 10_000);
      const recentMalformed = malformed.current.length ? c.hostMalformedFrames - malformed.current[0].total : 0;
      const receivedInWindow = store.telemetry.toArray().filter((t) => now - t.at <= WINDOW_MS).length;
      setQ(
        linkQuality({
          phase: c.phase,
          latencyMs: c.latencyMs,
          telemetryFresh: c.telemetryFresh,
          expectedPeriodMs: c.firmware?.telemetryPeriodMs ?? null,
          receivedInWindow,
          windowMs: WINDOW_MS,
          recentDrops: drops.current.length,
          recentMalformed
        })
      );
    };
    compute();
    const id = setInterval(compute, 1000);
    return () => clearInterval(id);
  }, []);

  return q;
}
