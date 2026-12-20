/**
 * Metric registry: every value the UI shows is defined once, with its source,
 * unit, rate, valid range and whether it is measured or estimated. The
 * Telemetry screen renders this table so the provenance is never hidden.
 */
export type MetricKind = 'measured' | 'estimated' | 'commanded' | 'derived';

export interface MetricDef {
  id: string;
  label: string;
  unit: string;
  source: string;
  rate: string;
  range: string;
  missing: string;
  kind: MetricKind;
  verified: boolean;
  note?: string;
}

export const METRICS: MetricDef[] = [
  {
    id: 'battery',
    label: 'Battery voltage',
    unit: 'V',
    source: 'A3 divider (Elegoo reference pin, unverified)',
    rate: 'Each telemetry frame (default 10 Hz)',
    range: '0 – ~41 V at default scale (ADC 0–1023)',
    missing: 'Shown as “—”; no percentage is shown',
    kind: 'estimated',
    verified: false,
    note: 'Raw ADC × configurable scale. Calibrate against a multimeter in Settings → Telemetry.'
  },
  {
    id: 'distance',
    label: 'Forward distance',
    unit: 'cm',
    source: 'HC-SR04 ultrasonic, trig D13 / echo D12 (unverified)',
    rate: '~16 Hz sensor, reported each telemetry frame',
    range: '2 – 400 cm; −1 = no echo',
    missing: 'Shown as “no echo”; collision guard blocks forward motion',
    kind: 'measured',
    verified: false,
    note: 'Sensor sits on a pan servo that this firmware does not drive. Make sure it faces forward.'
  },
  {
    id: 'motors',
    label: 'Applied motor command',
    unit: '% of PWM cap',
    source: 'Firmware state (after cap, guard and watchdog)',
    rate: 'Each telemetry frame',
    range: '−100 – 100',
    missing: 'Shown as “—”',
    kind: 'commanded',
    verified: false,
    note: 'What firmware writes to the driver. Not measured wheel speed: there are no encoders.'
  },
  {
    id: 'line',
    label: 'Line sensors L / M / R',
    unit: 'ADC counts',
    source: 'ITR20001 module on A2 / A1 / A0 (unverified)',
    rate: 'Each telemetry frame',
    range: '0 – 1023',
    missing: 'Shown as “—”',
    kind: 'measured',
    verified: false,
    note: 'Polarity (line = high or low) is not assumed. Calibrate before any line following.'
  },
  {
    id: 'gyro',
    label: 'Yaw rate',
    unit: '°/s',
    source: 'MPU-6050 gyro Z, I²C 0x68 (detected at boot via WHO_AM_I)',
    rate: 'Each telemetry frame',
    range: '±250 °/s',
    missing: 'Hidden if no IMU answered at boot',
    kind: 'measured',
    verified: false
  },
  {
    id: 'accel',
    label: 'Acceleration',
    unit: 'g',
    source: 'MPU-6050 accelerometer',
    rate: 'Each telemetry frame',
    range: '±2 g',
    missing: 'Hidden if no IMU answered at boot',
    kind: 'measured',
    verified: false
  },
  {
    id: 'latency',
    label: 'Round-trip latency',
    unit: 'ms',
    source: 'Host: `png` → `pong` timing',
    rate: '4 Hz',
    range: '≥ 0',
    missing: 'Shown as “—” until the first pong',
    kind: 'measured',
    verified: true,
    note: 'Measured by the app itself; valid for any connected controller.'
  },
  {
    id: 'uptime',
    label: 'Controller uptime',
    unit: 's',
    source: 'Firmware millis()',
    rate: 'Each telemetry frame',
    range: '≥ 0',
    missing: 'Shown as “—”',
    kind: 'measured',
    verified: true,
    note: 'A decrease is logged as a controller restart (possible brownout).'
  }
];
