// =============================================================================
//  Rover controller — hardware configuration (Arduino UNO R3 + Elegoo SmartCar
//  Shield V1.1, Smart Robot Car Kit V4.0).
//
//  EVERY PIN BELOW COMES FROM ELEGOO'S PUBLISHED V4.0 REFERENCE CODE AND HAS NOT
//  BEEN VERIFIED AGAINST YOUR PHYSICAL BOARD. See docs/HARDWARE.md §3 for the
//  verification procedure before changing MOTOR_PINMAP_VERIFIED.
// =============================================================================
#pragma once

#define FW_VERSION        "0.1.0"
#define HW_PROFILE        "uno-tb6612"
#define PROTOCOL_VERSION  1

// ---------------------------------------------------------------- serial link
#define SERIAL_BAUD       115200  // USB
// Stock Elegoo ESP32-CAM relay speed (measured 2026-12-01 with firmware/uart_diag).
#define RELAY_BAUD        9600
#define BAUD_SCAN_MS      1200    // alternate speeds this often until a valid frame arrives
#define BAUD_UNLOCK_MS    3000    // no valid frame for this long -> scan again

// ------------------------------------------------------------- motor driver
// Set to 1 ONLY after confirming, on your own board:
//   1. the driver chip is a TB6612FNG (marking on the shield),
//   2. the pin assignments below match the shield schematic or traces,
//   3. the robot is on a stand with the wheels off the ground for first tests.
// While 0, motor pins are never configured as outputs (they stay high-impedance;
// the TB6612 has internal pull-downs, so it remains in standby) and the firmware
// refuses to arm. Everything else (telemetry, protocol, e-stop) still works.
// VERIFIED 2026-12-01 on the user's robot with firmware/motor_probe (wheels raised):
// channel A (PWMA=5, AIN1=7) drives the RIGHT side forward, channel B (PWMB=6,
// BIN1=8) drives the LEFT side forward, at AIN1/BIN1 HIGH. No swap or inversion needed.
#define MOTOR_PINMAP_VERIFIED 1

#define PIN_MOTOR_STBY    3   // TB6612 STBY (LOW = standby, outputs off)
#define PIN_MOTOR_PWMA    5   // Channel A PWM  — right side per Elegoo reference
#define PIN_MOTOR_AIN1    7   // Channel A direction (AIN2 is driven by an inverter on the shield)
#define PIN_MOTOR_PWMB    6   // Channel B PWM  — left side per Elegoo reference
#define PIN_MOTOR_BIN1    8   // Channel B direction

// Commissioning corrections, applied after the pin map is confirmed.
#define MOTOR_SWAP_SIDES  0   // 1 if channel A turns out to drive the LEFT side
#define MOTOR_INVERT_LEFT 0   // 1 if the left side runs backwards on a forward command
#define MOTOR_INVERT_RIGHT 0  // 1 if the right side runs backwards on a forward command

// Absolute output ceiling. analogWrite value at 100 %. Lower this to limit the
// maximum voltage the motors ever see (battery V × MAX_PWM / 255).
#define MAX_PWM           255
// Highest `cfg mx` value the host may set (percent).
#define MAX_MOTOR_PCT     100

// ----------------------------------------------------------- safety timing
#define DEFAULT_WATCHDOG_MS  300   // `cfg wd` default; firmware range 100–1000
#define LINK_TIMEOUT_MS      1000  // no valid frame of any kind → disarm
#define DEFAULT_TELEMETRY_MS 100   // `cfg tp` default; range 50–1000

// Optional AVR hardware watchdog (resets the MCU if loop() hangs).
// Off by default: some UNO clones ship old bootloaders that reset-loop when the
// WDT fires. Enable only after confirming your board uses Optiboot.
#define ENABLE_AVR_WDT 0

// ------------------------------------------------------------------ sensors
#define PIN_US_TRIG       13  // HC-SR04 trigger (also drives the on-board LED)
#define PIN_US_ECHO       12  // HC-SR04 echo — must be on PORTB (D8–D13) for the PCINT0 handler
#define US_PERIOD_MS      60  // ≥ 60 ms between pings avoids stale echoes
#define US_TIMEOUT_US     25000UL
#define US_STALE_MS       250

#define PIN_BATTERY       A3  // divider; host converts counts → volts with a calibrated scale
#define PIN_LINE_L        A2
#define PIN_LINE_M        A1
#define PIN_LINE_R        A0

#define IMU_I2C_ADDR      0x68  // MPU-6050; detected at boot via WHO_AM_I

// --------------------------------------------------- heading / straight assist
// VERIFIED 2026-12-03 on the user's robot (firmware/sensor_probe, robot turned by
// hand): the chip lies flat (gravity on +Z) and a CLOCKWISE turn viewed from above
// reads NEGATIVE gyro Z. So yaw rate counter-clockwise-positive = +gz.
#define GYRO_SIGN         1
#define GYRO_PERIOD_MS    10     // heading integration rate (~100 Hz)
#define ASSIST_KP         1.5f   // % motor correction per degree of heading error
#define ASSIST_MAX_PCT    15     // correction authority limit
#define ASSIST_TRIP_DEG   30     // error this large = something is wrong: assist disengages

// ---------------------------------------------------------------- radar scan
// Ultrasonic pan servo. Pin 10 per Elegoo reference; servo moved on pin 10 in the
// 2026-12-03 probe (user observed the sensor head turn).
#define PIN_SERVO         10
#define SCAN_FROM_DEG     150    // left
#define SCAN_TO_DEG       30     // right
#define SCAN_STEP_DEG     15
#define SCAN_SETTLE_MS    180    // let the servo stop before pinging
#define SCAN_MEASURE_MS   220    // wait this long for a fresh echo, else "no echo"
#define SERVO_CENTER_DEG  90
