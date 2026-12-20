import { SerialPort } from 'serialport';
import type { Transport } from './transport';
import type { SerialPortInfo } from '@shared/types';

/** Known USB-serial bridges used on UNO boards. Heuristic only. */
const ARDUINO_VIDS = new Set(['2341', '2a03', '1a86', '0403', '10c4']);

export async function listSerialPorts(): Promise<SerialPortInfo[]> {
  const ports = await SerialPort.list();
  return ports.map((p) => ({
    path: p.path,
    manufacturer: p.manufacturer ?? null,
    vendorId: p.vendorId ?? null,
    productId: p.productId ?? null,
    likelyArduino: p.vendorId ? ARDUINO_VIDS.has(p.vendorId.toLowerCase()) : false
  }));
}

/** Translates low-level open errors into actionable messages. */
export function describeOpenError(path: string, err: Error): string {
  const m = err.message || String(err);
  if (/access denied|EACCES|busy|being used/i.test(m)) {
    return `${path} is in use by another program (Arduino IDE Serial Monitor, another app instance?). Close it and retry.`;
  }
  if (/file not found|cannot find|ENOENT|no such/i.test(m)) {
    return `${path} was not found. Is the USB cable connected? Refresh the port list.`;
  }
  return `Could not open ${path}: ${m}`;
}

export class SerialTransport implements Transport {
  readonly kind = 'serial' as const;
  private port: SerialPort | null = null;
  private dataCb: (chunk: string) => void = () => {};
  private closeCb: (err: Error | null) => void = () => {};
  private closingOnPurpose = false;

  constructor(
    readonly label: string,
    private readonly baudRate: number
  ) {}

  onData(cb: (chunk: string) => void): void {
    this.dataCb = cb;
  }
  onClose(cb: (err: Error | null) => void): void {
    this.closeCb = cb;
  }

  open(): Promise<void> {
    if (this.port) return Promise.reject(new Error('Port already open'));
    return new Promise((resolve, reject) => {
      const port = new SerialPort({ path: this.label, baudRate: this.baudRate, autoOpen: false, hupcl: true });
      port.open((err) => {
        if (err) {
          reject(new Error(describeOpenError(this.label, err)));
          return;
        }
        this.port = port;
        this.closingOnPurpose = false;
        let reported = false;
        const reportOnce = (e: Error | null): void => {
          if (reported || this.closingOnPurpose) return;
          reported = true;
          this.closeCb(e ?? new Error('Serial port closed unexpectedly'));
        };
        port.on('data', (buf: Buffer) => this.dataCb(buf.toString('latin1')));
        port.on('close', (closeErr: Error | null) => {
          this.port = null;
          reportOnce(closeErr);
        });
        // An unplug can raise both 'error' and 'close'; the session must see one drop.
        port.on('error', (e: Error) => reportOnce(e));
        resolve();
      });
    });
  }

  write(data: string): Promise<void> {
    const port = this.port;
    if (!port || !port.isOpen) return Promise.reject(new Error('Serial port is not open'));
    return new Promise((resolve, reject) => {
      port.write(Buffer.from(data, 'latin1'), (err) => (err ? reject(err) : resolve()));
    });
  }

  close(): Promise<void> {
    const port = this.port;
    if (!port) return Promise.resolve();
    this.closingOnPurpose = true;
    return new Promise((resolve) => {
      // Flush pending bytes (e.g. a final stop command) before closing.
      port.drain(() => {
        port.close(() => {
          this.port = null;
          resolve();
        });
      });
    });
  }
}
