# TXSIM

A RadioMaster TX16S Mark II in your browser, running the [EdgeTX v3.0.0-rc1](https://github.com/EdgeTX/edgetx/releases/tag/v3.0.0-rc1) simulator firmware. EdgeTX draws the screen, handles the menus and mixes the channels. You move the sticks and switches on a 3D model in Mode 2, and a local Node.js server can send the channels to ArduPilot SITL.

## Quick start

You need [Node.js](https://nodejs.org/) 22.18 or newer and a current browser with WebGL.

```bash
git clone https://github.com/Team-RotorFPV/TXSIM.git
cd TXSIM
```

On Windows, double-click **`Start TXSIM.cmd`** and keep its window open. It starts TXSIM at `http://127.0.0.1:5716/`.

The first run installs dependencies and builds the app. Inside the browser, the settings button beside **Connect SITL** lets you switch between all link modes (Direct UDP SITL, Built-in ArduCopter SITL, WSL Gazebo SITL, and ExpressLRS) and radio profiles without restarting.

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

Radio settings are saved in your browser's IndexedDB. Power off the radio before closing the page so EdgeTX can finish saving. Each radio profile (`TXSIM`, `ADDC`, and `ADDC + ExpressLRS`) keeps its own saved SD card storage, and you can reset the active profile from the settings menu.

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

## ArduPilot SITL & Link Modes

Click the settings icon next to **Connect SITL** in the top bar to switch link modes, edit ports, or choose a radio profile live:

### Direct UDP SITL (default)

Start your own SITL with `--no-rcin` so a joystick or MAVProxy doesn't override TXSIM, then click **Connect SITL**.

```bash
sim_vehicle.py -v ArduCopter --no-rcin
```

By default, TXSIM sends 16 channels to UDP `127.0.0.1:5501` and listens for telemetry on UDP `14551`. To show **SITL confirmed**, ArduPilot has to stream `RC_CHANNELS`, for example with `MAV1_RC_CHAN 12` or `SR1_RC_CHAN`, from the same system ID as its heartbeat.

If Mission Planner already owns UDP `14551`, change the **RC UDP port** and **Telemetry** (`udp:PORT`, `tcp:PORT`, or `off`) directly in the browser popover or via CLI flags.

### Built-in ArduCopter SITL

Select **Built-in ArduCopter SITL** in the browser popover to launch Mission Planner's copy of ArduCopter (`%USERPROFILE%\Documents\Mission Planner\sitl\ArduCopter.exe`) right from TXSIM:

- It runs ArduCopter from its own folder, `%LOCALAPPDATA%\TXSIM\sitl`.
- By default it uses UDP `5561` for RC and UDP `15461` for telemetry (both editable in the popover).
- It never arms the vehicle or sends flight commands. No RC is sent until you click **Connect SITL**.
- Switching to another mode, clicking **Stop**, or closing TXSIM stops the ArduCopter process cleanly.

### WSL Gazebo SITL

With WSL 2's default NAT networking, UDP sent to `127.0.0.1` on Windows never reaches Linux. Select **WSL Gazebo SITL** in the browser popover to relay RC frames into WSL:

- Start the simulation in WSL first (e.g. `bash sim/pi.sh`), then select **WSL Gazebo SITL** (or click **Retry**).
- By default it relays UDP `5651` to WSL (`Ubuntu`) and reads telemetry over TCP `5775`.
- With **Radio profile** set to **Auto**, the radio switches to the **ADDC** model: CH5 is `SF` (up stops the motors, down allows them), CH6 is `SA` (up POSHOLD, middle LOITER, down LAND), and CH7 is `SD` (start switch).

### Over a simulated ExpressLRS link

Select **ExpressLRS (2.4 GHz)** in the browser popover to put an ExpressLRS module in the radio. Sticks and telemetry then travel only over a simulated 2.4 GHz link, as on a real aircraft. Start the simulation in WSL with a receiver first:

```bash
ELRS=mavlink bash sim/pi.sh   # or ELRS=crsf
```

The first start downloads and compiles the ExpressLRS firmware, which takes a few minutes. After that it connects by itself when the radio is on.

- The transmitter and the receiver run ExpressLRS 4.1.0's own firmware. Only the chip under it is simulated, including the SX1280 radio: packets are lost when the signal is weak, or when the receiver is not on the right frequency at that moment.
- With **Radio profile** set to **Auto**, the radio switches to **ADDC + ExpressLRS**, with [Yaapu](https://github.com/yaapu/FrskyTelemetryScript) on the radio's first screen. **SYS > Tools > Apps > ExpressLRS** opens the module's own settings.
- In `MAVLink` mode (selectable as `Auto`, `MAVLink`, or `CRSF`), Mission Planner can connect over the radio link: TCP, `127.0.0.1`, port `5791`.
- The signal gets weaker as the drone flies away. The link popover shows signal stats, adds extra loss, or blocks the signal to try out a failsafe. Switching the radio off does that too.
- Losing window focus does not disconnect this link.

[elrs/README.md](elrs/README.md) has the details.

## Command-line options

Pass these after `npm start --`.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--open` | off | Open the default browser |
| `--port N` | `5716` | Web server port |
| `--mode MODE` | `udp` | Initial link mode: `udp`, `local-sitl`, `wsl-gazebo`, or `elrs` |
| `--sitl-port N` | `5501` | UDP port for RC output in `udp` mode |
| `--telemetry SOURCE` | `udp:14551` | `udp:PORT`, `tcp:PORT` or `off` in `udp` mode |
| `--distro NAME` | `Ubuntu` | WSL distribution for `wsl-gazebo` and `elrs` |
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

- There is no external module, serial port, USB bootloader or firmware flashing. The simulated RF link is active when **ExpressLRS (2.4 GHz)** mode is selected.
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

The EdgeTX firmware and SD card assets in `public/firmware/` are licensed under [GPLv2](public/firmware/LICENSE). `elrs-yaapu.zip` holds the Yaapu widget and the ExpressLRS menu, both GPLv3.
