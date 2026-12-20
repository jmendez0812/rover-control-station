/**
 * Link quality score from things the app actually measures (no Wi-Fi RSSI is
 * available through the stock Elegoo relay): round-trip time, how much of the
 * expected telemetry arrived, recent reconnects and corrupted frames.
 */
import type { ConnectionPhase } from '@shared/types';

export type LinkGrade = 'excellent' | 'good' | 'fair' | 'poor' | 'offline';

export interface LinkQualityInput {
  phase: ConnectionPhase;
  latencyMs: number | null;
  telemetryFresh: boolean;
  /** Firmware telemetry period; null if unknown. */
  expectedPeriodMs: number | null;
  /** Telemetry frames received in the last `windowMs`. */
  receivedInWindow: number;
  windowMs: number;
  /** Reconnects or controller restarts in the last minute. */
  recentDrops: number;
  /** Malformed frames in the last 10 s. */
  recentMalformed: number;
}

export interface LinkQuality {
  grade: LinkGrade;
  score: number;
  bars: 0 | 1 | 2 | 3 | 4;
  reasons: string[];
}

export function linkQuality(i: LinkQualityInput): LinkQuality {
  if (i.phase !== 'connected' && i.phase !== 'degraded') {
    return { grade: 'offline', score: 0, bars: 0, reasons: [i.phase === 'reconnecting' ? 'Reconnecting' : 'Not connected'] };
  }
  let score = 100;
  const reasons: string[] = [];

  if (i.latencyMs !== null) {
    if (i.latencyMs > 400) {
      score -= 40;
      reasons.push(`High delay (${i.latencyMs} ms)`);
    } else if (i.latencyMs > 200) {
      score -= 20;
      reasons.push(`Noticeable delay (${i.latencyMs} ms)`);
    } else if (i.latencyMs > 100) {
      score -= 8;
    }
  }

  if (i.expectedPeriodMs && i.expectedPeriodMs > 0) {
    // On a 9600-baud link the firmware self-throttles; never expect more than ~4/s.
    const expected = i.windowMs / Math.max(i.expectedPeriodMs, 230);
    const ratio = expected > 0 ? i.receivedInWindow / expected : 1;
    if (ratio < 0.5) {
      score -= 40;
      reasons.push(`Losing data (${Math.round(ratio * 100)}% of telemetry arriving)`);
    } else if (ratio < 0.8) {
      score -= 15;
      reasons.push(`Some data lost (${Math.round(ratio * 100)}% arriving)`);
    }
  }

  if (!i.telemetryFresh) {
    score -= 50;
    reasons.push('No fresh telemetry');
  }
  if (i.recentDrops > 0) {
    score -= 30;
    reasons.push(`${i.recentDrops} drop${i.recentDrops > 1 ? 's' : ''} in the last minute`);
  }
  if (i.recentMalformed > 0) {
    score -= 10;
    reasons.push('Corrupted messages');
  }

  score = Math.max(0, Math.min(100, score));
  if (i.phase === 'degraded') score = Math.min(score, 55);

  const grade: LinkGrade = score >= 85 ? 'excellent' : score >= 65 ? 'good' : score >= 40 ? 'fair' : 'poor';
  const bars = (score >= 85 ? 4 : score >= 65 ? 3 : score >= 40 ? 2 : 1) as LinkQuality['bars'];
  if (reasons.length === 0) reasons.push('Stable link');
  return { grade, score, bars, reasons };
}
