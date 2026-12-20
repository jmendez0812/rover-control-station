// Sensor probe — commissioning tool for the radar servo and the gyro.
// Motor driver held in STANDBY the whole time (wheels cannot move).
// Commands (115200, newline):
//   S <pin>   slowly move a hobby servo on <pin>: 90 -> 60 -> 120 -> 90 degrees, then release
//   G <s>     stream raw MPU-6050 gyro X/Y/Z for <s> seconds (default 8; rotate the robot by hand)
//   U         ten ultrasonic readings (trig 13 / echo 12)
#include <Servo.h>
#include <Wire.h>

Servo servo;
const uint8_t MOTOR_PINS[] = {3, 5, 6, 7, 8};  // STBY, PWMA, PWMB, AIN1, BIN1 (verified)

// Reads all three gyro axes (registers 0x43..0x48).
bool readGyro(int16_t& gx, int16_t& gy, int16_t& gz) {
  Wire.beginTransmission(0x68);
  Wire.write(0x43);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)0x68, (uint8_t)6) != 6) return false;
  gx = (int16_t)((Wire.read() << 8) | Wire.read());
  gy = (int16_t)((Wire.read() << 8) | Wire.read());
  gz = (int16_t)((Wire.read() << 8) | Wire.read());
  return true;
}

void setup() {
  for (uint8_t p : MOTOR_PINS) { digitalWrite(p, LOW); pinMode(p, OUTPUT); }
  Serial.begin(115200);
  Wire.begin();
  Wire.setWireTimeout(3000, true);
  Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.write(0); Wire.endTransmission();
  pinMode(13, OUTPUT); pinMode(12, INPUT);
  Serial.println(F("PROBE READY"));
}

void sweep(int pin) {
  if (pin < 2 || pin > 13 || pin == 3 || (pin >= 5 && pin <= 8) || pin == 12 || pin == 13) { Serial.println(F("REFUSED PIN")); return; }
  servo.attach(pin);
  const int seq[] = {90, 60, 120, 90};
  for (int a : seq) { servo.write(a); Serial.print(F("ANGLE ")); Serial.println(a); delay(900); }
  servo.detach();
  pinMode(pin, INPUT);
  Serial.println(F("DONE"));
}

void loop() {
  if (!Serial.available()) return;
  char c = Serial.read();
  if (c == 'S') sweep(Serial.parseInt());
  else if (c == 'G') {
    long secs = Serial.parseInt();
    if (secs <= 0 || secs > 30) secs = 8;
    unsigned long t0 = millis();
    while (millis() - t0 < (unsigned long)secs * 1000UL) {
      int16_t gx, gy, gz;
      if (readGyro(gx, gy, gz)) {
        Serial.print(F("G ")); Serial.print(gx); Serial.print(' '); Serial.print(gy); Serial.print(' '); Serial.println(gz);
      }
      delay(100);
    }
    Serial.println(F("DONE"));
  } else if (c == 'U') {
    for (int i = 0; i < 10; i++) {
      digitalWrite(13, LOW); delayMicroseconds(2); digitalWrite(13, HIGH); delayMicroseconds(10); digitalWrite(13, LOW);
      unsigned long w = pulseIn(12, HIGH, 25000UL);
      Serial.print(F("CM ")); Serial.println(w ? (long)(w / 58UL) : -1L);
      delay(80);
    }
    Serial.println(F("DONE"));
  }
}
