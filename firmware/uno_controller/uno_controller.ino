// =============================================================================
//  Rover controller firmware — Arduino UNO R3
//  Protocol: Rover Link v1 (docs/PROTOCOL.md)
//
//  Safety model
//   * Boots DISARMED with the motor driver in standby.
//   * Moves only while ARMED and fed fresh `drv` commands (command watchdog).
//   * Link timeout (no valid frame for LINK_TIMEOUT_MS) → motors off + DISARMED.
//   * `est` latches ESTOP; only `clr` (→ DISARMED) or a power cycle clears it.
//   * Malformed frames are counted and ignored; they can never cause motion.
//   * With MOTOR_PINMAP_VERIFIED == 0, motor pins are never driven and arming is refused.
// =============================================================================
#include "config.h"
#include "protocol.h"
#include "motors.h"
#include "sensors.h"
#include <Servo.h>
#if ENABLE_AVR_WDT
#include <avr/wdt.h>
#endif

enum State : uint8_t { ST_DISARMED, ST_ARMED, ST_ESTOP };

static State state = ST_DISARMED;
static int8_t cmdL = 0, cmdR = 0;      // last accepted drv command
static int8_t outL = 0, outR = 0;      // what is actually applied
static uint16_t lastDrvSeq = 0;
static unsigned long lastDrvMs = 0, lastRxMs = 0, lastTelMs = 0, lastErrMs = 0, lastFrameErrMs = 0;

// Link speed (see serviceBaud): USB at SERIAL_BAUD or the Elegoo relay at RELAY_BAUD.
static const uint32_t BAUDS[2] = {SERIAL_BAUD, RELAY_BAUD};
static uint8_t baudIdx = 0;
static bool baudLocked = false;
static unsigned long lastValidMs = 0, lastBaudSwitchMs = 0;

static uint16_t watchdogMs = DEFAULT_WATCHDOG_MS;
static uint16_t telemetryMs = DEFAULT_TELEMETRY_MS;
static uint8_t guardCm = 0;
static uint8_t maxPct = MAX_MOTOR_PCT;

static uint8_t faults = 0;             // bits reported (and cleared) in each tel
static uint16_t badFrames = 0, wdTrips = 0;
static bool guardBlocking = false;

static char rxBuf[MAX_PAYLOAD + 4];
static uint8_t rxLen = 0;
static bool rxOverflow = false;
static Frame frame;
static FrameWriter out;

#define F_WD    0x01
#define F_GUARD 0x02
#define F_OVF   0x04
#define F_BAD   0x08

// ------------------------------------------------------------------ replies
static void sendHello() {
  out.begin();
  out.str("t", "hello");
  out.num("pv", PROTOCOL_VERSION);
  out.str("fw", FW_VERSION);
  out.str("hw", HW_PROFILE);
  out.num("mot", MOTOR_PINMAP_VERIFIED);
  out.num("imu", imuPresent() ? 1 : 0);
  out.num("wd", watchdogMs);
  out.num("mx", maxPct);
  out.num("tp", telemetryMs);
  out.num("gd", guardCm);
  out.end();
}

static void sendAck(long seq, const char* type) {
  out.begin();
  out.str("t", "ack");
  out.num("s", seq);
  out.str("c", type);
  out.end();
}

static void sendErr(long seq, const char* type, const char* code) {
  out.begin();
  out.str("t", "err");
  out.num("s", seq);
  out.str("c", type);
  out.str("e", code);
  out.end();
}

// Rejected drv commands arrive at 20 Hz; report at most one error per 500 ms.
static void sendErrLimited(long seq, const char* type, const char* code, unsigned long now) {
  if (now - lastErrMs < 500) return;
  lastErrMs = now;
  sendErr(seq, type, code);
}

static void sendEvt(const char* code) {
  out.begin();
  out.str("t", "evt");
  out.str("e", code);
  out.end();
}

static void sendTelemetry(unsigned long now) {
  // Only once a host is talking at a known speed, and only if the queue can take
  // a whole frame: on a slow link telemetry self-throttles instead of backing up.
  if (!baudLocked || txFree() < 230) return;
  int16_t ax, ay, az, gz;
  bool imuOk = imuRead(ax, ay, az, gz);
  out.begin();
  out.str("t", "tel");
  out.num("ms", (long)now);
  out.str("st", state == ST_ARMED ? "A" : (state == ST_ESTOP ? "E" : "D"));
  out.num("l", outL);
  out.num("r", outR);
  out.num("ls", lastDrvSeq);
  out.num("vb", analogRead(PIN_BATTERY));
  out.num("us", ultrasonicCm(now));
  out.num("la", analogRead(PIN_LINE_L));
  out.num("lm", analogRead(PIN_LINE_M));
  out.num("lr", analogRead(PIN_LINE_R));
  if (imuOk) {
    out.num("gz", gz);
    out.num("ax", ax);
    out.num("ay", ay);
    out.num("az", az);
  }
  if (gyroOk()) out.num("hd", (long)lroundf(headingDeg()));
  out.num("f", faults | (guardBlocking ? F_GUARD : 0));
  out.num("bad", badFrames);
  out.num("wdc", wdTrips);
  out.end();
  faults = 0;
}

// ---------------------------------------------------------------- outputs
static void stopMotion() {
  cmdL = 0;
  cmdR = 0;
}

static void enterDisarmed() {
  stopMotion();
  state = ST_DISARMED;
  motorsEnable(false);
}

static void enterEstop() {
  stopMotion();
  state = ST_ESTOP;
  motorsEnable(false);
}

static int8_t capPct(int8_t v) {
  if (v > (int8_t)maxPct) return maxPct;
  if (v < -(int8_t)maxPct) return -(int8_t)maxPct;
  return v;
}

// ------------------------------------------------------- straight assist
// While both sides are commanded equally (driving straight), hold the heading
// captured at the start of the straight segment by nudging the sides apart.
// Limited authority; disengages (and reports) if the error ever gets large.
static bool assistEnabled = false;   // `cfg as` (off at boot)
static bool assistActive = false;
static bool assistTripped = false;
static float assistTarget = 0.0f;
#define F_ASSIST 0x10

static float wrap180(float a) {
  while (a > 180.0f) a -= 360.0f;
  while (a < -180.0f) a += 360.0f;
  return a;
}

static void straightAssist(int8_t& l, int8_t& r) {
  bool straight = assistEnabled && l == r && l != 0 && gyroOk();
  if (!straight) {
    assistActive = false;
    assistTripped = false;
    return;
  }
  if (!assistActive) {
    assistActive = true;
    assistTarget = headingDeg();
  }
  if (assistTripped) return;
  float err = wrap180(headingDeg() - assistTarget);  // > 0: drifted counter-clockwise (left)
  if (fabs(err) > ASSIST_TRIP_DEG) {
    assistTripped = true;
    faults |= F_ASSIST;
    sendEvt("astrip");
    return;
  }
  // Drifted left → speed up the left side, slow the right (yaw rate ∝ right − left, either direction).
  int16_t c = (int16_t)lroundf(err * ASSIST_KP);
  if (c > ASSIST_MAX_PCT) c = ASSIST_MAX_PCT;
  if (c < -ASSIST_MAX_PCT) c = -ASSIST_MAX_PCT;
  l = capPct((int8_t)constrain((int16_t)l + c, -100, 100));
  r = capPct((int8_t)constrain((int16_t)r - c, -100, 100));
}

// ------------------------------------------------------------- radar scan
// Sweeps the ultrasonic on its pan servo while the motors are held at zero.
enum ScanPhase : uint8_t { SC_IDLE, SC_SETTLE, SC_MEASURE, SC_RETURN };
static ScanPhase scanPhase = SC_IDLE;
static int16_t scanAngle = 0;
static unsigned long scanT = 0;
static Servo scanServo;

static bool scanning() { return scanPhase != SC_IDLE; }

static void sendScanPoint(int16_t a, int16_t d) {
  out.begin();
  out.str("t", "sc");
  out.num("a", a);
  out.num("d", d);
  out.end();
}

static void startScan(unsigned long now) {
  scanServo.attach(PIN_SERVO);
  scanAngle = SCAN_FROM_DEG;
  scanServo.write(scanAngle);
  scanPhase = SC_SETTLE;
  scanT = now;
}

static void scanService(unsigned long now) {
  switch (scanPhase) {
    case SC_IDLE:
      return;
    case SC_SETTLE:
      if (now - scanT >= SCAN_SETTLE_MS) {
        scanPhase = SC_MEASURE;
        scanT = now;
      }
      return;
    case SC_MEASURE: {
      int16_t d = ultrasonicFreshCm(scanT);
      bool timedOut = now - scanT >= SCAN_MEASURE_MS;
      if (d == -2 && !timedOut) return;
      sendScanPoint(scanAngle, d == -2 ? -1 : d);
      scanAngle -= SCAN_STEP_DEG;
      if (scanAngle < SCAN_TO_DEG) {
        scanServo.write(SERVO_CENTER_DEG);
        scanPhase = SC_RETURN;
      } else {
        scanServo.write(scanAngle);
        scanPhase = SC_SETTLE;
      }
      scanT = now;
      return;
    }
    case SC_RETURN:
      if (now - scanT >= 400) {
        scanServo.detach();
        scanPhase = SC_IDLE;
        ultrasonicInvalidate();  // side-facing readings must not feed the collision guard
        sendScanPoint(-1, -1);  // end of sweep; sensor facing forward again
      }
      return;
  }
}

static void applyOutputs(unsigned long now) {
  int8_t l = 0, r = 0;
  bool blocking = false;
  if (state == ST_ARMED && !scanning()) {
    l = capPct(cmdL);
    r = capPct(cmdR);
    straightAssist(l, r);
    if (guardCm > 0 && (int16_t)l + (int16_t)r > 0) {
      int16_t d = ultrasonicCm(now);
      // Fail safe: an invalid or stale reading blocks forward motion too.
      if (d < 0 || d < guardCm) {
        l = 0;
        r = 0;
        blocking = true;
      }
    }
  }
  if (blocking && !guardBlocking) sendEvt("guard");
  guardBlocking = blocking;
  outL = l;
  outR = r;
  motorsWrite(l, r);
}

// ---------------------------------------------------------------- commands
static void handleFrame(unsigned long now) {
  lastRxMs = now;  // any well-formed frame proves the host is alive

  const char* t = frame.getStr("t");
  long seq;
  if (!t) {
    sendErr(-1, "", "field");
    return;
  }
  if (!frame.getNum("s", seq) || seq < 0 || seq > 65535) {
    sendErr(-1, t, "field");
    return;
  }

  if (strcmp(t, "drv") == 0) {
    long l, r;
    if (!frame.getNum("l", l) || !frame.getNum("r", r)) { sendErr(seq, t, "field"); return; }
    if (l < -100 || l > 100 || r < -100 || r > 100) { sendErr(seq, t, "range"); return; }
    if (state == ST_ESTOP) { sendErrLimited(seq, t, "estop", now); return; }
    if (state != ST_ARMED) { sendErrLimited(seq, t, "armed", now); return; }
    cmdL = (int8_t)l;
    cmdR = (int8_t)r;
    lastDrvMs = now;
    lastDrvSeq = (uint16_t)seq;
  } else if (strcmp(t, "png") == 0) {
    out.begin();
    out.str("t", "pong");
    out.num("s", seq);
    out.num("ms", (long)now);
    out.end();
  } else if (strcmp(t, "stp") == 0) {
    stopMotion();
    applyOutputs(now);
    sendAck(seq, t);
  } else if (strcmp(t, "est") == 0) {
    enterEstop();
    applyOutputs(now);
    sendAck(seq, t);
  } else if (strcmp(t, "arm") == 0) {
    if (!MOTOR_PINMAP_VERIFIED) { sendErr(seq, t, "mot"); return; }
    if (state == ST_ESTOP) { sendErr(seq, t, "estop"); return; }
    if (state == ST_DISARMED) {
      stopMotion();
      lastDrvMs = now;
      state = ST_ARMED;
      motorsEnable(true);
    }
    sendAck(seq, t);
  } else if (strcmp(t, "dis") == 0) {
    if (state == ST_ARMED) enterDisarmed();
    else stopMotion();
    applyOutputs(now);
    sendAck(seq, t);
  } else if (strcmp(t, "clr") == 0) {
    if (state != ST_ESTOP) { sendErr(seq, t, "state"); return; }
    enterDisarmed();
    sendAck(seq, t);
  } else if (strcmp(t, "scn") == 0) {
    // Only from standstill: the sensor points sideways during the sweep.
    if (scanning() || outL != 0 || outR != 0) { sendErr(seq, t, "state"); return; }
    sendAck(seq, t);
    startScan(now);
  } else if (strcmp(t, "cfg") == 0) {
    const char* k = frame.getStr("k");
    long v;
    if (!k || !frame.getNum("v", v)) { sendErr(seq, t, "field"); return; }
    if (strcmp(k, "wd") == 0) {
      if (v < 100 || v > 1000) { sendErr(seq, t, "range"); return; }
      watchdogMs = (uint16_t)v;
    } else if (strcmp(k, "gd") == 0) {
      if (v != 0 && (v < 5 || v > 100)) { sendErr(seq, t, "range"); return; }
      guardCm = (uint8_t)v;
    } else if (strcmp(k, "as") == 0) {
      if (v < 0 || v > 1) { sendErr(seq, t, "range"); return; }
      assistEnabled = v == 1;
    } else if (strcmp(k, "mx") == 0) {
      if (v < 0 || v > MAX_MOTOR_PCT) { sendErr(seq, t, "range"); return; }
      maxPct = (uint8_t)v;
    } else if (strcmp(k, "tp") == 0) {
      if (v < 50 || v > 1000) { sendErr(seq, t, "range"); return; }
      telemetryMs = (uint16_t)v;
    } else {
      sendErr(seq, t, "range");
      return;
    }
    sendAck(seq, t);
  } else if (strcmp(t, "hi") == 0) {
    sendHello();
  } else {
    sendErr(seq, t, "type");
  }
}

// ------------------------------------------------------------- link speed
// One firmware serves USB (115200) and the stock Elegoo ESP32 relay (9600):
// until a valid frame arrives the UART alternates between the two; the first
// valid frame locks the speed; silence for BAUD_UNLOCK_MS resumes scanning.
static void serviceBaud(unsigned long now) {
  if (baudLocked) {
    if (now - lastValidMs > BAUD_UNLOCK_MS) {
      baudLocked = false;
      lastBaudSwitchMs = now;
    }
    return;
  }
  if (state == ST_ARMED) return;  // unreachable: the 1 s link timeout disarms first
  if (now - lastBaudSwitchMs >= BAUD_SCAN_MS) {
    baudIdx ^= 1;
    txReset();
    Serial.flush();
    Serial.end();
    Serial.begin(BAUDS[baudIdx]);
    rxLen = 0;
    rxOverflow = false;
    lastBaudSwitchMs = now;
  }
}

static void frameError(unsigned long now) {
  badFrames++;
  faults |= F_BAD;
  if (now - lastFrameErrMs >= 250) {
    lastFrameErrMs = now;
    sendErr(-1, "", "frame");
  }
}

static void onValidFrame(bool braced, unsigned long now) {
  setBracedReplies(braced);  // answer in the framing the host is using
  lastValidMs = now;
  baudLocked = true;
  handleFrame(now);
}

static void readSerial(unsigned long now) {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '{') {
      // A frame always starts with '{' and never contains another: resync here,
      // discarding any partial or foreign bytes (relay heartbeats, line noise).
      if (rxOverflow) {
        faults |= F_OVF;
        badFrames++;
      }
      rxLen = 0;
      rxOverflow = false;
      rxBuf[rxLen++] = c;
    } else if (c == '}') {
      if (rxLen < sizeof(rxBuf)) rxBuf[rxLen++] = c;
      else rxOverflow = true;
      // Braced frames end here (the relay drops everything after '}').
      if (!rxOverflow && hasBracedSuffix(rxBuf, rxLen)) {
        if (decodeBraced(rxBuf, rxLen, frame)) onValidFrame(true, now);
        else frameError(now);
        rxLen = 0;
      }
    } else if (c == '\n') {
      if (rxOverflow) {
        faults |= F_OVF;
        badFrames++;
      } else if (rxLen > 0) {
        if (decodeLine(rxBuf, rxLen, frame)) onValidFrame(false, now);
        else frameError(now);
      }
      rxLen = 0;
      rxOverflow = false;
    } else if (c == '\r') {
      // tolerated, ignored
    } else if (rxLen < sizeof(rxBuf)) {
      rxBuf[rxLen++] = c;
    } else {
      rxOverflow = true;
    }
  }
}

// ------------------------------------------------------------------- main
void setup() {
#if ENABLE_AVR_WDT
  wdt_disable();
#endif
  motorsInit();          // first: driver to standby before anything else runs
  motorsEnable(false);
  Serial.begin(SERIAL_BAUD);
  sensorsInit();
  unsigned long now = millis();
  lastRxMs = lastDrvMs = lastTelMs = lastBaudSwitchMs = now;
  sendHello();
  sendEvt("boot");
#if ENABLE_AVR_WDT
  wdt_enable(WDTO_1S);
#endif
}

void loop() {
#if ENABLE_AVR_WDT
  wdt_reset();
#endif
  txPump();
  unsigned long now = millis();
  readSerial(now);
  now = millis();
  serviceBaud(now);
  sensorsService(now);
  gyroService(now, outL == 0 && outR == 0);
  scanService(now);

  if (state == ST_ARMED) {
    if (now - lastRxMs > LINK_TIMEOUT_MS) {
      enterDisarmed();
      sendEvt("link");
    } else if (now - lastDrvMs > watchdogMs && (cmdL != 0 || cmdR != 0)) {
      stopMotion();
      wdTrips++;
      faults |= F_WD;
      sendEvt("wd");
    }
  }

  applyOutputs(now);

  if (now - lastTelMs >= telemetryMs) {
    lastTelMs = now;
    sendTelemetry(now);
  }
  txPump();
}
