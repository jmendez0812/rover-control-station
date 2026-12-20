// Motor pin probe — commissioning tool. Wheels must be OFF THE GROUND.
// Does nothing until it receives a command over serial (115200). Every pulse
// is time-limited and ends with all probed pins LOW.
//
//   T <en> <in1> <in2> <ms> <pwm>   en = PWM/enable pin, in1 driven HIGH,
//                                   in2 driven LOW (255 = none), stby pin 3 HIGH
//                                   only when en != 3. Max 2000 ms, max pwm 150.
//   S                               all pins 2..13 LOW (stop)
const uint8_t STBY = 3;

void allLow() {
  for (uint8_t p = 2; p <= 13; p++) { pinMode(p, OUTPUT); digitalWrite(p, LOW); }
}

void setup() {
  allLow();
  Serial.begin(115200);
  Serial.println(F("PROBE READY"));
}

void loop() {
  if (!Serial.available()) return;
  char c = Serial.read();
  if (c == 'S') { allLow(); Serial.println(F("STOPPED")); return; }
  if (c != 'T') return;
  int en = Serial.parseInt(), in1 = Serial.parseInt(), in2 = Serial.parseInt();
  long ms = Serial.parseInt(); int pwm = Serial.parseInt();
  if (en < 2 || en > 13 || in1 < 2 || in1 > 13) { Serial.println(F("BAD PIN")); return; }
  if (ms > 2000) ms = 2000;
  if (pwm > 150) pwm = 150;
  allLow();
  if (en != STBY) digitalWrite(STBY, HIGH);   // TB6612 standby pin
  digitalWrite(in1, HIGH);
  if (in2 >= 2 && in2 <= 13) digitalWrite(in2, LOW);
  analogWrite(en, pwm);
  Serial.print(F("PULSE en=")); Serial.print(en); Serial.print(F(" in1=")); Serial.print(in1);
  Serial.print(F(" in2=")); Serial.println(in2);
  delay(ms);
  allLow();
  Serial.println(F("DONE"));
}
