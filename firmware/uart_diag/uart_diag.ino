// UART diagnostic for the ESP32-CAM relay. Drives NO motor pins (all pins stay
// at their reset default: inputs). Cycles the UART through common baud rates,
// announces itself at each, and reports the exact bytes it receives, as
// brace-terminated messages (the stock relay forwards on '}').
const long BAUDS[] = {9600, 19200, 38400, 57600, 115200};
const uint8_t NB = sizeof(BAUDS) / sizeof(BAUDS[0]);
uint8_t phase = 0;
unsigned long phaseStart = 0, lastMark = 0, lastByte = 0;
char rx[48];
uint8_t n = 0;

void startPhase() {
  Serial.end();
  Serial.begin(BAUDS[phase]);
  phaseStart = millis();
  n = 0;
}

void flushRx() {
  if (!n) return;
  Serial.print(F("{\"diag\":\"rx\",\"b\":"));
  Serial.print(BAUDS[phase]);
  Serial.print(F(",\"hex\":\""));
  for (uint8_t i = 0; i < n; i++) {
    if (rx[i] < 16) Serial.print('0');
    Serial.print((uint8_t)rx[i], HEX);
  }
  Serial.print(F("\"}"));
  n = 0;
}

void setup() { startPhase(); }

void loop() {
  unsigned long now = millis();
  while (Serial.available()) {
    rx[n++] = Serial.read();
    lastByte = now;
    if (n == sizeof(rx)) flushRx();
  }
  if (n && now - lastByte > 40) flushRx();
  if (now - lastMark > 500) {
    lastMark = now;
    Serial.print(F("{\"diag\":\"mark\",\"b\":"));
    Serial.print(BAUDS[phase]);
    Serial.print(F("}"));
  }
  if (now - phaseStart > 4000) {
    flushRx();
    Serial.flush();
    phase = (phase + 1) % NB;
    startPhase();
  }
}
