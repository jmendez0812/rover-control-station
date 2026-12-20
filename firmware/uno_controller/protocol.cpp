#include "protocol.h"

static int8_t hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;  // lower-case hex is rejected on purpose: the spec mandates upper case
}

const Field* Frame::find(const char* key) const {
  for (uint8_t i = 0; i < count; i++) {
    if (strcmp(fields[i].key, key) == 0) return &fields[i];
  }
  return nullptr;
}

bool Frame::getNum(const char* key, long& out) const {
  const Field* f = find(key);
  if (!f || f->isStr) return false;
  out = f->num;
  return true;
}

const char* Frame::getStr(const char* key) const {
  const Field* f = find(key);
  return (f && f->isStr) ? f->str : nullptr;
}

// Strict parser for {"k":v,...}: no whitespace, no nesting, no escapes.
static bool parsePayload(const char* p, uint8_t len, Frame& out) {
  out.count = 0;
  uint8_t i = 0;
  if (len < 2 || p[i++] != '{') return false;
  if (p[len - 1] != '}') return false;

  while (true) {
    if (out.count >= MAX_FIELDS) return false;
    Field& f = out.fields[out.count];

    if (i >= len || p[i++] != '"') return false;
    uint8_t k = 0;
    while (i < len && p[i] != '"') {
      char c = p[i++];
      if (k >= MAX_KEY_LEN || c < 'a' || c > 'z') return false;
      f.key[k++] = c;
    }
    if (k == 0 || i >= len) return false;
    f.key[k] = '\0';
    i++;
    if (i >= len || p[i++] != ':') return false;

    for (uint8_t d = 0; d < out.count; d++) {
      if (strcmp(out.fields[d].key, f.key) == 0) return false;
    }

    if (i >= len) return false;
    if (p[i] == '"') {
      i++;
      uint8_t s = 0;
      while (i < len && p[i] != '"') {
        char c = p[i++];
        if (s >= MAX_STR_LEN || c == '\\' || c < 0x20 || c > 0x7E) return false;
        f.str[s++] = c;
      }
      if (i >= len) return false;
      f.str[s] = '\0';
      f.isStr = true;
      i++;
    } else {
      bool neg = false;
      if (p[i] == '-') { neg = true; i++; }
      uint8_t digits = 0;
      long v = 0;
      while (i < len && p[i] >= '0' && p[i] <= '9') {
        if (++digits > MAX_DIGITS) return false;
        v = v * 10 + (p[i++] - '0');
      }
      if (digits == 0) return false;
      f.num = neg ? -v : v;
      f.isStr = false;
    }
    out.count++;

    if (i >= len) return false;
    char sep = p[i++];
    if (sep == ',') continue;
    if (sep == '}' && i == len) return true;
    return false;
  }
}

static bool printableXor(const char* p, uint8_t len, uint8_t& cs) {
  cs = 0;
  for (uint8_t i = 0; i < len; i++) {
    char c = p[i];
    if (c < 0x20 || c > 0x7E) return false;
    cs ^= (uint8_t)c;
  }
  return true;
}

bool decodeLine(const char* line, uint8_t len, Frame& out) {
  if (len < 5) return false;
  uint8_t star = len - 3;
  if (line[star] != '*') return false;
  if (star > MAX_PAYLOAD) return false;
  int8_t hi = hexVal(line[star + 1]);
  int8_t lo = hexVal(line[star + 2]);
  if (hi < 0 || lo < 0) return false;
  uint8_t cs;
  if (!printableXor(line, star, cs)) return false;
  if (cs != (uint8_t)((hi << 4) | lo)) return false;
  return parsePayload(line, star, out);
}

bool hasBracedSuffix(const char* b, uint8_t len) {
  if (len < BRACED_SUFFIX_LEN + 2) return false;
  const char* s = b + len - BRACED_SUFFIX_LEN;
  return s[0] == ',' && s[1] == '"' && s[2] == 'x' && s[3] == '"' && s[4] == ':' && s[5] == '"' &&
         s[8] == '"' && s[9] == '}';
}

bool decodeBraced(char* b, uint8_t len, Frame& out) {
  if (!hasBracedSuffix(b, len)) return false;
  uint8_t cut = len - BRACED_SUFFIX_LEN;      // index of the ',' before "x"
  uint8_t canonLen = cut + 1;                 // payload with '}' in place of ','
  if (canonLen > MAX_PAYLOAD) return false;
  int8_t hi = hexVal(b[cut + 6]);
  int8_t lo = hexVal(b[cut + 7]);
  if (hi < 0 || lo < 0) return false;
  char saved = b[cut];
  b[cut] = '}';
  uint8_t cs;
  bool ok = printableXor(b, canonLen, cs) && cs == (uint8_t)((hi << 4) | lo) && parsePayload(b, canonLen, out);
  b[cut] = saved;
  return ok;
}

// ------------------------------------------------------------ reply framing
static bool braced_ = false;
void setBracedReplies(bool braced) { braced_ = braced; }
bool bracedReplies() { return braced_; }

// ---------------------------------------------------------------- TX queue
// 256-byte ring with uint8_t indices: wrap-around is free.
static char txRing[256];
static uint8_t txHead = 0, txTail = 0;
static uint16_t txDrops = 0;

uint8_t txFree() { return 255 - (uint8_t)(txHead - txTail); }
uint16_t txDropped() { return txDrops; }
void txReset() { txHead = txTail = 0; }

void txPump() {
  while (txHead != txTail && Serial.availableForWrite() > 0) {
    Serial.write(txRing[txTail++]);
  }
}

// ------------------------------------------------------------- FrameWriter
static char fbuf[224];
static uint8_t flen = 0;
static bool fover = false;

void FrameWriter::rawChar(char c) {
  cs_ ^= (uint8_t)c;
  if (flen < sizeof(fbuf)) fbuf[flen++] = c;
  else fover = true;
}

void FrameWriter::raw(const char* s) {
  while (*s) rawChar(*s++);
}

void FrameWriter::begin() {
  cs_ = 0;
  first_ = true;
  flen = 0;
  fover = false;
  rawChar('{');
}

void FrameWriter::keyPrefix(const char* key) {
  if (!first_) rawChar(',');
  first_ = false;
  rawChar('"');
  raw(key);
  raw("\":");
}

void FrameWriter::str(const char* key, const char* value) {
  keyPrefix(key);
  rawChar('"');
  raw(value);
  rawChar('"');
}

void FrameWriter::num(const char* key, long value) {
  keyPrefix(key);
  char buf[12];
  ltoa(value, buf, 10);
  raw(buf);
}

static void appendRaw(const char* s) {
  while (*s) {
    if (flen < sizeof(fbuf)) fbuf[flen++] = *s;
    else fover = true;
    s++;
  }
}

void FrameWriter::end() {
  static const char HEX_DIGITS[] = "0123456789ABCDEF";
  uint8_t cs = cs_ ^ (uint8_t)'}';  // checksum of the canonical payload {...}
  char hex[3] = {HEX_DIGITS[cs >> 4], HEX_DIGITS[cs & 0x0F], 0};
  if (braced_) {
    appendRaw(",\"x\":\"");
    appendRaw(hex);
    appendRaw("\"}");
  } else {
    appendRaw("}*");
    appendRaw(hex);
    appendRaw("\n");
  }
  if (fover || flen > txFree()) {
    txDrops++;
    return;
  }
  for (uint8_t i = 0; i < flen; i++) txRing[txHead++] = fbuf[i];
  txPump();
}
