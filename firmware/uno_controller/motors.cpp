#include "motors.h"
#include "config.h"

#if MOTOR_PINMAP_VERIFIED

static bool enabled_ = false;
static int16_t lastPwmA_ = -1, lastPwmB_ = -1;
static int8_t lastDirA_ = -1, lastDirB_ = -1;

static void writeChannel(uint8_t pwmPin, uint8_t dirPin, int8_t pct, bool invert,
                         int16_t& lastPwm, int8_t& lastDir) {
  bool forward = pct >= 0;
  if (invert) forward = !forward;
  int16_t mag = pct < 0 ? -pct : pct;
  if (mag > 100) mag = 100;
  int16_t pwm = (int16_t)(((long)mag * MAX_PWM) / 100);
  int8_t dir = forward ? 1 : 0;
  // Only touch the pins on change to avoid PWM glitches.
  if (dir != lastDir) {
    digitalWrite(dirPin, forward ? HIGH : LOW);
    lastDir = dir;
  }
  if (pwm != lastPwm) {
    analogWrite(pwmPin, pwm);
    lastPwm = pwm;
  }
}

void motorsInit() {
  // Order matters: standby first so nothing can spin while the other pins settle.
  digitalWrite(PIN_MOTOR_STBY, LOW);
  pinMode(PIN_MOTOR_STBY, OUTPUT);
  digitalWrite(PIN_MOTOR_PWMA, LOW);
  digitalWrite(PIN_MOTOR_PWMB, LOW);
  pinMode(PIN_MOTOR_PWMA, OUTPUT);
  pinMode(PIN_MOTOR_PWMB, OUTPUT);
  pinMode(PIN_MOTOR_AIN1, OUTPUT);
  pinMode(PIN_MOTOR_BIN1, OUTPUT);
  digitalWrite(PIN_MOTOR_AIN1, LOW);
  digitalWrite(PIN_MOTOR_BIN1, LOW);
  enabled_ = false;
  lastPwmA_ = lastPwmB_ = 0;
  lastDirA_ = lastDirB_ = 0;
}

void motorsEnable(bool enabled) {
  if (!enabled) {
    analogWrite(PIN_MOTOR_PWMA, 0);
    analogWrite(PIN_MOTOR_PWMB, 0);
    lastPwmA_ = lastPwmB_ = 0;
    digitalWrite(PIN_MOTOR_STBY, LOW);
  } else {
    digitalWrite(PIN_MOTOR_STBY, HIGH);
  }
  enabled_ = enabled;
}

void motorsWrite(int8_t leftPct, int8_t rightPct) {
  if (!enabled_) {
    leftPct = 0;
    rightPct = 0;
  }
#if MOTOR_SWAP_SIDES
  // Channel A drives the left side.
  writeChannel(PIN_MOTOR_PWMA, PIN_MOTOR_AIN1, leftPct, MOTOR_INVERT_LEFT, lastPwmA_, lastDirA_);
  writeChannel(PIN_MOTOR_PWMB, PIN_MOTOR_BIN1, rightPct, MOTOR_INVERT_RIGHT, lastPwmB_, lastDirB_);
#else
  // Elegoo reference: channel A = right, channel B = left.
  writeChannel(PIN_MOTOR_PWMA, PIN_MOTOR_AIN1, rightPct, MOTOR_INVERT_RIGHT, lastPwmA_, lastDirA_);
  writeChannel(PIN_MOTOR_PWMB, PIN_MOTOR_BIN1, leftPct, MOTOR_INVERT_LEFT, lastPwmB_, lastDirB_);
#endif
}

#else  // MOTOR_PINMAP_VERIFIED == 0

// Pin map not confirmed: never drive these pins. They stay as inputs (reset default).
void motorsInit() {}
void motorsEnable(bool) {}
void motorsWrite(int8_t, int8_t) {}

#endif
