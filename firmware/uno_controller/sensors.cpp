#include "sensors.h"
#include "config.h"
#include <Wire.h>

#if PIN_US_ECHO < 8 || PIN_US_ECHO > 13
#error "PIN_US_ECHO must be on PORTB (D8-D13): the echo timer uses the PCINT0 vector"
#endif

// ------------------------------------------------------------- ultrasonic
// Echo width is captured by a pin-change interrupt so loop() never blocks in
// pulseIn() (a 25 ms block would overflow the 64-byte serial RX buffer).

static volatile unsigned long echoRiseUs_ = 0;
static volatile unsigned long echoWidthUs_ = 0;
static volatile bool echoDone_ = false;
static volatile bool echoHigh_ = false;

static unsigned long lastPingMs_ = 0;
static bool waiting_ = false;
static int16_t lastCm_ = -1;
static unsigned long lastValidMs_ = 0;

ISR(PCINT0_vect) {
  bool high = digitalRead(PIN_US_ECHO) == HIGH;
  if (high && !echoHigh_) {
    echoRiseUs_ = micros();
  } else if (!high && echoHigh_) {
    echoWidthUs_ = micros() - echoRiseUs_;
    echoDone_ = true;
  }
  echoHigh_ = high;
}

static void ping() {
  noInterrupts();
  echoDone_ = false;
  echoHigh_ = digitalRead(PIN_US_ECHO) == HIGH;
  interrupts();
  digitalWrite(PIN_US_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_US_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_US_TRIG, LOW);
  waiting_ = true;
}

// ---------------------------------------------------------------------- IMU
static bool imuPresent_ = false;

static bool imuWriteReg(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(IMU_I2C_ADDR);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static bool imuProbe() {
  Wire.beginTransmission(IMU_I2C_ADDR);
  Wire.write(0x75);  // WHO_AM_I
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)IMU_I2C_ADDR, (uint8_t)1) != 1) return false;
  uint8_t who = Wire.read();
  if (who != 0x68) return false;  // only a genuine MPU-6050 identity is accepted
  // Wake up; defaults: gyro ±250 °/s, accel ±2 g.
  return imuWriteReg(0x6B, 0x00);
}

// ------------------------------------------------------------------- public
void sensorsInit() {
  pinMode(PIN_US_TRIG, OUTPUT);
  digitalWrite(PIN_US_TRIG, LOW);
  pinMode(PIN_US_ECHO, INPUT);
  *digitalPinToPCMSK(PIN_US_ECHO) |= bit(digitalPinToPCMSKbit(PIN_US_ECHO));
  PCIFR |= bit(digitalPinToPCICRbit(PIN_US_ECHO));
  PCICR |= bit(digitalPinToPCICRbit(PIN_US_ECHO));

  Wire.begin();
  Wire.setClock(100000);
  Wire.setWireTimeout(3000, true);  // never let a stuck bus hang loop()
  imuPresent_ = imuProbe();
}

void sensorsService(unsigned long nowMs) {
  if (waiting_) {
    bool done;
    unsigned long width;
    noInterrupts();
    done = echoDone_;
    width = echoWidthUs_;
    interrupts();
    if (done) {
      waiting_ = false;
      if (width < US_TIMEOUT_US) {
        long cm = (long)(width / 58UL);
        if (cm >= 2 && cm <= 400) {
          lastCm_ = (int16_t)cm;
          lastValidMs_ = nowMs;
        }
      }
    } else if (nowMs - lastPingMs_ > (US_TIMEOUT_US / 1000UL) + 5) {
      waiting_ = false;  // no echo: leave lastCm_ to age out
    }
  }
  if (!waiting_ && nowMs - lastPingMs_ >= US_PERIOD_MS) {
    lastPingMs_ = nowMs;
    ping();
  }
}

int16_t ultrasonicCm(unsigned long nowMs) {
  if (lastCm_ < 0 || nowMs - lastValidMs_ > US_STALE_MS) return -1;
  return lastCm_;
}

bool imuPresent() { return imuPresent_; }

void ultrasonicInvalidate() { lastCm_ = -1; }

int16_t ultrasonicFreshCm(unsigned long sinceMs) {
  if (lastCm_ >= 0 && (long)(lastValidMs_ - sinceMs) > 0) return lastCm_;
  return -2;
}

// ------------------------------------------------------------ heading
static float heading_ = 0.0f;
static float bias_ = 0.0f;
static bool biasInit_ = false;
static bool gyroOk_ = false;
static unsigned long lastGyroMs_ = 0;

static bool readGz(int16_t& gz) {
  Wire.beginTransmission(IMU_I2C_ADDR);
  Wire.write(0x47);  // GYRO_ZOUT_H
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)IMU_I2C_ADDR, (uint8_t)2) != 2) return false;
  gz = (int16_t)((Wire.read() << 8) | Wire.read());
  return true;
}

void gyroService(unsigned long nowMs, bool stationary) {
  if (!imuPresent_) return;
  unsigned long dtMs = nowMs - lastGyroMs_;
  if (dtMs < GYRO_PERIOD_MS) return;
  lastGyroMs_ = nowMs;
  int16_t raw;
  if (!readGz(raw)) {
    gyroOk_ = false;
    return;
  }
  float dps = raw / 131.0f;  // ±250 °/s range
  if (!biasInit_) {
    bias_ = dps;
    biasInit_ = true;
  } else if (stationary && fabs(dps - bias_) < 5.0f) {
    bias_ += (dps - bias_) * 0.02f;  // slow average while the robot is still
  }
  gyroOk_ = true;
  if (dtMs > 100) return;  // after a stall, don't integrate a huge step
  heading_ += GYRO_SIGN * (dps - bias_) * (dtMs / 1000.0f);
  if (heading_ > 180.0f) heading_ -= 360.0f;
  if (heading_ < -180.0f) heading_ += 360.0f;
}

float headingDeg() { return heading_; }
bool gyroOk() { return gyroOk_; }

bool imuRead(int16_t& ax, int16_t& ay, int16_t& az, int16_t& gz) {
  if (!imuPresent_) return false;
  Wire.beginTransmission(IMU_I2C_ADDR);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)IMU_I2C_ADDR, (uint8_t)14) != 14) return false;
  uint8_t b[14];
  for (uint8_t i = 0; i < 14; i++) b[i] = Wire.read();
  ax = (int16_t)((b[0] << 8) | b[1]);
  ay = (int16_t)((b[2] << 8) | b[3]);
  az = (int16_t)((b[4] << 8) | b[5]);
  gz = (int16_t)((b[12] << 8) | b[13]);
  return true;
}
