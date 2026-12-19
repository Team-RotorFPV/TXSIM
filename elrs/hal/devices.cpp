// Parts of the module that a simulation has no use for: Wi-Fi, lights and the like.
#include "targets.h"
#include "common.h"
#include "devLED.h"
#include "devWIFI.h"

bool webserverPreventAutoStart = false;
device_t WIFI_device = {nullptr, nullptr, nullptr, nullptr, 0};
device_t RGB_device = {nullptr, nullptr, nullptr, nullptr, 0};
void setWifiUpdateMode() {}

#if defined(TARGET_RX)
// No servos: the receiver talks to a flight controller.
#include "PWM.h"
PWMController PWM;
pwm_channel_t PWMController::allocate(uint8_t, uint32_t) { return -1; }
void PWMController::release(pwm_channel_t) {}
void PWMController::setDuty(pwm_channel_t, uint16_t) {}
void PWMController::setMicroseconds(pwm_channel_t, uint16_t) {}
void PWMController::feedWatchdog() {}

// No voltage divider to calibrate, and no GPS on the receiver's own port.
#include "VbatCalibration.h"
#include "rx-serial/SerialGPS.h"
uint8_t VbatCalibration_getSourceCount() { return 0; }
bool VbatCalibration_findSource(const char *, uint8_t *) { return false; }
bool VbatCalibration_isSourceDefined(uint8_t) { return false; }
void VbatCalibration_getSourceConfig(uint8_t, voltage_source_config_t *) {}
bool VbatCalibration_sampleSource(uint8_t, int, uint8_t, voltage_source_sample_t *) { return false; }
void SerialGPS::sendQueuedData(uint32_t) {}
void SerialGPS::processBytes(uint8_t *, uint16_t) {}
#endif
