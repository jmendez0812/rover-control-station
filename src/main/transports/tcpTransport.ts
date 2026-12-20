import net from 'node:net';
import type { Transport } from './transport';

/** Translates socket errors into actionable messages. */
export function describeTcpError(host: string, port: number, err: NodeJS.ErrnoException): string {
  switch (err.code) {
    case 'ECONNREFUSED':
      return `${host}:${port} refused the connection. Is the robot powered and running the Wi-Fi bridge firmware?`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Could not find "${host}" on the network. Check the robot is on the same Wi-Fi, or enter its IP address instead.`;
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${host}:${port} is not reachable. Is this computer on the same Wi-Fi network as the robot?`;
    case 'ECONNRESET':
      return `${host}:${port} closed the connection (another app may already be connected to the robot).`;
    default:
      return `Could not connect to ${host}:${port}: ${err.message}`;
  }
}

/**
 * Wi-Fi link to the ESP32 bridge (firmware/esp32_bridge), which relays the
 * byte stream verbatim to the UNO's UART. Same Rover Link protocol as USB.
 */
export class TcpTransport implements Transport {
  readonly kind = 'tcp' as const;
  readonly label: string;
  private sock: net.Socket | null = null;
  private dataCb: (chunk: string) => void = () => {};
  private closeCb: (err: Error | null) => void = () => {};
  private closingOnPurpose = false;

  private carry = '';

  /**
   * @param relayHeartbeat true for the stock Elegoo ESP32 relay: it sends `{Heartbeat}`
   *   every second and drops clients that don't echo it. Heartbeats are answered here
   *   and removed from the stream, so the protocol layer never sees them.
   */
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly connectTimeoutMs = 4000,
    private readonly relayHeartbeat = false
  ) {
    this.label = `${host}:${port}`;
  }

  private static readonly HB = '{Heartbeat}';

  /** Strip (and answer) relay heartbeats, holding back a possible partial one. */
  private filterHeartbeats(chunk: string): string {
    let text = this.carry + chunk;
    this.carry = '';
    let idx: number;
    while ((idx = text.indexOf(TcpTransport.HB)) >= 0) {
      text = text.slice(0, idx) + text.slice(idx + TcpTransport.HB.length);
      this.sock?.write(TcpTransport.HB);
    }
    // Keep a trailing prefix of "{Heartbeat}" until the next chunk decides it.
    for (let k = Math.min(TcpTransport.HB.length - 1, text.length); k > 0; k--) {
      if (TcpTransport.HB.startsWith(text.slice(-k))) {
        this.carry = text.slice(-k);
        text = text.slice(0, -k);
        break;
      }
    }
    return text;
  }

  onData(cb: (chunk: string) => void): void {
    this.dataCb = cb;
  }
  onClose(cb: (err: Error | null) => void): void {
    this.closeCb = cb;
  }

  open(): Promise<void> {
    if (this.sock) return Promise.reject(new Error('Already connected'));
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      let opened = false;
      const timer = setTimeout(() => sock.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), this.connectTimeoutMs);
      sock.once('connect', () => {
        clearTimeout(timer);
        opened = true;
        // Drive commands are tiny and time-critical: never let Nagle batch them.
        sock.setNoDelay(true);
        sock.setKeepAlive(true, 2000);
        this.sock = sock;
        this.closingOnPurpose = false;
        resolve();
      });
      let reported = false;
      const reportOnce = (e: Error | null) => {
        if (reported || this.closingOnPurpose) return;
        reported = true;
        this.closeCb(e ?? new Error('Wi-Fi connection closed'));
      };
      sock.on('data', (buf: Buffer) => {
        const text = buf.toString('latin1');
        const out = this.relayHeartbeat ? this.filterHeartbeats(text) : text;
        if (out) this.dataCb(out);
      });
      sock.on('error', (e: NodeJS.ErrnoException) => {
        if (!opened) {
          clearTimeout(timer);
          reject(new Error(describeTcpError(this.host, this.port, e)));
          return;
        }
        reportOnce(new Error(describeTcpError(this.host, this.port, e)));
      });
      sock.on('close', () => {
        this.sock = null;
        if (opened) reportOnce(null);
      });
    });
  }

  write(data: string): Promise<void> {
    const sock = this.sock;
    if (!sock || sock.destroyed) return Promise.reject(new Error('Wi-Fi link is not connected'));
    return new Promise((resolve, reject) => {
      sock.write(Buffer.from(data, 'latin1'), (err) => (err ? reject(err) : resolve()));
    });
  }

  close(): Promise<void> {
    const sock = this.sock;
    if (!sock) return Promise.resolve();
    this.closingOnPurpose = true;
    return new Promise((resolve) => {
      sock.end(() => {
        sock.destroy();
        this.sock = null;
        resolve();
      });
      // A half-dead Wi-Fi link may never acknowledge the FIN.
      setTimeout(() => {
        sock.destroy();
        this.sock = null;
        resolve();
      }, 500);
    });
  }
}
