# TXSIM acceptance review

This review covers the RadioMaster TX16S Mark II with Mode 2 sticks, the bundled EdgeTX model and a separate, disarmed ArduCopter SITL instance on Windows. No transmitter hardware, RF links or aircraft were used.

## Final result

On 19 December 2026 (India time), `npm run verify` completed both TypeScript checks, a production build, the firmware asset checks and **96 tests across 14 suites**. None failed or were skipped. The browser tests use an isolated build. The additional hands-on checks below used the launchers and the production bundle served on this machine.

The ordinary launcher served the app on `127.0.0.1:5716`. The separate SITL launcher started ArduCopter on system ID 196. I checked its disarmed heartbeat, moved both sticks together and confirmed a 40 Hz radio stream and matching receiver telemetry. A final independent read after Disconnect matched the browser on all 16 channels. Closing the SITL launcher released ports 5719, 5561 and 15461 and left the ordinary app available.

## Radio and firmware

The 3D model was checked against the [RadioMaster Mark II](https://radiomasterrc.com/products/tx16s-mark-ii-radio-controller) and the [EdgeTX TX16S board definition](https://github.com/EdgeTX/edgetx/blob/main/radio/src/boards/hw_defs/tx16s.json). It is a reconstruction from reference measurements and photos. The internal electronics and RF module are outside the simulation.

Using the radio's 3D SYS button and touchscreen, I opened Radio Setup and the About page. EdgeTX identified the board as `edgetx-tx16s` and the build as `v3.0.0-rc1` (Milky Way). The model and instrument panel display the same 480 × 272 framebuffer. The firmware's own hardware test registered SG in all three positions, momentary SH, the auxiliary trim rockers, the navigation keys and the rotary encoder. I also exercised both dials, both sliders, the remaining switches and all six selector buttons through the model.

With two simultaneous pointers on the gimbals the browser reported CH1–4 of `1184, 1293, 1160, 1696` µs and the link showed **SITL confirmed**. Releasing one pointer and cancelling the other produced `1500, 1500, 1160, 1500` µs. Throttle held while the three spring axes centered. The browser integration test also checks the firmware across a power cycle and verifies a saved trim after a reload.

I used a long press on TELE and two presses of PAGE+ to display channels 17–24. Moving SG through its positions on the 3D model produced 988, 1500 and 2012 µs on CH17. The external link carries only CH1–16.

On the final build I tapped T4+ twice, powered off and on with 86 ms between release and the next press, and then reloaded the page. CH4 stayed at 1504 µs through both restarts. Two opposite trim presses and another power cycle restored it to 1500 µs. The regression suite also delays shutdown by 2.5 seconds and the SD flush by 1.5 seconds, then checks that the new card opens only after the previous commit. A separate test checks the error shown when the flush never completes.

## ArduCopter SITL

The bundled model follows [ArduPilot's RC calibration directions](https://ardupilot.org/copter/docs/common-radio-control-calibration.html). Roll right raises CH1, pitch forward lowers CH2, throttle up raises CH3 and yaw right raises CH4.

Each button on the 3D radio reached a distinct [Copter flight-mode range](https://ardupilot.org/copter/docs/parameters.html#fltmode1-flight-mode-1). These are selector slots. The actual flight mode assigned to each slot depends on the vehicle's parameters.

| Button | Required CH5 range in µs | Measured mixer output in µs |
| --- | --- | --- |
| 1 | ≤ 1230 | 1162 |
| 2 | 1231–1360 | 1293 |
| 3 | 1361–1490 | 1424 |
| 4 | 1491–1620 | 1555 |
| 5 | 1621–1749 | 1687 |
| 6 | ≥ 1750 | 1817 |

After clicking Disconnect, I read MAVLink `RC_CHANNELS` independently using pymavlink. All 16 channels agreed with the browser's parked mixer frame. The receiver reported `1500, 1500, 988, 1500, 1817, 1634, 1366, 1673, 1328, 1500, 1500, 1500, 1500, 1500, 2012, 988` µs. The launcher kept the test vehicle disarmed.

## Protocol preflight

The installed Windows ArduCopter simulator was run in a temporary directory with system ID 196, RC input on UDP 5561 and telemetry on 127.0.0.1 port 15461. A 32-byte little-endian packet of 16 distinct input values returned all 16 values exactly in `RC_CHANNELS`. The receiver still reported the last values six seconds after delivery stopped. This preflight tested the receiver independently of TXSIM.

In a second test the TXSIM bridge delivered 16 values to this same simulator. Its receive-only listener reported a heartbeat with the stock stream settings. With `MAV1_RC_CHAN 12` in the isolated ArduCopter 4.8.0 development instance's defaults, the bridge saw matching `RC_CHANNELS` and reported confirmation. Independently, pymavlink read back all 16 values. No flight commands were sent.

The first bridge version left roll and pitch at 1622 and 1350 µs on disconnect. After adding the neutral frame, direct readback after closing the WebSocket showed 1500, 1500, 988 and 1500 µs for channels 1–4.

I also checked graceful server shutdown, the stale-input timeout and an abrupt client disconnect against a loopback receiver. Each delivered three neutral packets after the last active frame. The stale connection closed with code 4008. Abruptly killing the server process itself or losing machine power cannot guarantee final packet delivery.

In a 60-second bridge test with moving roll, pitch and auxiliary inputs, a test client sent 2,448 frames to the isolated ArduCopter. All 113 status reports after the first three seconds matched a recent frame. Those are periodic receiver samples. They cannot establish delivery of every UDP datagram.

### Corrections verified during review

- The bridge requires a fresh heartbeat and matching RC report from the same MAVLink system. I replayed a heartbeat from system 196 and a matching RC report from system 197. The corrected bridge stayed at heartbeat status. The earlier version falsely confirmed the link.
- The [Mark II trim labels](https://www.3dxr.co.uk/cdn/shop/files/1721996159-77254400_3ec4826b-b714-44e7-b16d-da9ea53d08f6.jpg?v=1772031788&width=1200) and [EdgeTX trim order](https://github.com/EdgeTX/edgetx/blob/v3.0.0-rc1/radio/src/gui/colorlcd/mainview/view_main_decoration.cpp) match the keyboard shortcuts. On the 3D model T1+ changed CH1 from 1500 to 1502, T2+ changed CH2 from 1500 to 1498, T3+ changed CH3 from 988 to 990, and T4+ changed CH4 from 1500 to 1502 µs. Pressing the opposite rockers restored each value.
- The separate Windows launcher used the installed ArduCopter executable with a dedicated working directory, web port 5719, RC input 5561 and telemetry 15461. This avoids occupying Mission Planner's usual telemetry port during the test.
- With the throttle at 1246 µs, I pressed the model's power button. The radio shut down, the link disconnected, and ArduCopter returned `1500, 1500, 988, 1500` µs for CH1–4.
- Dragging the red roller now moves the highlighted menu item without pressing Enter. A tap selects it. A long hold on a WAV file opens the firmware context menu. The rear shell blocks the mirrored selector and SYS hits that had previously reached the front panel.
- The enlarged LCD originally pushed its exit button off a narrow phone screen. I checked the real modal at 360 × 740, 375 × 812, 390 × 844, 740 × 360 and 1280 × 800 CSS pixels. All keys stayed inside the viewport, including after changing orientation while the dialog was open.
- The model now renders on changes. A settled 2.8-second sample with no LCD updates produced zero WebGL clears. Returning from SYS to the home page immediately updated the shared LCD and the radio. Mixer output continued at about 40 Hz while idle.

## Firmware reference

I checked [EdgeTX Companion v3.0.0-rc1 for Windows](https://github.com/EdgeTX/edgetx/releases/tag/v3.0.0-rc1) against its published SHA-256 digest and extracted the TX16S simulator module without running the installer.

| Item | SHA-256 |
| --- | --- |
| Companion archive | `e1a1ace105c44336429faea37813ebc04c3632421491136dad3a06cfd1d175de` |
| TX16S simulator module, 5,339,736 bytes | `65d50a7299db4d0431835ea24b055a165571577792c71ee99f7e65bd6f6bcfe1` |

The local server delivered that module as WebAssembly with cross-origin isolation headers. Streaming compilation succeeded. The module exports `simuLcdCopy`, `simuTouchDown`, `simuTouchUp` and `simuCopyChannelOutputs`. These are the upstream entry points for the display, touch and post-mixer channels.

I compared all 320 files in the bundled [EdgeTX color SD image](https://github.com/EdgeTX/edgetx-sdcard/releases/download/v2.12.3/c480x272.zip) across the browser archive reader and Python's ZIP reader. The decompressed data in sorted path order gave the same SHA-256 digest, `1f82a1e9ac827e1d69917f822f08349fe3c2058dabf7cc7150761c2d0b05d561`. The ZIP's SHA-256 was `b116f3875a3d82e4da18d9b4a4da77a2555596e14039bd7184e790354acf48dc`. In a separate in-memory SD test, creating a file, renaming it, restoring the saved changes into a fresh card and opening it with different capitalization returned the original contents.

Both ZIP readers also produced identical contents for all 747 files in the [English sound pack](https://github.com/EdgeTX/edgetx-sdcard-sounds/releases/download/v2.12.3/edgetx-sdcard-sounds-en-2.12.3.zip). I used Tools → Storage → SOUNDS → en → 2wd.wav → Play to measure the Web Audio schedule with the audio destination disconnected. The first implementation overlapped sections of the prompt four times. The corrected build scheduled all 133 buffers consecutively at 32 kHz, covering the full 1.3233125 seconds without overlaps or gaps. This check measured scheduling and sample amplitudes. It did not measure speaker output.
