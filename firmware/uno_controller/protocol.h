// Rover Link protocol v1 — framing and flat-JSON parsing for the UNO.
// Spec: docs/PROTOCOL.md. Keep in sync with src/shared/protocol/.
//
// Two framings carry the same flat-JSON payload and XOR checksum:
//   line   : {"t":"hi","s":1}*1D\n          (USB)
//   braced : {"t":"hi","s":1,"x":"1D"}      (stock Elegoo ESP32 relay, which only
//                                            forwards the {...} part)
// The checksum is always over the canonical payload {...} without the x field.
#pragma once
#include <Arduino.h>

#define MAX_PAYLOAD   96   // host → robot canonical payload bytes
#define MAX_FIELDS    6
#define MAX_KEY_LEN   4
#define MAX_STR_LEN   7
#define MAX_DIGITS    6
#define BRACED_SUFFIX_LEN 10  // ,"x":"HH"}

struct Field {
  char key[MAX_KEY_LEN + 1];
  bool isStr;
  char str[MAX_STR_LEN + 1];
  long num;
};

struct Frame {
  uint8_t count;
  Field fields[MAX_FIELDS];

  const Field* find(const char* key) const;
  bool getNum(const char* key, long& out) const;
  const char* getStr(const char* key) const;
};

// Line framing: "<payload>*HH" (no newline).
bool decodeLine(const char* line, uint8_t len, Frame& out);
// Braced framing: "{...,"x":"HH"}". The buffer is restored before returning.
bool decodeBraced(char* buf, uint8_t len, Frame& out);
// True if buf ends with a braced checksum suffix.
bool hasBracedSuffix(const char* buf, uint8_t len);

// Reply framing used by FrameWriter (follows the framing of the last valid request).
void setBracedReplies(bool braced);
bool bracedReplies();

// Non-blocking transmit queue: frames are queued whole and drained by txPump()
// so slow links (9600 baud) never stall loop(). A frame that does not fit is dropped.
void txPump();
uint8_t txFree();
uint16_t txDropped();
void txReset();

class FrameWriter {
 public:
  void begin();
  void str(const char* key, const char* value);
  void num(const char* key, long value);
  void end();

 private:
  uint8_t cs_;
  bool first_;
  void raw(const char* s);
  void rawChar(char c);
  void keyPrefix(const char* key);
};
