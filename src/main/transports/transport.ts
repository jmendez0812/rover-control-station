import type { TransportKind } from '@shared/types';

/**
 * Byte-stream link to a controller. Implementations must:
 *  - reject `open()` with a human-readable Error on failure,
 *  - call `onClose` exactly once if the link drops *unexpectedly* (not after `close()`),
 *  - make `close()` idempotent and safe to call at any time.
 */
export interface Transport {
  readonly kind: TransportKind;
  /** Port path, or "simulator". */
  readonly label: string;
  open(): Promise<void>;
  close(): Promise<void>;
  write(data: string): Promise<void>;
  onData(cb: (chunk: string) => void): void;
  onClose(cb: (err: Error | null) => void): void;
}

export type TransportFactory = () => Transport;
