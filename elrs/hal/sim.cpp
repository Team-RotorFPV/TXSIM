// Time, interrupts, serial ports and main() for one simulated ExpressLRS device.
//
// Everything runs in one thread. An interrupt carries the time it was due, and micros()
// reports that time while it runs, so a late wake-up of this computer does not turn into
// jitter on the radio link. Interrupts run between two passes of loop().
#include "Arduino.h"
#include "EEPROM.h"
#include "LittleFS.h"
#include "Wire.h"
#include "sim.h"
#include "hwTimer.h"
#include "common.h"
#include "config.h"

#include <arpa/inet.h>
#include <cerrno>
#include <fcntl.h>
#include <map>
#include <netinet/tcp.h>
#include <poll.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <time.h>

HardwareSerial Serial(0);
EspClass ESP;
LittleFSClass LittleFS;
EEPROMClass EEPROM;
TwoWire Wire;
Air air;
double simClockRate = 1;

void setup();
void loop();

// ---------------------------------------------------------------- time and interrupts

static std::multimap<uint64_t, std::pair<uint64_t, std::function<void()>>> events;
static uint64_t tickets = 0, bootNs = 0, nowNs = 0;
static bool inInterrupt = false;
static int clockReads = 0;  // in this pass of loop()

static uint64_t clockNs() {
    timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000000ull + t.tv_nsec;
}

uint64_t simNow() { return nowNs; }

uint64_t simAt(uint64_t ns, std::function<void()> fn) {
    events.emplace(ns, std::make_pair(++tickets, std::move(fn)));
    return tickets;
}

void simCancel(uint64_t &ticket) {
    for (auto it = events.begin(); ticket && it != events.end(); ++it)
        if (it->second.first == ticket) { events.erase(it); break; }
    ticket = 0;
}

static void runInterrupts() {
    radioReceive();
    const uint64_t real = clockNs();
    while (!events.empty() && events.begin()->first <= real) {
        auto due = *events.begin();
        events.erase(events.begin());
        nowNs = std::max(nowNs, due.first);
        inInterrupt = true;
        due.second.second();
        inInterrupt = false;
        radioReceive();
    }
    nowNs = std::max(nowNs, real);
}

uint32_t micros() {
    // Time stands still during a pass of loop(), unless the firmware is waiting for it to move.
    if (!inInterrupt && ++clockReads > 200) yield();
    return (uint64_t)((nowNs - bootNs) / 1000.0 * simClockRate);
}
uint32_t millis() { return (uint64_t)((nowNs - bootNs) / 1e6 * simClockRate); }

static void sleepUntil(uint64_t ns) {
    if (!events.empty()) ns = std::min(ns, events.begin()->first);
    const uint64_t real = clockNs();
    if (ns <= real) return;
    timespec t = {(time_t)((ns - real) / 1000000000), (long)((ns - real) % 1000000000)};
    pollfd p = {radioSocket(), POLLIN, 0};
    ppoll(&p, 1, &t, nullptr);
}

void delayMicroseconds(uint32_t us) {
    if (inInterrupt) return;
    const uint64_t end = nowNs + us * 1000ull;
    do { sleepUntil(end); runInterrupts(); } while (nowNs < end);
}
void delay(uint32_t ms) { delayMicroseconds(ms * 1000); }
void yield() { delayMicroseconds(50); }

// ---------------------------------------------------------------- hwTimer, after ESP8266_hwTimer.cpp

void (*hwTimer::callbackTick)() = nullptr;
void (*hwTimer::callbackTock)() = nullptr;
volatile bool hwTimer::running = false;
volatile bool hwTimer::isTick = false;
volatile uint32_t hwTimer::HWtimerInterval = TimerIntervalUSDefault;
volatile int32_t hwTimer::PhaseShift = 0;
volatile int32_t hwTimer::FreqOffset = 0;
static uint64_t timerTicket = 0;
static double nextNs;

static void arm(void (*fn)()) { timerTicket = simAt((uint64_t)nextNs, fn); }

void hwTimer::init(void (*tick)(), void (*tock)()) {
    callbackTick = tick;
    callbackTock = tock;
    running = false;
}
void hwTimer::stop() {
    simCancel(timerTicket);
    running = false;
}
void hwTimer::resume() {
    if (running) return;
    isTick = false;  // tock always comes first
#if defined(TARGET_TX)
    nextNs = nowNs + HWtimerInterval * 1000.0;
#else
    nextNs = nowNs + 20000;
#endif
    running = true;
    arm(callback);
}
void hwTimer::updateInterval(uint32_t us) { HWtimerInterval = us; }
void hwTimer::phaseShift(int32_t us) {
    const int32_t limit = HWtimerInterval >> 2;
    PhaseShift = constrain(us, -limit, limit);
}
void hwTimer::callback() {
    if (!running) return;
#if defined(TARGET_TX)
    nextNs += HWtimerInterval * 1000.0 / simClockRate;
    arm(callback);
    callbackTock();
#else
    nextNs += (HWtimerInterval * 500.0 + FreqOffset * 200.0) / simClockRate;  // one step is 0.2 us
    const bool tick = isTick;
    if (!tick) {
        nextNs += PhaseShift * 1000.0;
        PhaseShift = 0;
    }
    isTick = !tick;
    arm(callback);
    tick ? callbackTick() : callbackTock();
#endif
}

// ---------------------------------------------------------------- serial ports over TCP

/** One end of a TCP connection that comes back by itself. ELRS_PORTn is "listen:PORT" or "IP:PORT". */
struct Wire_ {
    int server = -1, fd = -1;
    bool connecting = false;
    sockaddr_in to = {};
    uint64_t retryNs = 0;
    std::string out;

    void open(const char *spec) {
        const char *colon = strchr(spec, ':');
        const std::string host(spec, colon - spec);
        to.sin_family = AF_INET;
        to.sin_port = htons(atoi(colon + 1));
        if (host != "listen") { inet_pton(AF_INET, host.c_str(), &to.sin_addr); return; }
        const char *bindTo = getenv("ELRS_BIND");
        inet_pton(AF_INET, bindTo ? bindTo : "127.0.0.1", &to.sin_addr);
        server = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        int yes = 1;
        setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
        if (bind(server, (sockaddr *)&to, sizeof to) || listen(server, 1)) {
            fprintf(stderr, "Port %d: %s\n", ntohs(to.sin_port), strerror(errno));
            exit(1);
        }
    }
    void ready() {
        int yes = 1, small = 4096;  // no hidden queue of old data between the two ends
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof yes);
        setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &small, sizeof small);
    }
    void drop() { if (fd >= 0) close(fd); fd = -1; connecting = false; out.clear(); }
    bool up() {
        if (server >= 0) {
            int next = accept4(server, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
            if (next >= 0) { drop(); fd = next; ready(); }  // the newest connection wins
        } else if (fd < 0 && to.sin_port && nowNs >= retryNs) {
            retryNs = nowNs + 1000000000;
            fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
            ready();
            connecting = connect(fd, (sockaddr *)&to, sizeof to) && errno == EINPROGRESS;
        }
        if (connecting) {
            pollfd p = {fd, POLLOUT, 0};
            if (!poll(&p, 1, 0)) return false;
            int error = 0; socklen_t n = sizeof error;
            getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &n);
            if (error) { drop(); return false; }
            connecting = false;
        }
        return fd >= 0;
    }
    size_t receive(char *buf, size_t n) {
        if (!n || !up()) return 0;
        ssize_t got = recv(fd, buf, n, 0);
        if (got == 0 || (got < 0 && errno != EAGAIN && errno != EINTR)) drop();
        return got > 0 ? got : 0;
    }
    void send(const uint8_t *s, size_t n) {
        if (!up()) return;
        if (out.size() < 2048) out.append((const char *)s, n);  // a stuck reader loses data, as on a UART
        ssize_t sent = ::send(fd, out.data(), out.size(), MSG_NOSIGNAL);
        if (sent > 0) out.erase(0, sent);
        else if (sent < 0 && errno != EAGAIN) drop();
    }
};
static Wire_ wires[3];

void HardwareSerial::begin(unsigned long b, SerialConfig, SerialMode, int, bool) { baud = b; }

void HardwareSerial::pump() {
    constexpr size_t FIFO = 256;
    credit = std::min(credit + (nowNs - lastNs) * 1e-10 * baud, (double)FIFO);  // 10 bits per byte
    lastNs = nowNs;
    char buf[FIFO];
    const size_t got = wires[port].receive(buf, std::min((size_t)credit, FIFO - std::min(FIFO, rx.size())));
    credit -= got;
    rx.append(buf, got);
}
int HardwareSerial::available() { pump(); return rx.size(); }
int HardwareSerial::peek() { return available() ? (uint8_t)rx[0] : -1; }
int HardwareSerial::read() {
    if (!available()) return -1;
    const uint8_t c = rx[0];
    rx.erase(0, 1);
    return c;
}
size_t HardwareSerial::write(const uint8_t *s, size_t n) { wires[port].send(s, n); return n; }

#if defined(TARGET_TX)
// The module's USB port, where a ground station finds MAVLink. An ESP8285 module has none,
// the larger ones do: it is the firmware's own TxUSB stream.
extern Stream *TxUSB;
void simUsbBegin() {
    static HardwareSerial usb(1);
    usb.begin(460800);
    TxUSB = &usb;
}

/** Both ends must speak the same language, so the launcher chooses it. The rest is up to the ELRS menu. */
static void chooseLink(bool firstStart) {
    extern TxConfig config;
    const char *link = getenv("ELRS_LINK");
    if (!link) return;
    const bool mavlink = !strcmp(link, "mavlink");
    for (int model = 0; model < CONFIG_TX_MODEL_CNT; model++) {  // whichever one the radio selects
        config.SetModelId(model);
        config.SetLinkMode(mavlink ? TX_MAVLINK_MODE : TX_NORMAL_MODE);
        if (!firstStart) continue;
        // Rates with room for telemetry. The firmware's own defaults leave next to none for Yaapu.
        if (mavlink) config.SetRate(enumRatetoIndexSafe(RATE_LORA_2G4_333HZ_8CH));
        else config.SetTlm(TLM_RATIO_1_4);
    }
    config.SetModelId(0);
}

// Where the simulation says how far away the receiver is: lines like "distance 120".
static void readAir() {
    static std::string line;
    char buf[128];
    line.append(buf, wires[2].receive(buf, sizeof buf));
    for (size_t end; (end = line.find('\n')) != std::string::npos; line.erase(0, end + 1)) {
        float v;
        const std::string one = line.substr(0, end);
        if (sscanf(one.c_str(), "distance %f", &v) == 1) air.distance = std::max(v, 0.5f);
        else if (sscanf(one.c_str(), "loss %f", &v) == 1) air.loss = v;
        else if (sscanf(one.c_str(), "link %f", &v) == 1) air.on = v != 0;
    }
}
#else
void simUsbBegin() {}
/**
 * The receiver would follow the transmitter into MAVLink mode by itself, but its stick output
 * only starts after a power cycle. So change the mode here, and then do that.
 */
static void chooseLink(bool) {
    extern RxConfig config;
    const char *link = getenv("ELRS_LINK");
    const eSerialProtocol wanted = link && !strcmp(link, "mavlink") ? PROTOCOL_MAVLINK : PROTOCOL_CRSF;
    if (!link || config.GetSerialProtocol() == wanted) return;
    config.SetSerialProtocol(wanted);
    config.Commit();
    ESP.restart();
}
static void readAir() {}
#endif

// ---------------------------------------------------------------- the rest of the chip

static char **args;
void EspClass::restart() { execv("/proc/self/exe", args); _exit(1); }

char *utoa(unsigned v, char *out, int base) { sprintf(out, base == 16 ? "%x" : "%u", v); return out; }
char *itoa(int v, char *out, int base) { if (base == 16) return utoa(v, out, 16); sprintf(out, "%d", v); return out; }

int main(int, char **argv) {
    args = argv;
    prctl(PR_SET_PDEATHSIG, SIGTERM);  // never outlive the launcher
    setvbuf(stdout, nullptr, _IOLBF, 0);
    bootNs = nowNs = clockNs();
    srand(bootNs);
    if (const char *ppm = getenv("ELRS_PPM")) simClockRate = 1 + atof(ppm) * 1e-6;
    for (int i = 0; i < 3; i++) {
        const char *spec = getenv(("ELRS_PORT" + std::to_string(i)).c_str());
        if (spec && strchr(spec, ':')) wires[i].open(spec);
    }
    const bool firstStart = access("eeprom.bin", F_OK) != 0;
    setup();
    simUsbBegin();
    chooseLink(firstStart);
    while (true) {
        runInterrupts();
        readAir();
        clockReads = 0;
        loop();
        sleepUntil(clockNs() + 400000);  // a pass of loop() at least every 0.4 ms
    }
}
