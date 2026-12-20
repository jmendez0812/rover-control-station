// =============================================================================
//  Rover Wi-Fi bridge — ESP32-CAM on the Elegoo Smart Robot Car V4.0
//
//  * Joins your home Wi-Fi (secrets.h); falls back to a WPA2 hotspot "ROVER-SETUP".
//  * TCP :2323  — transparent byte relay between ONE app and the UNO's UART
//                 (Rover Link v1 frames pass through untouched; the UNO enforces
//                 every safety rule). When the app disconnects, the bridge
//                 immediately sends a `dis` (disarm) frame to the UNO.
//  * HTTP :81/stream — MJPEG camera stream for the app's Camera screen.
//  * HTTP :80/       — JSON status (detected pins, Wi-Fi, client).
//  * mDNS: rover.local
//
//  Nothing about this board is assumed: on first boot it detects which camera
//  pin map works and which GPIOs reach the UNO (by listening for the UNO's
//  telemetry, then sending only the harmless `hi` request), and stores the
//  result. Hold BOOT/GPIO0 low during reset is NOT needed for normal use.
// =============================================================================
#include <WiFi.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "camera_models.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy secrets.example.h to secrets.h and fill in your Wi-Fi details (see firmware/esp32_bridge/README.md)."
#endif

#define BRIDGE_PORT   2323
#define UNO_BAUD      115200
#define HOSTNAME      "rover"
#define FW_VERSION    "0.1.0"

static Preferences prefs;
static HardwareSerial& uno = Serial2;
static WiFiServer bridge(BRIDGE_PORT);
static WiFiClient client;
static int8_t camModel = -1;           // index into CAMERA_MODELS, -1 = none found
static int8_t unoRx = -1, unoTx = -1;   // ESP32 GPIOs wired to the UNO
static bool debugSerial = true;         // UART0 debug output, off if UART0 carries the UNO link
static bool apMode = false;

#define LOG(...) do { if (debugSerial) Serial.printf(__VA_ARGS__); } while (0)

// ------------------------------------------------------------------ protocol
static String frame(const char* payload) {
  uint8_t cs = 0;
  for (const char* p = payload; *p; p++) cs ^= (uint8_t)*p;
  char tail[6];
  snprintf(tail, sizeof(tail), "*%02X\n", cs);
  return String(payload) + tail;
}

// ------------------------------------------------------------------- camera
static bool tryCamera(const CamPins& c) {
  camera_config_t cfg = {};
  cfg.ledc_channel = LEDC_CHANNEL_0;
  cfg.ledc_timer = LEDC_TIMER_0;
  cfg.pin_d0 = c.y2; cfg.pin_d1 = c.y3; cfg.pin_d2 = c.y4; cfg.pin_d3 = c.y5;
  cfg.pin_d4 = c.y6; cfg.pin_d5 = c.y7; cfg.pin_d6 = c.y8; cfg.pin_d7 = c.y9;
  cfg.pin_xclk = c.xclk; cfg.pin_pclk = c.pclk; cfg.pin_vsync = c.vsync; cfg.pin_href = c.href;
  cfg.pin_sccb_sda = c.siod; cfg.pin_sccb_scl = c.sioc;
  cfg.pin_pwdn = c.pwdn; cfg.pin_reset = c.reset;
  cfg.xclk_freq_hz = 20000000;
  cfg.pixel_format = PIXFORMAT_JPEG;
  cfg.frame_size = psramFound() ? FRAMESIZE_VGA : FRAMESIZE_QVGA;
  cfg.jpeg_quality = 12;
  cfg.fb_count = psramFound() ? 2 : 1;
  cfg.fb_location = psramFound() ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  cfg.grab_mode = CAMERA_GRAB_LATEST;  // always the newest frame: lowest latency
  if (esp_camera_init(&cfg) != ESP_OK) {
    esp_camera_deinit();
    return false;
  }
  camera_fb_t* fb = esp_camera_fb_get();  // prove frames actually arrive
  if (!fb) {
    esp_camera_deinit();
    return false;
  }
  esp_camera_fb_return(fb);
  return true;
}

static void detectCamera() {
  int8_t cached = prefs.getChar("cam", -2);
  if (cached >= 0 && cached < CAMERA_MODEL_COUNT && tryCamera(CAMERA_MODELS[cached])) {
    camModel = cached;
    return;
  }
  for (uint8_t i = 0; i < CAMERA_MODEL_COUNT; i++) {
    LOG("camera: trying %s\n", CAMERA_MODELS[i].name);
    if (tryCamera(CAMERA_MODELS[i])) {
      camModel = i;
      prefs.putChar("cam", i);
      LOG("camera: %s works\n", CAMERA_MODELS[i].name);
      return;
    }
  }
  LOG("camera: no pin map worked; continuing without video\n");
}

// --------------------------------------------------------------- UNO serial
static bool pinFree(int pin) {
  if (pin >= 6 && pin <= 11) return false;                       // SPI flash
  if (psramFound() && (pin == 16 || pin == 17)) return false;     // PSRAM on WROVER modules
  if (camModel >= 0 && camUsesPin(CAMERA_MODELS[camModel], pin)) return false;
  return true;
}

// Listen on `rx` for the UNO's unsolicited telemetry ("t":"tel").
static bool hearsUno(int rx, uint32_t ms) {
  uno.end();
  uno.begin(UNO_BAUD, SERIAL_8N1, rx, -1);
  String buf;
  uint32_t start = millis();
  while (millis() - start < ms) {
    while (uno.available()) {
      buf += (char)uno.read();
      if (buf.indexOf("\"t\":\"tel\"") >= 0) return true;
      if (buf.length() > 400) buf.remove(0, 200);
    }
    delay(2);
  }
  return false;
}

// Send the harmless `hi` request on `tx` and wait for a hello on `rx`.
static bool unoAnswers(int rx, int tx) {
  uno.end();
  uno.begin(UNO_BAUD, SERIAL_8N1, rx, tx);
  delay(20);
  while (uno.available()) uno.read();
  uno.print(frame("{\"t\":\"hi\",\"s\":1}"));
  String buf;
  uint32_t start = millis();
  while (millis() - start < 400) {
    while (uno.available()) {
      buf += (char)uno.read();
      if (buf.indexOf("\"t\":\"hello\"") >= 0) return true;
      if (buf.length() > 600) buf.remove(0, 300);
    }
    delay(2);
  }
  return false;
}

static void detectUart() {
  int8_t cRx = prefs.getChar("rx", -1), cTx = prefs.getChar("tx", -1);
  if (cRx >= 0 && cTx >= 0 && pinFree(cRx) && pinFree(cTx) && unoAnswers(cRx, cTx)) {
    unoRx = cRx;
    unoTx = cTx;
  } else {
    // Elegoo's own firmware reportedly uses RX=33/TX=4; try those first, then the rest.
    const int8_t rxCand[] = {33, 3, 13, 14, 16, 2, 12, 15, 32, 34, 35, 36, 39, 4, 1};
    const int8_t txCand[] = {4, 1, 13, 14, 17, 12, 15, 2, 32, 33, 3};
    for (int8_t rx : rxCand) {
      if (!pinFree(rx)) continue;
      LOG("uart: listening on GPIO%d\n", rx);
      if (!hearsUno(rx, 350)) continue;
      for (int8_t tx : txCand) {
        if (tx == rx || !pinFree(tx) || tx >= 34) continue;  // 34-39 are input-only
        if (unoAnswers(rx, tx)) {
          unoRx = rx;
          unoTx = tx;
          break;
        }
      }
      if (unoRx >= 0) break;
    }
    if (unoRx >= 0) {
      prefs.putChar("rx", unoRx);
      prefs.putChar("tx", unoTx);
    }
  }
  if (unoRx < 0) {
    uno.end();
    LOG("uart: UNO not found. Is the shield switch on \"cam\" and the Rover firmware on the UNO?\n");
    return;
  }
  uno.end();
  uno.setRxBufferSize(1024);
  uno.begin(UNO_BAUD, SERIAL_8N1, unoRx, unoTx);
  LOG("uart: UNO on RX=GPIO%d TX=GPIO%d\n", unoRx, unoTx);
  // Debug output on UART0 would corrupt the link if the UNO is wired to GPIO1/3.
  if (unoRx == 3 || unoTx == 1 || unoRx == 1 || unoTx == 3) debugSerial = false;
}

// --------------------------------------------------------------------- HTTP
static esp_err_t statusHandler(httpd_req_t* req) {
  char json[400];
  snprintf(json, sizeof(json),
           "{\"fw\":\"%s\",\"wifi\":\"%s\",\"ip\":\"%s\",\"rssi\":%d,\"camera\":\"%s\",\"unoRx\":%d,\"unoTx\":%d,"
           "\"client\":%s,\"psram\":%s,\"port\":%d}",
           FW_VERSION, apMode ? "hotspot ROVER-SETUP" : WIFI_SSID,
           (apMode ? WiFi.softAPIP() : WiFi.localIP()).toString().c_str(), apMode ? 0 : WiFi.RSSI(),
           camModel >= 0 ? CAMERA_MODELS[camModel].name : "none", unoRx, unoTx,
           client && client.connected() ? "true" : "false", psramFound() ? "true" : "false", BRIDGE_PORT);
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, json, HTTPD_RESP_USE_STRLEN);
}

#define PART_BOUNDARY "123456789000000000000987654321"
static esp_err_t streamHandler(httpd_req_t* req) {
  if (camModel < 0) {
    httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "camera not detected");
    return ESP_FAIL;
  }
  httpd_resp_set_type(req, "multipart/x-mixed-replace;boundary=" PART_BOUNDARY);
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  char head[96];
  while (true) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) return ESP_FAIL;
    int n = snprintf(head, sizeof(head), "\r\n--" PART_BOUNDARY "\r\nContent-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n", (unsigned)fb->len);
    esp_err_t r = httpd_resp_send_chunk(req, head, n);
    if (r == ESP_OK) r = httpd_resp_send_chunk(req, (const char*)fb->buf, fb->len);
    esp_camera_fb_return(fb);
    if (r != ESP_OK) return r;  // client went away
  }
}

static void startHttp() {
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  httpd_handle_t status = nullptr, stream = nullptr;
  cfg.server_port = 80;
  cfg.ctrl_port = 32768;
  if (httpd_start(&status, &cfg) == ESP_OK) {
    httpd_uri_t u = {.uri = "/", .method = HTTP_GET, .handler = statusHandler, .user_ctx = nullptr};
    httpd_register_uri_handler(status, &u);
  }
  cfg.server_port = 81;
  cfg.ctrl_port = 32769;
  if (httpd_start(&stream, &cfg) == ESP_OK) {
    httpd_uri_t u = {.uri = "/stream", .method = HTTP_GET, .handler = streamHandler, .user_ctx = nullptr};
    httpd_register_uri_handler(stream, &u);
  }
}

// --------------------------------------------------------------------- Wi-Fi
static void startWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.setSleep(false);  // modem sleep adds 100+ ms latency spikes
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) delay(200);
  if (WiFi.status() == WL_CONNECTED) {
    LOG("wifi: joined %s as %s\n", WIFI_SSID, WiFi.localIP().toString().c_str());
  } else {
    static_assert(sizeof(ROVER_AP_PASSWORD) - 1 >= 8, "ROVER_AP_PASSWORD must be at least 8 characters");
    WiFi.mode(WIFI_AP);
    WiFi.softAP("ROVER-SETUP", ROVER_AP_PASSWORD);
    apMode = true;
    LOG("wifi: could not join %s; hotspot ROVER-SETUP at %s\n", WIFI_SSID, WiFi.softAPIP().toString().c_str());
  }
  if (MDNS.begin(HOSTNAME)) {
    MDNS.addService("rover", "tcp", BRIDGE_PORT);
    MDNS.addService("http", "tcp", 80);
  }
}

// --------------------------------------------------------------------- main
void setup() {
  Serial.begin(115200);
  delay(200);
  LOG("\nRover bridge %s\n", FW_VERSION);
  prefs.begin("rover", false);
  detectCamera();
  detectUart();
  startWifi();
  startHttp();
  bridge.begin();
  bridge.setNoDelay(true);
}

static void onClientGone() {
  // Don't wait for the UNO's 1 s link timeout: disarm now.
  if (unoRx >= 0) uno.print(frame("{\"t\":\"dis\",\"s\":0}"));
  LOG("bridge: client disconnected, UNO disarmed\n");
}

void loop() {
  // One controlling app at a time: a second connection is refused.
  WiFiClient incoming = bridge.accept();
  if (incoming) {
    if (client && client.connected()) {
      incoming.stop();
    } else {
      client = incoming;
      client.setNoDelay(true);
      while (unoRx >= 0 && uno.available()) uno.read();  // drop stale telemetry
      LOG("bridge: client %s connected\n", client.remoteIP().toString().c_str());
    }
  }

  static bool hadClient = false;
  bool has = client && client.connected();
  if (hadClient && !has) {
    client.stop();
    onClientGone();
  }
  hadClient = has;

  uint8_t buf[256];
  if (has) {
    int n = client.available();
    if (n > 0) {
      n = client.read(buf, min(n, (int)sizeof(buf)));
      if (n > 0 && unoRx >= 0) uno.write(buf, n);
    }
  }
  if (unoRx >= 0) {
    int n = uno.available();
    if (n > 0) {
      n = uno.readBytes(buf, min(n, (int)sizeof(buf)));
      if (has) client.write(buf, n);  // with no client, telemetry is discarded
    }
  }
  delay(1);
}
