import type { Transport } from './transport';
import { VirtualFirmware, type VirtualFirmwareOptions } from '../sim/virtualFirmware';
import type { SimFault, SimStatus } from '@shared/types';

export interface SimTransportOptions {
  /** Delay before the virtual MCU "boots" after open (mimics the UNO auto-reset). */
  bootDelayMs?: number;
  tickMs?: number;
  firmware?: Partial<Omit<VirtualFirmwareOptions, 'now' | 'output'>>;
}

/**
 * Transport backed by the virtual firmware. Speaks the exact same wire protocol
 * as the serial transport so the rest of the app cannot tell them apart —
 * except via `kind`, which the UI uses to show a persistent SIMULATION banner.
 */
export class SimTransport implements Transport {
  readonly kind = 'simulator' as const;
  readonly label = 'simulator';
  firmware: VirtualFirmware | null = null;
  private dataCb: (chunk: string) => void = () => {};
  private closeCb: (err: Error | null) => void = () => {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending = new Set<ReturnType<typeof setTimeout>>();
  private isOpen = false;
  latencyMs = 0;
  private readonly bootDelayMs: number;
  private readonly tickMs: number;
  private readonly fwOpts: SimTransportOptions['firmware'];

  constructor(opts: SimTransportOptions = {}) {
    this.bootDelayMs = opts.bootDelayMs ?? 400;
    this.tickMs = opts.tickMs ?? 10;
    this.fwOpts = opts.firmware;
  }

  onData(cb: (chunk: string) => void): void {
    this.dataCb = cb;
  }
  onClose(cb: (err: Error | null) => void): void {
    this.closeCb = cb;
  }

  async open(): Promise<void> {
    if (this.isOpen) throw new Error('Simulator already open');
    this.isOpen = true;
    this.later(() => {
      this.firmware = new VirtualFirmware({
        ...this.fwOpts,
        now: () => Date.now(),
        output: (line) => this.later(() => this.dataCb(line), this.latencyMs)
      });
      this.timer = setInterval(() => this.firmware?.tick(), this.tickMs);
    }, this.bootDelayMs);
  }

  async write(data: string): Promise<void> {
    if (!this.isOpen) throw new Error('Simulator link is closed');
    this.later(() => this.firmware?.receive(data), this.latencyMs);
  }

  async close(): Promise<void> {
    this.teardown();
  }

  private teardown(): void {
    this.isOpen = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.pending) clearTimeout(t);
    this.pending.clear();
    this.firmware = null;
  }

  private later(fn: () => void, ms: number): void {
    if (!this.isOpen) return;
    const t = setTimeout(() => {
      this.pending.delete(t);
      if (this.isOpen) fn();
    }, ms);
    this.pending.add(t);
  }

  // ------------------------------------------------------- fault injection
  inject(fault: SimFault): void {
    const fw = this.firmware;
    switch (fault.kind) {
      case 'latency':
        this.latencyMs = Math.max(0, Math.min(2000, fault.ms));
        return;
      case 'dropTelemetry':
        if (fw) fw.dropTelemetry = fault.enabled;
        return;
      case 'freezeFirmware':
        if (fw) fw.frozen = fault.enabled;
        return;
      case 'malformedBurst':
        for (const junk of ['{"t":"tel","ms":1*00', 'garbage\u0007bytes', '{"t":"zzz"}*7A', '{Heartbeat}']) {
          this.later(() => this.dataCb(junk + '\n'), this.latencyMs);
        }
        return;
      case 'reboot':
        fw?.boot();
        return;
      case 'batteryV':
        if (fw) fw.world.batteryOverride = fault.volts > 0 ? fault.volts : null;
        return;
      case 'unplug': {
        this.teardown();
        this.closeCb(new Error('Simulated cable unplug'));
        return;
      }
    }
  }

  status(): SimStatus {
    const fw = this.firmware;
    return {
      active: this.isOpen,
      dropTelemetry: fw?.dropTelemetry ?? false,
      latencyMs: this.latencyMs,
      frozen: fw?.frozen ?? false,
      batteryV: fw ? fw.world.terminalVoltage(0, 0) : 0
    };
  }
}
