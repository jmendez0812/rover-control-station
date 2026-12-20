#pragma once
#include <Arduino.h>

void sensorsInit();
// Call every loop: runs the non-blocking ultrasonic state machine.
void sensorsService(unsigned long nowMs);
// Latest valid forward distance in cm, or −1 if none/stale.
int16_t ultrasonicCm(unsigned long nowMs);

// Distance from a reading taken after `sinceMs`: cm, or -2 if none yet (still waiting).
int16_t ultrasonicFreshCm(unsigned long sinceMs);
// Forget the last reading (e.g. it was taken while the sensor pointed sideways).
void ultrasonicInvalidate();

// Heading tracking from the gyro (counter-clockwise positive, degrees, wraps ±180).
// Call every loop; `stationary` lets it learn the gyro's resting drift.
void gyroService(unsigned long nowMs, bool stationary);
float headingDeg();
bool gyroOk();

bool imuPresent();
// Reads accel + gyro Z. Returns false (and leaves outputs untouched) on I²C error.
bool imuRead(int16_t& ax, int16_t& ay, int16_t& az, int16_t& gz);
