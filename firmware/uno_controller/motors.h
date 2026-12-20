#pragma once
#include <Arduino.h>

// Configure pins (only when MOTOR_PINMAP_VERIFIED) and force outputs off.
void motorsInit();
// Enable/disable the driver. Disabled = STBY low and PWM 0.
void motorsEnable(bool enabled);
// Apply left/right percent (−100…100). Caller has already applied caps and guards.
void motorsWrite(int8_t leftPct, int8_t rightPct);
