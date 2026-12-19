// The flash file system: plain files in this device's folder.
#pragma once
#include "Arduino.h"
#include <memory>
class File : public Stream {
public:
    File(FILE *f = nullptr) : f(f, [](FILE *p) { if (p) fclose(p); }) {}
    operator bool() const { return f != nullptr; }
    bool isDirectory() const { return false; }
    void close() { f.reset(); }
    size_t size() { long at = ftell(f.get()); fseek(f.get(), 0, SEEK_END); long n = ftell(f.get()); fseek(f.get(), at, SEEK_SET); return n; }
    int available() override { return f ? size() - ftell(f.get()) : 0; }
    int read() override { return f ? fgetc(f.get()) : -1; }
    int peek() override { int c = read(); if (c >= 0) ungetc(c, f.get()); return c; }
    size_t write(uint8_t c) override { return fputc(c, f.get()) >= 0; }
    using Print::write;
private:
    std::shared_ptr<FILE> f;
};
class LittleFSClass {
public:
    bool begin(bool = false) { return true; }
    void end() {}
    bool format() { remove("/options.json"); return true; }
    bool exists(const char *path) { return access(path + 1, F_OK) == 0; }
    bool remove(const char *path) { return unlink(path + 1) == 0; }
    File open(const char *path, const char *mode) { return File(fopen(path + 1, mode)); }
};
extern LittleFSClass LittleFS;
