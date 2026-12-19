// The simulated world under one ExpressLRS device: time, interrupts and wires.
#pragma once
#include <cstdint>
#include <functional>

/** Real time in nanoseconds, the same clock in the transmitter and the receiver. */
uint64_t simNow();
/** Runs `fn` as an interrupt at `ns`. Returns a ticket for simCancel(). */
uint64_t simAt(uint64_t ns, std::function<void()> fn);
void simCancel(uint64_t &ticket);
/** This device's crystal error, as a factor on real time. */
extern double simClockRate;

/** What the air between the two antennas is like. The transmitter side is told, see sim.cpp. */
struct Air {
    float distance = 5;    // m
    float loss = 0;        // extra attenuation in dB, for obstacles or a bad antenna
    bool on = true;        // false: nothing gets through
};
extern Air air;
int radioSocket();         // file descriptor that becomes readable when a packet starts
void radioReceive();
void simUsbBegin();
