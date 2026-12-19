# TXSIM

A RadioMaster TX16S Mark II in your browser, running the [EdgeTX v3.0.0-rc1](https://github.com/EdgeTX/edgetx/releases/tag/v3.0.0-rc1) simulator firmware. EdgeTX draws the screen, handles the menus and mixes the channels. You move the sticks and switches on a 3D model in Mode 2, and a local Node.js server can send the channels to ArduPilot SITL.

## Quick start

You need [Node.js](https://nodejs.org/) 22.18 or newer and a current browser with WebGL.

```bash
git clone https://github.com/Team-RotorFPV/TXSIM.git
cd TXSIM
```

On Windows, double-click one of the launchers and keep its window open.

| Launcher | What it starts | Address |
| --- | --- | --- |
| `Start TXSIM.cmd` | The radio | `http://127.0.0.1:5716/` |
| `Start TXSIM with SITL.cmd` | The radio and a disarmed ArduCopter quad | `http://127.0.0.1:5719/` |

The first run installs dependencies and builds the app. The SITL launcher also needs Mission Planner's copy of ArduCopter at `%USERPROFILE%\Documents\Mission Planner\sitl\ArduCopter.exe`.

On other systems, or from a terminal:

```bash
npm ci
npm start -- --open
```

## First session

1. Wait for **EdgeTX 3.0.0-rc1** and the live channel readings.
2. Drag the sticks, or use **WASD** and the **arrow keys**. Throttle stays where you leave it. The other three axes spring back.
3. Hold **TELE** to open EdgeTX's Channel Monitor. **PAGE+** shows the next group of channels and **RTN** goes back.
4. Press **SYS** for the EdgeTX menu. Tap the touchscreen, or turn the red wheel to move and click it to select. Press **N** to enlarge the screen.
5. With SITL running, click **Connect SITL** and wait for **SITL confirmed**. That means ArduPilot reported the same channel values back. Click **Disconnect** when you are done.

**Sound off** toggles tones and the English voice pack.

Radio settings are saved in your browser's IndexedDB. Power off the radio before closing the page so EdgeTX can finish saving. Each port has its own storage, so the two launchers keep separate models.

## Controls

### Mouse and touch

- Drag the sticks, knobs `S1` and `S2`, and side sliders `LS` and `RS`.
- Click the switches `SA` to `SH`, the six selector buttons, the trims and the radio keys.
- Click the red wheel to select. Drag or scroll it to move.
- Tap the LCD as a touchscreen.
- Drag the background to orbit, scroll to zoom and double-click to reset the view. The **Camera view** menu jumps to the front, sides, rear or a close-up.

The panel beside the model has a flat copy of the screen, all 16 channel bars and a **Center sticks** button that also lowers the throttle.

### Keyboard

Press `?` in the app for this list.

| Keys | Control |
| --- | --- |
| `W` / `S` | Throttle |
| `A` / `D` | Yaw |
| `↑` / `↓` | Pitch |
| `←` / `→` | Roll |
| `Shift` + `W` / `S` | Throttle trim `T3` |
| `Shift` + `A` / `D` | Yaw trim `T4` |
| `Shift` + `↑` / `↓` | Pitch trim `T2` |
| `Shift` + `←` / `→` | Roll trim `T1` |
| `I` / `K`, `O` / `L` | Trims `T5`, `T6` |
| `1` to `5`, `7` | Switches `SA` to `SE` and `SG`. Add `Shift` to go the other way |
| `6`, `8` | `SF` toggle, `SH` while held |
| `9` / `0` | Six-position selector, previous or next |
| `R`/`F`, `T`/`G`, `Y`/`H`, `U`/`J` | `LS`, `S1`, `S2`, `RS` |
| `Z`, `X`, `C` | `SYS`, `MDL`, `TELE` |
| `PgUp`, `PgDn` | `PAGE-`, `PAGE+` |
| `Backspace` or `Esc` | `RTN` |
| `,` / `.`, `Enter` | Turn and press the wheel |
| `P` | Power |
| `V`, `N`, `M` | Reset view, enlarge screen, sound |

## ArduPilot SITL

### With the Windows launcher

`Start TXSIM with SITL.cmd` is built to stay out of Mission Planner's way.

- It runs ArduCopter from its own folder, `%LOCALAPPDATA%\TXSIM\sitl`.
- It uses TCP `5719`, UDP `5561` for RC and UDP `15461` for telemetry. If any of them is taken, it says so and exits.
- It never arms the vehicle or sends flight commands. No RC is sent until you click **Connect SITL**.
- Closing it also stops the ArduCopter process it started.

### With your own SITL

Start SITL with `--no-rcin` so a joystick or MAVProxy doesn't override TXSIM, then start TXSIM.

```bash
sim_vehicle.py -v ArduCopter --no-rcin
```

TXSIM sends 16 channels to UDP `127.0.0.1:5501` and listens for telemetry on UDP `14551`. To show **SITL confirmed**, ArduPilot has to stream `RC_CHANNELS`, for example with `MAV1_RC_CHAN 12` or `SR1_RC_CHAN`, from the same system ID as its heartbeat.

If Mission Planner already owns UDP `14551`, point TXSIM somewhere else.

```bash
# Separate RC and telemetry ports
npm start -- --sitl-port 5561 --telemetry udp:15461

# Read telemetry from a SITL TCP serial port
npm start -- --telemetry tcp:5762

# Send without confirmation
npm start -- --telemetry off
```

### SITL inside WSL

With WSL 2's default NAT networking, UDP sent to `127.0.0.1` on Windows never reaches Linux, so TXSIM shows **No SITL found**. TXSIM only sends to `127.0.0.1`. Run SITL on Windows instead, or switch WSL to [mirrored networking](https://learn.microsoft.com/windows/wsl/networking#mirrored-mode-networking). I haven't tested TXSIM with mirrored networking.

## Command-line options

Pass these after `npm start --`.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--open` | off | Open the default browser |
| `--port N` | `5716` | Web server port |
| `--sitl-port N` | `5501` | UDP port for RC output |
| `--telemetry SOURCE` | `udp:14551` | `udp:PORT`, `tcp:PORT` or `off` |
| `--no-build` | off | Serve the existing `dist/` folder |
| `--help` | | Show help |

## Channel map

The bundled model is named `TXSIM`.

| Channel | Input |
| --- | --- |
| 1 to 4 | Roll, pitch, throttle, yaw. Pitch is reversed for ArduCopter |
| 5 | Six-position selector, one ArduCopter flight-mode slot per button |
| 6 to 9 | `S1`, `S2`, `LS`, `RS` |
| 10 to 16 | `SA`, `SB`, `SC`, `SD`, `SE`, `SF`, `SH` |
| 17 | `SG` |

SITL only receives channels 1 to 16. To use `SG` there, reassign it in EdgeTX.

## Limitations

- There is no RF link, external module, serial port, USB bootloader or firmware flashing.
- Disconnecting, powering off, stopping the server or losing window focus sends one last frame with centered sticks and low throttle. Ticking **Stay connected when this window loses focus** turns off the focus case. SITL keeps the last values it receives, and killing the server process or losing power can skip that frame.
- The neutral frame assumes the first four channels keep the order above. Check this before you connect your own model.
- The server only accepts connections from your own computer.

## Development

```bash
npm run dev        # hot reload at http://127.0.0.1:5717/
npm test           # app and SITL bridge tests
npm run typecheck
npm run verify     # typecheck, build, firmware checksums and every test
```

The browser tests need Edge, Chrome or a Playwright Chromium. Run `test:app`, `test:sitl`, `test:radio`, `test:firmware` or `verify:assets` on their own with `npm run`.

## More documentation

- [3D radio and control layout](docs/radio.md)
- [Firmware, assets and default model](docs/firmware.md)
- [Acceptance review](docs/verification.md)

The EdgeTX firmware and SD card assets in `public/firmware/` are licensed under [GPLv2](public/firmware/LICENSE).
