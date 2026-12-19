// MD5 with the ESP8266 SDK's function names. ExpressLRS turns the binding phrase into an ID with it.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
typedef struct { std::string data; } md5_context_t;
inline void MD5Init(md5_context_t *c) { c->data.clear(); }
inline void MD5Update(md5_context_t *c, const uint8_t *d, size_t n) { c->data.append((const char *)d, n); }
inline void MD5Final(uint8_t out[16], md5_context_t *c) {
    static const uint8_t turn[4][4] = {{7, 12, 17, 22}, {5, 9, 14, 20}, {4, 11, 16, 23}, {6, 10, 15, 21}};
    std::string m = c->data;
    const uint64_t bits = m.size() * 8;
    m.push_back('\x80');
    while (m.size() % 64 != 56) m.push_back(0);
    m.append((const char *)&bits, 8);
    uint32_t h[4] = {0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476};
    for (size_t at = 0; at < m.size(); at += 64) {
        uint32_t w[16], a = h[0], b = h[1], d = h[3], e = h[2];
        memcpy(w, m.data() + at, 64);
        for (int i = 0; i < 64; i++) {
            uint32_t f; int g;
            if (i < 16) f = (b & e) | (~b & d), g = i;
            else if (i < 32) f = (d & b) | (~d & e), g = (5 * i + 1) % 16;
            else if (i < 48) f = b ^ e ^ d, g = (3 * i + 5) % 16;
            else f = e ^ (b | ~d), g = 7 * i % 16;
            f += a + (uint32_t)floor(fabs(sin(i + 1.0)) * 4294967296.0) + w[g];
            const int s = turn[i / 16][i % 4];
            a = d; d = e; e = b;
            b += f << s | f >> (32 - s);
        }
        h[0] += a; h[1] += b; h[2] += e; h[3] += d;
    }
    memcpy(out, h, 16);
}
