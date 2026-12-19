# Simulated ExpressLRS link

Two Linux programs, `elrs-tx` and `elrs-rx`, built from ExpressLRS 4.1.0's `tx_main.cpp` and `rx_main.cpp`. Frequency hopping, packet formats, link quality, dynamic power, MAVLink mode and the conversion to Yaapu telemetry are the firmware's own code.

| File | What it does |
| --- | --- |
| `build.sh` | Downloads the firmware source and compiles it as 32-bit, like the ESP chip |
| `run.sh` | Starts a bound pair. Its header lists the ports and settings |
| `hal/radio.cpp` | The SX1280 radio chip and the air: time on air, path loss, fading, packet loss |
| `hal/sim.cpp` | Time, interrupts and serial ports |
| `hal/Arduino.h` and the rest | The parts of the ESP8266 core that the firmware uses |

The firmware is changed in one place: where it waits for an interrupt, it now lets the simulation run.

## What is simplified

- The module is an SX1280 with one antenna, 10 to 250 mW. The receiver sends telemetry at 100 mW.
- Path loss is free space with fading. There is no terrain, no interference from Wi-Fi and no other pilots.
- The distance is measured from where the drone was first seen, with the pilot 3 m away.
- Wi-Fi, Bluetooth, firmware updates and the backpack are missing. Both ends are bound with the phrase `txsim`.

## On a real receiver

ArduPilot's serial port and the ExpressLRS link mode have to match: protocol 2 at 460800 baud for MAVLink, protocol 23 for CRSF. When this firmware's receiver changes from CRSF to MAVLink while it is running, it sends telemetry but no sticks until it is power cycled. Power cycle a real one after changing the mode, and check the sticks before flying.

Settings are kept in `~/.local/share/txsim-elrs`. Delete that folder for factory defaults.
