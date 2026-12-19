#pragma once
#include "Arduino.h"
class StreamString : public Stream, public String {
public:
    size_t write(uint8_t c) override { push_back(c); return 1; }
    size_t write(const uint8_t *s, size_t n) override { append((const char *)s, n); return n; }
    int available() override { return size(); }
    int read() override { if (empty()) return -1; uint8_t c = front(); erase(0, 1); return c; }
    int peek() override { return empty() ? -1 : (uint8_t)front(); }
};
