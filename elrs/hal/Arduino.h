// Stands in for the ESP8266 Arduino core, so ExpressLRS runs as a Linux program.
#pragma once
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <endian.h>
#include <functional>
#include "md5.h"
#include <string>
#include <strings.h>
#include <sys/types.h>
#include <unistd.h>

// crsf_protocol.h leaves this one out on Linux.
static inline uint32_t htobe24(uint32_t v) { return __builtin_bswap32(v) >> 8; }

#define IRAM_ATTR
#define ICACHE_FLASH_ATTR
#define PROGMEM
#define PSTR(s) (s)
#define F(s) (s)
#define pgm_read_byte(p) (*(const uint8_t *)(p))
#define pgm_read_word(p) (*(const uint16_t *)(p))
#define pgm_read_dword(p) (*(const uint32_t *)(p))
#define memcpy_P memcpy
#define strlen_P strlen
#define HIGH 1
#define LOW 0
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define INPUT_PULLDOWN 3
#define CHANGE 1
#define RISING 2
#define FALLING 3
#define HEX 16
#define DEC 10
#define A0 17
#define bit(b) (1UL << (b))
#define BIT(b) (1UL << (b))
#define lowByte(w) ((uint8_t)((w) & 0xff))
#define highByte(w) ((uint8_t)((w) >> 8))
#define constrain(a, l, h) ((a) < (l) ? (l) : ((a) > (h) ? (h) : (a)))
typedef uint16_t u_int16_t;
typedef unsigned int uint;
typedef uint8_t byte;
typedef bool boolean;
typedef uint16_t word;
using std::max;
using std::min;

// Time. micros() is this device's own crystal; see sim.cpp.
uint32_t micros();
uint32_t millis();
void delay(uint32_t ms);
void delayMicroseconds(uint32_t us);
void yield();
// Interrupts only ever run between passes of loop(), so there is nothing to mask.
inline void interrupts() {}
inline void noInterrupts() {}
inline void pinMode(int, int) {}
inline void digitalWrite(int, int) {}
inline int digitalRead(int) { return HIGH; }
inline int analogRead(int) { return 0; }
inline void analogWrite(int, int) {}
inline void analogWriteFreq(int) {}
inline void attachInterrupt(int, void (*)(), int) {}
inline void detachInterrupt(int) {}
inline int digitalPinToInterrupt(int p) { return p; }
inline long map(long x, long a, long b, long c, long d) { return b == a ? c : (x - a) * (d - c) / (b - a) + c; }
inline long random(long n) { return n > 0 ? ::rand() % n : 0; }
inline long random(long a, long b) { return a + random(b - a); }
inline void randomSeed(unsigned long s) { ::srand(s); }
char *itoa(int value, char *out, int base);
char *utoa(unsigned value, char *out, int base);

class String : public std::string {
public:
    String(const char *s = "") : std::string(s ? s : "") {}
    String(const std::string &s) : std::string(s) {}
    explicit String(int v) : std::string(std::to_string(v)) {}
    explicit String(unsigned v) : std::string(std::to_string(v)) {}
    String &operator=(const char *s) { assign(s ? s : ""); return *this; }
    bool concat(const char *s) { append(s ? s : ""); return true; }
    bool concat(const String &s) { append(s); return true; }
    bool concat(char c) { push_back(c); return true; }
    bool concat(const char *s, size_t n) { append(s, n); return true; }
    bool startsWith(const String &s) const { return compare(0, s.size(), s) == 0; }
    bool equals(const String &s) const { return *this == s; }
    long toInt() const { return atol(c_str()); }
    bool isEmpty() const { return empty(); }
};

class Print {
public:
    virtual ~Print() {}
    virtual size_t write(uint8_t c) = 0;
    virtual size_t write(const uint8_t *s, size_t n) { for (size_t i = 0; i < n; i++) write(s[i]); return n; }
    size_t write(const char *s) { return write((const uint8_t *)s, strlen(s)); }
    size_t write(const char *s, size_t n) { return write((const uint8_t *)s, n); }
    virtual int availableForWrite() { return 256; }
    size_t print(const char *s) { return write(s); }
    size_t print(const String &s) { return write(s.c_str()); }
    size_t print(int v, int base = DEC) { char b[40]; return write(itoa(v, b, base)); }
    size_t println() { return write("\r\n"); }
    template <typename T> size_t println(T v) { return print(v) + println(); }
    template <typename T> size_t println(T v, int base) { return print(v, base) + println(); }
    size_t printf(const char *fmt, ...) {
        char b[512]; va_list a; va_start(a, fmt); vsnprintf(b, sizeof b, fmt, a); va_end(a); return write(b);
    }
    virtual void flush() {}
};

class Printable {
public:
    virtual size_t printTo(Print &p) const = 0;
};

class Stream : public Print {
public:
    virtual int available() = 0;
    virtual int read() = 0;
    virtual int peek() = 0;
    virtual size_t readBytes(uint8_t *buf, size_t n) {
        size_t i = 0;
        for (int c; i < n && (c = read()) >= 0; i++) buf[i] = c;
        return i;
    }
    size_t readBytes(char *buf, size_t n) { return readBytes((uint8_t *)buf, n); }
    String readString() { String s; for (int c; (c = read()) >= 0;) s.concat((char)c); return s; }
    void setTimeout(unsigned long) {}
};

enum SerialConfig { SERIAL_8N1, SERIAL_8N2, SERIAL_8E1, SERIAL_8E2 };
enum SerialMode { SERIAL_FULL, SERIAL_RX_ONLY, SERIAL_TX_ONLY };

/**
 * A UART whose wire is a TCP connection. Received bytes arrive at the baud rate
 * into a small buffer, like the real port: whoever sends too fast has to wait.
 */
class HardwareSerial : public Stream {
public:
    explicit HardwareSerial(int port) : port(port) {}
    void begin(unsigned long baud, SerialConfig = SERIAL_8N1, SerialMode = SERIAL_FULL, int = -1, bool = false);
    void end() {}
    void setRxBufferSize(size_t) {}
    void updateBaudRate(unsigned long b) { baud = b; }
    operator bool() const { return true; }
    int available() override;
    int read() override;
    int peek() override;
    size_t write(uint8_t c) override { return write(&c, 1); }
    size_t write(const uint8_t *s, size_t n) override;
    using Print::write;

private:
    void pump();
    int port;
    unsigned long baud = 115200;
    uint64_t lastNs = 0;
    double credit = 0;
    std::string rx;
};
extern HardwareSerial Serial;

class EspClass {
public:
    void restart();
    uint32_t getSketchSize() { return 0; }
    uint32_t getFreeHeap() { return 40000; }
    uint32_t getChipId() { return 0x45A51; }
    void rebootIntoUartDownloadMode() { restart(); }
    bool flashRead(uint32_t, uint32_t *d, size_t n) { memset(d, 0xff, n); return true; }
    bool flashRead(uint32_t, uint8_t *d, size_t n) { memset(d, 0xff, n); return true; }
    bool flashWrite(uint32_t, const void *, size_t) { return true; }
    bool flashEraseSector(uint32_t) { return true; }
    uint32_t getCycleCount() { return micros() * 160; }
    void wdtFeed() {}
};
extern EspClass ESP;

// The handset port's "still sending" register: never busy.
#define USS(p) 0
#define USTXC 16
#define STATION_IF 0
inline bool wifi_get_macaddr(int, uint8_t *mac) { static const uint8_t m[6] = {2, 0x54, 0x58, 0x53, 0x49, 0x4d}; memcpy(mac, m, 6); return true; }
#define RF_PRE_INIT() void sim_rf_pre_init()
inline void system_phy_set_powerup_option(int) {}
