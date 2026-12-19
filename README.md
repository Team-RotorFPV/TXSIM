# TXSIM

TXSIM runs the [EdgeTX Companion v3.0.0-rc1](https://github.com/EdgeTX/edgetx/releases/tag/v3.0.0-rc1) TX16S simulator in your browser. The 3D Mark II uses Mode 2 by default. EdgeTX draws both screens, handles the radio menus and mixes the channels. A local Node.js server connects the browser to ArduPilot SITL.

## First session

1. Double-click **Start TXSIM.cmd** for the radio, or **Start TXSIM with SITL.cmd** for the radio and a local ArduCopter simulation. Keep the launcher window open.
2. Wait for **EdgeTX 3.0.0-rc1** and live channel readings. Drag the sticks or use **WASD** and the **arrow keys**. The throttle holds when you release it. Click **Center sticks** to return it to low.
3. Press **SYS** on the radio and tap **Tools → Channel Monitor**. Roll or drag the red wheel to move the selection. Click the wheel to select, hold for a long press and use **RTN** to go back. Press **N** to enlarge the LCD.
4. With the SITL launcher, select **Connect SITL**. Wait for **SITL confirmed** before relying on receiver feedback. The bridge checks the channel values returned by ArduCopter. Select **Disconnect** before closing your session.

The **Sound off** button enables tones and the bundled English voice pack. Changes to radio settings live in your browser's IndexedDB. Power off the radio before closing the page so EdgeTX can finish saving. The two launchers use different ports, so their saved models are separate. Reopening the same URL in the same browser profile restores its card.

The [hardware layout](docs/radio.md), [firmware and asset details](docs/firmware.md) and [acceptance review](docs/verification.md) describe what is simulated and how it was tested.

## Requirements

- [Node.js](https://nodejs.org/) `>= 22.18`
- A modern browser with WebAssembly (`SharedArrayBuffer` via cross-origin isolation) and WebGL

## Easy Start

### Windows one-click launchers

- **`Start TXSIM.cmd`**: Installs npm dependencies (`npm ci`) if `node_modules` is missing, builds if needed, and runs `npm start -- --open` at `http://127.0.0.1:5716/`.
  - Preserves the default external SITL target (`UDP 127.0.0.1:5501`) and read-only telemetry listener (`udp:14551`).
- **`Start TXSIM with SITL.cmd`** *(optional)*: Launches a self-contained, disarmed ArduCopter quad simulation using your preinstalled `%USERPROFILE%\Documents\Mission Planner\sitl\ArduCopter.exe`, paired with TXSIM on `http://127.0.0.1:5719/`.
  - Uses an isolated TXSIM working directory in `%LOCALAPPDATA%\TXSIM\sitl` with its own `txsim.parm` (`MAV1_RC_CHAN 12`) so Mission Planner, other sims, and physical hardware are never modified or stopped.
  - Uses dedicated ports (`--port 5719 --sitl-port 5561 --telemetry udp:15461`) so it does not collide with Mission Planner on UDP `14551`.
  - Checks that TCP `5719`, UDP `5561`, and UDP `15461` are free before starting, runs `ArduCopter.exe` in a hidden window, and cleans up the spawned SITL process when stopped.
  - Never sends arming or flight commands, and sends no RC frames until you click **Connect SITL** in the browser.

### Command line

```bash
npm ci
npm start -- --open
```

Available `npm start --` options:

| Flag | Default | Purpose |
| --- | --- | --- |
| `--open` / `--no-open` | `--no-open` | Open (or skip opening) the default browser |
| `--port N` | `5716` | Web server port on `127.0.0.1` |
| `--sitl-port N` | `5501` | UDP port on `127.0.0.1` for 16-channel RC output |
| `--telemetry SOURCE` | `udp:14551` | Read-only MAVLink telemetry source (`udp:PORT`, `tcp:PORT`, or `off`) |
| `--no-build` | build if needed | Serve existing `dist/` without rebuilding |
| `--help` | — | Show CLI help |

For frontend development with hot reload and the same `/sitl` bridge:

```bash
npm run dev
```

## Controls

### Mouse and touch

- **3D radio**: Drag gimbals (left vertical throttle holds position; yaw, pitch, and roll spring back to center), click/drag switches `SA`–`SH`, dials `S1`/`S2`, sliders `LS`/`RS`, 6-position selector `1`–`6`, trims `T1`–`T6`, navigation buttons, rotary wheel (`ENTER` + drag/scroll), and touchscreen LCD. Drag the background to orbit, scroll to zoom, and double-click the background to reset the view.
- **Instrument panel**: Accessible 2D LCD with navigation/wheel keys, live 16-channel µs output bars, switches, 6-position selector, knobs/sliders, and a **Center sticks** button (centers sprung sticks and lowers throttle before connecting SITL).

### Keyboard

| Keys | Control |
| --- | --- |
| `W` / `S` | Throttle (holds position) |
| `A` / `D` | Yaw (springs back) |
| `↑` / `↓` | Pitch (springs back) |
| `←` / `→` | Roll (springs back) |
| `Shift` + `A` / `D` | Physical trim `T4` (left horizontal / yaw) |
| `Shift` + `W` / `S` | Physical trim `T3` (left vertical / throttle) |
| `Shift` + `↑` / `↓` | Physical trim `T2` (right vertical / pitch) |
| `Shift` + `←` / `→` | Physical trim `T1` (right horizontal / roll) |
| `I` / `K`, `O` / `L` | Trims `T5`, `T6` |
| `1`–`5`, `7` (`Shift` reverses) | 3-way switches `SA`–`SE`, `SG` |
| `6`, `8` | `SF` (2-way toggle), `SH` (momentary while held) |
| `9` / `0` | 6-position selector previous / next |
| `R`/`F`, `T`/`G`, `Y`/`H`, `U`/`J` | `LS`, `S1`, `S2`, `RS` |
| `Z`, `X`, `C`, `PgUp`, `PgDn`, `Backspace`/`Esc` | `SYS`, `MDL`, `TELE`, `PAGE-`, `PAGE+`, `RTN` |
| `,` / `.`, `Enter` | Rotary wheel turn / press (`ENTER`) |
| `P` | Power on/off |
| `V`, `N`, `M`, `?` / `F1` | Reset view, enlarge screen, mute/unmute, keyboard help |

## Custom ArduPilot SITL Pairing

Start ArduPilot SITL with `--no-rcin` so MAVProxy or an attached joystick does not override TXSIM's RC frames:

```bash
sim_vehicle.py -v ArduCopter --no-rcin
```

### SITL inside WSL

With WSL 2's default NAT networking, Windows forwards loopback TCP into Linux but not UDP. RC frames sent to `127.0.0.1:5501` on Windows never reach a SITL running in WSL, and TXSIM reports **No SITL found**. TXSIM only sends to `127.0.0.1`, so it cannot target the WSL address instead. Use one of these:

- Run SITL on Windows, for example with **`Start TXSIM with SITL.cmd`**.
- Switch WSL to [mirrored networking](https://learn.microsoft.com/windows/wsl/networking#mirrored-mode-networking), which shares loopback between Windows and Linux. This has not been tested with TXSIM.

### Telemetry

If Mission Planner or another GCS already owns UDP `14551`, configure SITL to mirror telemetry to a dedicated UDP port (or connect read-only to one of SITL's TCP serial ports) and override `--telemetry`:

```bash
# Example: custom RC port 5561 and dedicated UDP telemetry port 15461
npm start -- --sitl-port 5561 --telemetry udp:15461 --open

# Example: read-only TCP telemetry from SITL serial port
npm start -- --telemetry tcp:5762 --open

# Example: disable telemetry confirmation
npm start -- --telemetry off --open
```

For TXSIM to report **SITL confirmed**, ArduPilot must stream `RC_CHANNELS` (for example `MAV1_RC_CHAN 12` or `SR1_RC_CHAN`) and TXSIM must observe a fresh ArduPilot `HEARTBEAT` and matching `RC_CHANNELS` values from the **same** MAVLink system ID.

## Real Firmware and Limitations

This is the genuine EdgeTX TX16S WebAssembly simulator build. The virtual radio has no RF link, external module or physical serial port. The USB bootloader and flashing a transmitter are outside its scope.

The bundled **TXSIM** model provides the following outputs.

| Channel | Input |
| --- | --- |
| 1–4 | Aileron, elevator (reversed for ArduCopter), throttle and rudder |
| 5 | Six-position selector, calibrated to reach all six ArduCopter mode slots |
| 6–9 | S1, S2, LS and RS |
| 10–16 | SA, SB, SC, SD, SE, SF and momentary SH |
| 17 | SG, visible in EdgeTX's Channel Monitor on the 17–24 page |

The external RC link carries CH1–16. If you need SG in SITL, assign it to an available channel in that range through EdgeTX. The disconnect behavior assumes the first four channels use the supplied stick order. Recheck that mapping before connecting a custom model.

- **Cross-origin isolation**: The EdgeTX WebAssembly runtime requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which `npm start` and Vite dev/preview both send.
- **Firmware / WebGL availability**: If the EdgeTX WebAssembly/SD card assets (`src/firmware` and `public/firmware`) are unavailable or fail to load, TXSIM reports the startup error while keeping the UI inspectable. If WebGL is unavailable, the screen, channels, keyboard, and panel controls still work.
- **Loopback-only bridge**: HTTP and WebSocket endpoints bind strictly to `127.0.0.1` and reject non-loopback addresses, unexpected `Host`/`Origin` headers, and invalid subprotocols.
- **Neutral-on-exit & telemetry scope**: Disconnecting, powering off, stale mixer frames, graceful server shutdown, or losing window focus (unless **Stay connected when this window loses focus** is checked) sends a mixer-derived neutral frame (centered sticks, low throttle). Abruptly killing the server process or losing power cannot guarantee final UDP delivery. Telemetry readback confirms recent `RC_CHANNELS` state rather than individual UDP datagram delivery.

## Tests

```bash
npm test
npm run typecheck
npm run verify
```

`npm test` runs Node tests in `tests/app` and `tests/sitl` (works on a fresh clone without a prior build), including isolated Playwright browser tests in `tests/app/fixtures/` that swap firmware and 3D radio modules for test doubles only during testing.

For full acceptance verification (typecheck, production build, firmware asset SHA-256 verification, and all nested test suites across `tests/app`, `tests/sitl`, `tests/radio*.test.ts`, and `tests/firmware`), run:

```bash
npm run verify
```

Individual suites are also available via `npm run test:app`, `npm run test:sitl`, `npm run test:radio`, `npm run test:firmware`, `npm run verify:assets`, and `npm run test:all`. The firmware browser tests build a temporary copy of the app.
#   T X S I M  
 #   T X S I M  
 