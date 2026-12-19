// Settings storage: eeprom.bin in this device's folder.
#pragma once
#include "Arduino.h"
class EEPROMClass {
public:
    void begin(size_t n) {
        data.assign(n, '\xff');
        if (FILE *f = fopen("eeprom.bin", "rb")) { (void)!fread(&data[0], 1, n, f); fclose(f); }
    }
    uint8_t read(int at) { return data[at]; }
    void write(int at, uint8_t v) { data[at] = v; }
    bool commit() {
        FILE *f = fopen("eeprom.tmp", "wb");
        if (!f) return false;
        bool ok = fwrite(data.data(), 1, data.size(), f) == data.size();
        return fclose(f) == 0 && ok && rename("eeprom.tmp", "eeprom.bin") == 0;
    }
private:
    std::string data;
};
extern EEPROMClass EEPROM;
