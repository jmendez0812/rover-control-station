// Candidate ESP32 camera pin maps (from the esp32-camera / Arduino CameraWebServer
// examples). The bridge tries each until one reports a working sensor; nothing
// here is assumed to match the Elegoo module. Order = most likely first.
#pragma once
#include <Arduino.h>

struct CamPins {
  const char* name;
  int8_t pwdn, reset, xclk, siod, sioc;
  int8_t y9, y8, y7, y6, y5, y4, y3, y2;
  int8_t vsync, href, pclk;
};

static const CamPins CAMERA_MODELS[] = {
  // name           pwdn reset xclk siod sioc  y9  y8  y7  y6  y5  y4  y3  y2  vsync href pclk
  {"M5STACK_WIDE",   -1,  15,  27,  22,  23,  19, 36, 18, 39,  5, 34, 35, 32,   25,  26,  21},
  {"M5STACK_PSRAM",  -1,  15,  27,  25,  23,  19, 36, 18, 39,  5, 34, 35, 32,   22,  26,  21},
  {"AI_THINKER",     32,  -1,   0,  26,  27,  35, 34, 39, 36, 21, 19, 18,  5,   25,  23,  22},
  {"WROVER_KIT",     -1,  -1,  21,  26,  27,  35, 34, 39, 36, 19, 18,  5,  4,   25,  23,  22},
  {"ESP_EYE",        -1,  -1,   4,  18,  23,  36, 37, 38, 39, 35, 14, 13, 34,    5,  27,  25},
  {"TTGO_T_JOURNAL",  0,  15,  27,  25,  23,  19, 36, 18, 39,  5, 34, 35, 17,   22,  26,  21},
};
static const uint8_t CAMERA_MODEL_COUNT = sizeof(CAMERA_MODELS) / sizeof(CAMERA_MODELS[0]);

inline bool camUsesPin(const CamPins& c, int pin) {
  const int8_t all[] = {c.pwdn, c.reset, c.xclk, c.siod, c.sioc, c.y9, c.y8, c.y7, c.y6,
                        c.y5, c.y4, c.y3, c.y2, c.vsync, c.href, c.pclk};
  for (int8_t p : all) if (p == pin) return true;
  return false;
}
