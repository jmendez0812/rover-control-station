# ESP32-CAM Wi-Fi bridge

Lets the app drive the robot over your home Wi-Fi and shows the camera.

```
App ──Wi-Fi TCP :2323──► ESP32-CAM ──UART 115200──► UNO (Rover firmware, unchanged)
                          └── HTTP :81/stream (camera) · :80/ (status JSON) · rover.local
```

The UNO still enforces every safety rule (arming, 300 ms command watchdog,
1 s link timeout, e-stop latch). The bridge only relays bytes, refuses a second
app, and sends a disarm the moment the app disconnects.

**Status:** compiles (Espressif core 4.0.0, `esp32:esp32:esp32`, PSRAM enabled,
Huge APP partition). **Not yet flashed or tested on your robot.**

## 1. Your Wi-Fi details

Copy `secrets.example.h` to `secrets.h` in this folder and edit it yourself.
`secrets.h` is git-ignored. The network must be **2.4 GHz** (the ESP32 can't
join 5 GHz-only networks).

## 2. Flashing (this board has no USB port)

You need a **3.3 V USB-to-serial adapter** (CP2102, FT232RL with its jumper set
to 3.3 V, or a CH340 module with a 3.3 V option) and 4–5 jumper wires.

| Adapter | ESP32 |
|---|---|
| GND | GND |
| TX | U0RXD (GPIO3) |
| RX | U0TXD (GPIO1) |
| (power) | Leave the robot battery on, or adapter 5 V to the module's 5 V pin, never both |
| — | **GPIO0 to GND** while powering up = programming mode |

Exactly where these pins are on the Elegoo camera board must be confirmed from
a photo of the board. Never connect 5 V logic to GPIO1/GPIO3.

Then, with the robot's shield switch on **upload** (so the UNO doesn't drive the ESP32's serial pins):

```bash
# 1) back up Elegoo's stock firmware first (restorable later)
python -m esptool --port COMx --baud 460800 read_flash 0 0x400000 firmware/backup/esp32-stock-flash.bin
# 2) flash the bridge
arduino-cli compile --fqbn "esp32:esp32:esp32:PSRAM=enabled,PartitionScheme=huge_app" --upload --port COMx firmware/esp32_bridge
```

(Claude can run both steps for you once the adapter is connected.) Afterwards,
remove the GPIO0–GND wire and power-cycle.

## 3. First boot

1. Shield switch to **cam** (the ESP32 now talks to the UNO).
2. Power on. The bridge detects the camera pin map, then the UNO's serial pins.
   It only ever sends the harmless `hi` request while detecting. This takes up to
   about 15 s on the first boot and is instant afterwards.
3. Open `http://rover.local/` (or the robot's IP from your router) to see the status:
   camera model, UNO pins, Wi-Fi signal.
4. App: **Settings → Connection → Wi-Fi**, address `rover.local`, port 2323 →
   Save → Connect. **Settings → Camera:** `http://rover.local:81/stream`, MJPEG.

If the home network can't be joined, the bridge starts a WPA2 hotspot
**ROVER-SETUP** (password from `secrets.h`, at 192.168.4.1).

## Restoring the stock Elegoo firmware

```bash
python -m esptool --port COMx --baud 460800 write_flash 0 firmware/backup/esp32-stock-flash.bin
```
