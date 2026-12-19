# TX16S 3D Radio Module (`src/radio`)

Interactive Three.js model of the **RadioMaster TX16S Mark II** (Mode 2) built to measured physical dimensions (`174 × 181 mm` front face, `94.5 × 53.55 mm` 480×272 touchscreen LCD, `±49, +30 mm` AG01 CNC gimbals).

## Entry Point & Public Contract

Exported from [`src/radio/index.ts`](../src/radio/index.ts):

```ts
export function createRadio(
  host: HTMLElement,
  lcd: HTMLCanvasElement,
  emit: (event: RadioEvent) => void,
  hover: (label: string | null) => void,
): RadioHandle
```

- `apply(event: RadioEvent)`: Applies state updates to the 3D radio visually without emitting back to the parent.
- `resetView()`: Smoothly returns the camera to the straight-on front hero pose.
- `setPower(on: boolean)`: Drives the LCD backlight, power LED bar, status LEDs, and active 6-position illumination.
- `getControlHitPositions()`: Returns `Record<string, ProjectedControlHit>` mapping control IDs to projected CSS-pixel coordinates relative to `host` for automated hit testing.
- `destroy()`: Cancels animation frames and pending LCD timers, disconnects `ResizeObserver`, detaches LCD/visibility/pointer/wheel listeners, and disposes all GPU geometries, materials, and textures.
- **Demand-Driven Rendering**: Repaints only on initial mount, `LcdCanvas` frame notifications (`txsim:lcd-frame`, coalesced/throttled during idle), active pose/orbit damping, viewport resize, visibility restore, and power transitions—avoiding idle WebGL clears, shadow updates, and texture uploads when unchanged.

## Control Coordinate Layout (mm, centered on body)

| Control | Coordinates (X, Y mm) | Behavior |
| --- | --- | --- |
| Main front face | `174 × 181` (`±87`, `±90.5`) | Carbon faceplate, stepped top cap, side grips, curved back |
| LCD Screen | `(0, -43)`, `94.5 × 53.55` | Live `480×272` `CanvasTexture` + pixel touch `down`/`move`/`up` |
| Left Gimbal (`rud`, `thr`) | `(-49, 30)`, `R = 25.5` | Mode 2: `rud` springs to `0`, `thr` holds position (starts `-1`) |
| Right Gimbal (`ail`, `ele`) | `(+49, 30)`, `R = 25.5` | Mode 2: `ail` & `ele` both spring to `0` on release |
| `S1`, `S2` Dials | `(∓19, 80)` | Draggable & wheel-adjustable `-1..+1` |
| Six-Pos Buttons (`1..6`) | `(-25..+25, 60)` (`10 mm` step) | Clickable luminous chevrons emitting `six` `1..6` |
| `SA`, `SD` (3-Pos) | `(∓63, 66)` | Click cycles `-1 → 0 → 1 → 0 → -1` |
| `SB`, `SC` (3-Pos) | `(∓48, 70)` | Click cycles `-1 → 0 → 1 → 0 → -1` |
| `SE`, `SG` (3-Pos Shoulder) | `(∓69, 77)` | Angled shoulder toggle switches |
| `SF` (2-Pos Shoulder) | `(-76, 77)` | Click toggles `-1 ↔ 1` |
| `SH` (Momentary Shoulder) | `(+76, 77)` | `1` while pressed, `-1` on release/cancel |
| `LS`, `RS` Side Sliders | `(∓86.2, 44)` | Draggable & wheel-adjustable `-1..+1` |
| `POWER` | `(0, 29)` | Key down/up (`POWER` down handled by parent) |
| Lanyard Mount | `(0, 7)` | Steel D-loop bridge on red anodized bracket |
| `T5`, `T6` Vertical Trims | `(∓18, 44)` | Flanking `TX16S` speaker grille (`T5+`/`T5-`, `T6+`/`T6-`) |
| `T3`, `T2` Vertical Trims | `(∓17, 11)` | Flanking lanyard mount (`T3+`/`T3-`, `T2+`/`T2-`) |
| `T4`, `T1` Horizontal Trims | `(∓41, -2)` | Below gimbals (`T4+`/`T4-`, `T1+`/`T1-`) |
| Left Keys (`SYS`, `RTN`, `PAGE+`, `PAGE-`, `TELE`) | `(-65, -14 / -25 / -36 / -47 / -58)` | Down/up holds |
| `MDL` | `(65, -14)` | Down/up hold |
| Rotary Roller / `ENTER` | `(65, -43)`, `29 mm` tall | Wheel scroll, vertical drag scroll, and click/hold `ENTER` |

## `getControlHitPositions()` Keys

`gimbal-left`, `gimbal-right`, `SA`, `SB`, `SC`, `SD`, `SE`, `SF`, `SG`, `SH`, `S1`, `S2`, `LS`, `RS`, `SIX_1`–`SIX_6`, `SYS`, `MDL`, `RTN`, `PAGE+`, `PAGE-`, `TELE`, `POWER`, `T1+`/`T1-`–`T6+`/`T6-`, `wheel`, and `lcd`.

## Multi-Pointer & Safety Guarantees

- Simultaneous two-pointer gimbal captures are tracked independently by `pointerId` via `setPointerCapture`.
- Releasing or cancelling any key/trim/momentary switch or blurring the browser window automatically releases held keys, momentary `SH`, active touches, and sprung gimbal axes.
- Background drag orbits smoothly; mouse wheel zooms; double-clicking background resets view.
