import { MAX_LINE_BYTES } from './constants';
import { BRACED_SUFFIX } from './codec';

/**
 * Splits a byte stream into `\n`-terminated lines with a hard length bound.
 * An over-long line is discarded whole; the framer resynchronises on the next newline.
 */
export class LineFramer {
  private buf = '';
  private discarding = false;

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly onOverflow: () => void = () => {},
    private readonly maxLen = MAX_LINE_BYTES
  ) {}

  push(chunk: string | Uint8Array): void {
    const text = typeof chunk === 'string' ? chunk : latin1(chunk);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '{') {
        // Frames start with '{' and contain no other: drop any partial/foreign bytes.
        this.buf = '{';
        this.discarding = false;
        continue;
      }
      if (ch === '}' && !this.discarding) {
        this.buf += ch;
        // Braced frames (Elegoo relay) end at '}'; line frames continue to `*HH\n`.
        if (BRACED_SUFFIX.test(this.buf)) {
          this.onLine(this.buf);
          this.buf = '';
        } else if (this.buf.length > this.maxLen) {
          this.buf = '';
          this.discarding = true;
          this.onOverflow();
        }
        continue;
      }
      if (ch === '\n') {
        if (!this.discarding) this.onLine(this.buf);
        this.buf = '';
        this.discarding = false;
        continue;
      }
      if (this.discarding) continue;
      this.buf += ch;
      if (this.buf.length > this.maxLen) {
        this.buf = '';
        this.discarding = true;
        this.onOverflow();
      }
    }
  }

  reset(): void {
    this.buf = '';
    this.discarding = false;
  }
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}
