# TX16S EdgeTX Firmware Runtime (`src/firmware`)

TXSIM runs the genuine **EdgeTX v3.0.0-rc1** RadioMaster TX16S firmware compiled to WASI-threads WebAssembly (`edgetx-tx16s-simulator.wasm`) directly in the browser.

## Public Contract

Exported from [src/firmware/index.ts](../src/firmware/index.ts):

```ts
export async function startFirmware(
  lcd: HTMLCanvasElement,
  onChannels: (us: number[]) => void,
): Promise<Firmware>;
```

- `lcd`: `480 × 272` HTML canvas updated via `2d` `ImageData` from the firmware's little-endian RGB565 framebuffer (`simuLcdCopy`).
- `onChannels`: Called at **40 Hz** (`25 ms` interval) with 16 integer microsecond pulse widths (`500..2500` µs, normal `988..2012` µs) converted from EdgeTX's post-mixer `simuCopyChannelOutputs` (`Math.round(1500 + raw / 2)`).
- Returned `Firmware` handle:
  - `input(event: RadioEvent)`: Routes sticks, pots, sliders, 6-position selector, switches, keys, physical trims, rotary wheel, and LCD touch events to the firmware.
  - `setMuted(muted: boolean)`: Enables/disables Web Audio playback (`32 kHz` mono 16-bit PCM from `simuQueueAudio`). Starts muted; `AudioContext` is created only when unmuted. Consecutive chunks schedule monotonically at `32 kHz` sample durations (up to a `10 s` lead cap so long voice prompts play without overlap while bounding memory/latency), and muting or `destroy()` stops and clears all queued audio sources.
  - `destroy()`: Keeps the UI responsive by closing audio immediately, stopping the firmware cleanly (`simuStop` -> `edgeTxClose`), flushing dirty SD card files to IndexedDB (`SdStore.save`), and terminating all workers after commit (bounded by `5 s` stop and `5 s` flush fault timeouts). Any subsequent `startFirmware()` awaits completion of the previous shutdown/commit before opening IndexedDB, and rejects with the persistence error rather than silently loading an older card if stop or commit failed.
  - `version`: `'3.0.0-rc1'`.

## Worker & Shared-Memory Architecture

EdgeTX uses `wasi:thread-spawn` with shared linear memory (`WebAssembly.Memory({ shared: true })`), requiring Cross-Origin Isolation (`COOP: same-origin`, `COEP: require-corp`).

1. **Main thread ([index.ts](../src/firmware/index.ts))**: Compiles the WASM module, allocates shared `WebAssembly.Memory`, `analogs` (`SharedArrayBuffer`, `Int32Array`), and `threadIds`, renders RGB565 frames via [lcd.ts](../src/firmware/lcd.ts), plays audio via [audio.ts](../src/firmware/audio.ts), and coordinates worker lifecycle.
2. **Host worker ([host-worker.ts](../src/firmware/host-worker.ts))**: Instantiates the main reactor (`_initialize`, `simuInit`, `simuFatfsSetPaths`, `simuStartAsync`), polls `simuLcdChanged`/`simuLcdCopy`/`simuLcdFlushed` and `simuCopyChannelOutputs` at 40 Hz, and dispatches `simuSetKey`, `simuSetTrim`, `simuSetSwitch`, `simuRotaryEncoderEvent`, and `simuTouchDown`/`simuTouchUp`.
3. **Thread pool ([thread-worker.ts](../src/firmware/thread-worker.ts))**: Pre-warmed WASI thread workers (initially 6, expanding on demand) running `wasi_thread_start(tid, arg)` for EdgeTX's internal RTOS tasks (`timer_queue`, `menus`, `audio`, `mixer`, and boot thread).
4. **SD card worker ([sd-worker.ts](../src/firmware/sd-worker.ts))**: Services all 18 WASI filesystem calls synchronously from the firmware threads' perspective using per-thread `SharedArrayBuffer` mailboxes (`Atomics.wait`/`Atomics.notify` in [protocol.ts](../src/firmware/protocol.ts)). Backed by [SdCard](../src/firmware/sdcard.ts), lazy ZIP inflation ([zip.ts](../src/firmware/zip.ts)), and IndexedDB delta persistence ([persist.ts](../src/firmware/persist.ts), with `SdFlushQueue` serializing commits and retaining dirty paths if a save fails).

## Hardware & `TXSIM` Default Model Mapping

### Analogs & Controls ([tx16s.ts](../src/firmware/tx16s.ts))

| Control | `tx16s.json` Input | Firmware Analog Index | Mixer / Channel Behavior |
| --- | --- | --- | --- |
| `rud` | `LH` | `0` | CH4 (Yaw right `+1` -> `2012` µs) |
| `thr` | `LV` | `1` | CH3 (Min at boot `-1` -> `988` µs, up `+1` -> `2012` µs) |
| `ele` | `RV` | `2` | CH2 (`-100%` mixer weight: forward `+1` -> `988` µs) |
| `ail` | `RH` | `3` | CH1 (Roll right `+1` -> `2012` µs) |
| `S1` | `P1` | `4` | CH6 (`988..2012` µs) |
| `six` | `P2` (`6POS`) | `5` | CH5 (`64%` weight, `-2%` offset -> ArduPilot Copter modes) |
| `S2` | `P3` | `6` | CH7 (`988..2012` µs) |
| `LS` | `SL1` | `7` | CH8 (`988..2012` µs) |
| `RS` | `SL2` | `8` | CH9 (`988..2012` µs) |
| `SA..SF, SH` | Switches `0..5, 7` | `simuSetSwitch` | CH10..CH16 (`-1 -> 988`, `0 -> 1500`, `+1 -> 2012` µs) |
| `SG` | Switch `6` | `simuSetSwitch` | CH17 (`destCh: 16`, `-1 -> 988`, `0 -> 1500`, `+1 -> 2012` µs; visible in EdgeTX Channel Monitor) |

### CH5 Six-Position ArduPilot Copter Bands

| Button | EdgeTX `6POS` Input | CH5 Output (`64%` weight, `-2%` offset) | Required ArduCopter Band |
| --- | --- | --- | --- |
| 1 | `-100%` | `1162` µs | `<= 1230` µs |
| 2 | `-60%` | `1293` µs | `1231–1360` µs |
| 3 | `-20%` | `1424` µs | `1361–1490` µs |
| 4 | `+20%` | `1555` µs | `1491–1620` µs |
| 5 | `+60%` | `1687` µs | `1621–1749` µs |
| 6 | `+100%` | `1817` µs | `>= 1750` µs |

### Keys & Physical Trims

- Keys map to EdgeTX `EnumKeys`: `RTN=1`, `ENTER=2`, `PAGE-=3`, `PAGE+=4`, `MDL=11`, `TELE=12`, `SYS=13`. (`POWER` is handled by the parent via `destroy()` / relaunch.)
- Physical trims map to `simuSetTrim` pairs: `T4=0/1` (left horizontal, Rudder), `T3=2/3` (left vertical, Throttle), `T2=4/5` (right vertical, Elevator), `T1=6/7` (right horizontal, Aileron), `T5=8/9`, `T6=10/11`.
- `PressScheduler` holds short clicks for at least `60 ms` and enforces a `90 ms` inter-click release gap so EdgeTX's `10 ms` key scanner (`keys.cpp`) reliably detects taps, double-taps, and long holds.

### Bundled Defaults (`public/firmware/defaults/`)

- `RADIO/radio.yml`: Calibrated sticks/pots/sliders (`tx16s`), Mode 2 (`stickMode: 1`), AETR template (`templateSetup: 21`), splash disabled (`splashMode: 3`), valid EdgeTX YAML checksum.
- `MODELS/labels.yml` & `MODELS/model1.yml`: Pre-selected `TXSIM` model configured as above with no blocking first-run calibration or SD warning.

## Provenance, Licensing & Reproducible Setup

All EdgeTX firmware binaries, SD card assets, and scripts in `public/firmware/` are licensed under **GPLv2** (see [public/firmware/LICENSE](../public/firmware/LICENSE)) and come from official EdgeTX releases:

- **Firmware source**: <https://github.com/EdgeTX/edgetx/tree/v3.0.0-rc1>
- **WASM module**: Built from that source with [edgetx-module-port.patch](../firmware-tools/edgetx-module-port.patch) by [build-firmware.sh](../firmware-tools/build-firmware.sh). EdgeTX's official simulator build drops everything the radio sends to its RF module. The patch hands those bytes to the host (`simuModuleSendBuffer`), takes the module's replies (`simuModuleReceive`) and lets the module set the mixer's rate.
  - `public/firmware/edgetx-tx16s-simulator.wasm` (`5,341,761` bytes, SHA-256 `f5197a98ac963354706dee6360a127733346d8814f0a9f2fbdc3fae6e5de3931`)
- **Yaapu and ExpressLRS menu**: `elrs-yaapu.zip`, from [Yaapu](https://github.com/yaapu/FrskyTelemetryScript) commit `267060f` (480 x 272, English voice) and ExpressLRS 4.1.0's `elrs.lua`, both GPLv3
- **SD card image**: [c480x272.zip](https://github.com/EdgeTX/edgetx-sdcard/releases/download/v2.12.3/c480x272.zip) (`3,804,421` bytes, SHA-256 `b116f3875a3d82e4da18d9b4a4da77a2555596e14039bd7184e790354acf48dc`)
- **English voice pack**: [edgetx-sdcard-sounds-en-2.12.3.zip](https://github.com/EdgeTX/edgetx-sdcard-sounds/releases/download/v2.12.3/edgetx-sdcard-sounds-en-2.12.3.zip) (`24,574,891` bytes, SHA-256 `7ba0755b81b44c14df824bf57e6ba6f4b8b4c77129b77bfb24078b4fc81a4852`), mounted lazily under `SOUNDS/` without blocking startup

Verify or re-fetch bundled assets:

```sh
node firmware-tools/verify-assets.mjs
node firmware-tools/fetch-assets.mjs    # SD card, sounds and license
bash firmware-tools/build-firmware.sh   # the WASM module and elrs-yaapu.zip, on Linux or in WSL
```

## Limitations

- Requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers (`SharedArrayBuffer` for WASI threads).
- Aux serial ports (`simuAuxSerial*`) are stubbed as no-ops.
- Because the MAVLink/RC link has 16 channels and 4 sticks + 6-position + 2 knobs + 2 sliders use 9 channels, CH10–CH16 map `SA..SF` and `SH` over the SITL link, while `SG` is mapped to CH17 (`destCh: 16`) in the default `TXSIM` model (visible in EdgeTX's Channel Monitor).
