// A simulated SX1280 radio chip. It replaces SX1280_hal.cpp, the SPI bus, so ExpressLRS's own
// driver gives it the same commands as the real chip. Packets travel between the two devices
// as UDP datagrams that say when, on which frequency and how they were sent.
#include "SX1280_hal.h"
#include "sim.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <random>
#include <sys/socket.h>

SX1280Hal *SX1280Hal::instance = nullptr;
extern SX1280Hal hal;

namespace {

struct Packet {
    uint32_t magic;
    uint64_t start, duration;  // ns
    uint32_t freq;             // PLL steps
    uint8_t type, mod[3], iq, length, sync[4], crcSeed[2];
    float dBm;
    Air air;
    uint8_t data[32];
} __attribute__((packed));
constexpr uint32_t MAGIC = 0x31534C45;

enum Mode { STANDBY, FS, RX, TX } mode = STANDBY;
uint8_t type, mod[3], pkt[7], syncWord[4], crcSeed[2], power, buffer[256], packetStatus[2];
uint8_t registers[0x1000];
uint32_t freq;
uint16_t irq, dioMask;
uint64_t listeningSince, txTicket;
int sock = -1;
sockaddr_in peer;
std::mt19937 rng{std::random_device{}()};
// Both ends swap packets about the same moment, so each keeps its own slow fading.
float shadow;

float gauss(float sigma) { return std::normal_distribution<float>(0, sigma)(rng); }
float uniform() { return std::uniform_real_distribution<float>(0, 1)(rng); }

double bandwidth(uint8_t code) {
    switch (code) {
    case SX1280_LORA_BW_0200: return 203125;
    case SX1280_LORA_BW_0400: return 406250;
    case SX1280_LORA_BW_0800: return 812500;
    default: return 1625000;
    }
}

/** Time on air in seconds, from the SX1280 datasheet, 7.4.4 and 7.3. */
double timeOnAir() {
    const int length = pkt[type == SX1280_PACKET_TYPE_FLRC ? 4 : 2];
    if (type == SX1280_PACKET_TYPE_FLRC) {
        const int preamble = ((pkt[0] >> 4) + 1) * 4;
        const double rate = mod[0] == SX1280_FLRC_BR_1_300_BW_1_2 ? 1.3e6 : mod[0] == SX1280_FLRC_BR_0_650_BW_0_6 ? 0.65e6 : 0.325e6;
        const double coded = (length * 8 + 24 + 6) * (mod[1] == SX1280_FLRC_CR_1_2 ? 2 : mod[1] == SX1280_FLRC_CR_3_4 ? 4 / 3.0 : 1);
        return (preamble + 32 + coded) / rate;
    }
    const int sf = mod[0] >> 4;
    const int preamble = (pkt[0] & 0x0f) << (pkt[0] >> 4);
    const int bits = std::max(0, 8 * length - 4 * sf + (sf >= 7 ? 8 : 0));
    // Coding rates 5 to 7 interleave over the whole packet, so only its end is rounded up.
    const double payload = mod[2] <= 4 ? ceil(bits / (4.0 * sf)) * (mod[2] + 4)
                                       : ceil(bits * (mod[2] == 7 ? 8 : mod[2]) / (4.0 * sf));
    const double symbols = preamble + (sf >= 7 ? 4.25 : 6.25) + 8 + payload;
    return symbols * (1 << sf) / bandwidth(mod[1]);
}

/** Weakest signal that still gets 99% of packets through, from the datasheet, in dBm. */
float sensitivity() {
    if (type == SX1280_PACKET_TYPE_FLRC) return mod[0] == SX1280_FLRC_BR_1_300_BW_1_2 ? -101 : -104;
    static const float at800[] = {-105, -108, -111, -114, -117, -120, -123, -126};
    return at800[constrain((mod[0] >> 4) - 5, 0, 7)] + 10 * log10(bandwidth(mod[1]) / 812500);
}

void raise(uint16_t flags) {
    irq |= flags;
    if (irq & dioMask) hal.IsrCallback_1();
}

void received(const Packet &p) {
#if defined(TARGET_RX)
    air = p.air;  // so the way back is the same
#endif
    // Only a radio that was already listening, the same way and on the same frequency, hears it.
    const bool flrc = type == SX1280_PACKET_TYPE_FLRC;
    if (mode != RX || p.type != type || p.length != pkt[flrc ? 4 : 2] || memcmp(p.mod, mod, 3)) return;
    if (abs((int)(p.freq - freq)) > 500 || listeningSince > p.start + p.duration / 5) return;
    if (flrc ? memcmp(p.sync, syncWord, 4) : p.iq != pkt[4]) return;
    if (!air.on) return;

    // Free-space loss at 2.44 GHz, 2 dBi antennas that never quite line up, and fading: slow from
    // the drone's body and the ground, quick because every hop frequency reflects differently.
    shadow = 0.98f * shadow + gauss(0.2f * 2.5f);
    const float fast = 10 * log10f(powf(0.93f + gauss(0.18f), 2) + powf(gauss(0.18f), 2) + 1e-6f);
    const float rssi = std::min(p.dBm - 40.2f - 20 * log10f(air.distance) - air.loss + 4 - 5 + shadow + fast, -8.0f);
    const float margin = rssi - sensitivity();
    const bool bad = uniform() < 1 / (1 + expf((margin + 1.5f) * 3));
    if (bad && uniform() < 0.5f) return;  // not even noticed

    memcpy(buffer + 0x80, p.data, sizeof p.data);
    if (bad) for (int i = 0; i < 3; i++) buffer[0x80 + rng() % p.length] ^= 1 << rng() % 8;
    const float snr = std::min(rssi + 106 + gauss(0.5f), 12.5f);
    const float raw = rssi - std::min(snr, 0.0f);  // below the noise the chip reports the noise
    packetStatus[flrc ? 1 : 0] = (uint8_t)constrain(-2 * raw, 0, 255);
    if (!flrc) packetStatus[1] = (int8_t)constrain(snr * 4, -128, 127);
    raise(SX1280_IRQ_RX_DONE | (flrc ? SX1280_IRQ_SYNCWORD_VALID | (bad || memcmp(p.crcSeed, crcSeed, 2) ? SX1280_IRQ_CRC_ERROR : 0) : 0));
}

void transmit() {
    Packet p = {};
    p.magic = MAGIC;
    p.start = simNow();
    p.duration = timeOnAir() * 1e9;
    p.freq = freq;
    p.type = type;
    p.iq = pkt[4];
    p.length = std::min<uint8_t>(pkt[type == SX1280_PACKET_TYPE_FLRC ? 4 : 2], sizeof p.data);
    memcpy(p.mod, mod, 3);
    memcpy(p.sync, syncWord, 4);
    memcpy(p.crcSeed, crcSeed, 2);
    memcpy(p.data, buffer, p.length);
    static const float amplifier = atof(getenv("ELRS_PA_GAIN") ? getenv("ELRS_PA_GAIN") : "0");
    p.dBm = power - 18 + amplifier;
    p.air = air;
    sendto(sock, &p, sizeof p, MSG_DONTWAIT, (sockaddr *)&peer, sizeof peer);
    txTicket = simAt(p.start + p.duration, [] {
        txTicket = 0;
        mode = FS;
        raise(SX1280_IRQ_TX_DONE);
    });
}

void setMode(Mode next) {
    simCancel(txTicket);
    if (next == RX) listeningSince = simNow();
    mode = next;
}

}  // namespace

int radioSocket() { return sock; }

void radioReceive() {
    Packet p;
    while (sock >= 0 && recv(sock, &p, sizeof p, MSG_DONTWAIT) == (ssize_t)sizeof p)
        if (p.magic == MAGIC) simAt(p.start + p.duration, [p] { received(p); });
}

SX1280Hal::SX1280Hal() { instance = this; }
void SX1280Hal::init() {
    // ELRS_AIR is "my port:the other one's port", both on this computer.
    int mine = 0, theirs = 0;
    const char *ports = getenv("ELRS_AIR");
    if (sock >= 0 || !ports || sscanf(ports, "%d:%d", &mine, &theirs) != 2) return;
    sock = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    sockaddr_in me = {};
    me.sin_family = peer.sin_family = AF_INET;
    me.sin_addr.s_addr = peer.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    me.sin_port = htons(mine);
    peer.sin_port = htons(theirs);
    if (bind(sock, (sockaddr *)&me, sizeof me)) { perror("radio port"); exit(1); }
}
void SX1280Hal::end() { setMode(STANDBY); }
void SX1280Hal::reset() { setMode(STANDBY); irq = 0; }
bool SX1280Hal::WaitOnBusy(SX12XX_Radio_Number_t) { return true; }
void SX1280Hal::dioISR_1() {}
void SX1280Hal::dioISR_2() {}

void SX1280Hal::WriteCommand(SX1280_RadioCommands_t c, uint8_t v, SX12XX_Radio_Number_t r, uint32_t d) { WriteCommand(c, &v, 1, r, d); }
void SX1280Hal::WriteCommand(SX1280_RadioCommands_t command, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t, uint32_t) {
    switch (command) {
    case SX1280_RADIO_SET_SLEEP:
    case SX1280_RADIO_SET_STANDBY: setMode(STANDBY); break;
    case SX1280_RADIO_SET_FS: setMode(FS); break;
    case SX1280_RADIO_SET_RX: setMode(RX); break;
    case SX1280_RADIO_SET_TX: setMode(TX); transmit(); break;
    case SX1280_RADIO_SET_PACKETTYPE: type = b[0]; break;
    case SX1280_RADIO_SET_MODULATIONPARAMS: memcpy(mod, b, 3); break;
    case SX1280_RADIO_SET_PACKETPARAMS: memcpy(pkt, b, 7); break;
    case SX1280_RADIO_SET_RFFREQUENCY:
        freq = b[0] << 16 | b[1] << 8 | b[2];
        listeningSince = simNow();
        break;
    case SX1280_RADIO_SET_TXPARAMS: power = b[0]; break;
    case SX1280_RADIO_SET_DIOIRQPARAMS: dioMask = b[2] << 8 | b[3]; break;
    case SX1280_RADIO_CLR_IRQSTATUS: irq &= ~(b[0] << 8 | b[1]); break;
    default: break;
    }
}
SX1280_RadioStatus_t SX1280Hal::ReadCommand(SX1280_RadioCommands_t command, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t) {
    memset(b, 0, size);
    switch (command) {
    case SX1280_RADIO_GET_IRQSTATUS: b[0] = irq >> 8; b[1] = irq; break;
    case SX1280_RADIO_GET_RXBUFFERSTATUS: b[0] = pkt[2]; b[1] = 0x80; break;
    case SX1280_RADIO_GET_PACKETSTATUS: memcpy(b, packetStatus, std::min<size_t>(size, 2)); break;
    case SX1280_RADIO_GET_RSSIINST: b[0] = 2 * 104; break;
    default: break;
    }
    return (SX1280_RadioStatus_t)((mode == RX ? SX1280_STATUS_CIRCUIT_MODE_RX : SX1280_STATUS_CIRCUIT_MODE_FS) | SX1280_STATUS_COMMAND_DATA_AVAILABLE);
}
void SX1280Hal::WriteRegister(uint16_t at, uint8_t v, SX12XX_Radio_Number_t r) { WriteRegister(at, &v, 1, r); }
void SX1280Hal::WriteRegister(uint16_t at, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t) {
    memcpy(registers + (at & 0xfff), b, size);
    if (at == SX1280_REG_FLRC_SYNC_WORD) memcpy(syncWord, b, 4);
    if (at == SX1280_REG_FLRC_CRC_SEED) memcpy(crcSeed, b, 2);
}
uint8_t SX1280Hal::ReadRegister(uint16_t at, SX12XX_Radio_Number_t r) { uint8_t v; ReadRegister(at, &v, 1, r); return v; }
void SX1280Hal::ReadRegister(uint16_t at, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t) {
    static const uint8_t version[] = {0xA9, 0xB7};
    if (at >= REG_LR_FIRMWARE_VERSION_MSB && at + size <= REG_LR_FIRMWARE_VERSION_MSB + 2) memcpy(b, version + at - REG_LR_FIRMWARE_VERSION_MSB, size);
    else memcpy(b, registers + (at & 0xfff), size);
}
void SX1280Hal::WriteBuffer(uint8_t at, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t) { memcpy(buffer + at, b, size); }
void SX1280Hal::ReadBuffer(uint8_t at, uint8_t *b, uint8_t size, SX12XX_Radio_Number_t) { memcpy(b, buffer + at, size); }
