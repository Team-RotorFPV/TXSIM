#pragma once
class TwoWire {
public:
    void begin(int = -1, int = -1) {}
    void setClock(unsigned) {}
    void beginTransmission(int) {}
    int endTransmission(bool = true) { return 2; }
    int requestFrom(int, int) { return 0; }
    int write(int) { return 0; }
    int write(const unsigned char *, int) { return 0; }
    int readBytes(unsigned char *, int) { return 0; }
    int read() { return -1; }
    int available() { return 0; }
};
extern TwoWire Wire;
