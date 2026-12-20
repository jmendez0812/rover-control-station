// Copy this file to secrets.h (same folder) and fill in your own values.
// secrets.h is git-ignored and never leaves this computer except when flashed
// to the robot. Do not paste these values into chats or issue trackers.
#pragma once

// Your home Wi-Fi network (2.4 GHz — the ESP32 cannot join 5 GHz-only networks).
#define WIFI_SSID     "your-network-name"
#define WIFI_PASSWORD "your-wifi-password"

// Fallback hotspot if the home network can't be joined within 20 s.
// Must be at least 8 characters (WPA2). Never left open.
#define ROVER_AP_PASSWORD "change-me-please"
