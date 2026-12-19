import type { NavKeyId, SwitchId, TrimNumber } from './types.ts';

/** Scale: 1 world unit = 100 mm (so 174 mm width = 1.74 units, 181 mm height = 1.81 units). */
export const MM = 0.01;

/** Real TX16S Mark II main front face dimensions (mm -> world units). */
export const RADIO_WIDTH = 174 * MM;
export const RADIO_HEIGHT = 181 * MM;
export const BODY_DEPTH = 48 * MM;

/** Resting on the stand, as in the front elevation. */
export const HERO_TILT_X = 0;
export const ANTENNA_TIP = 181 * MM;
export const STAND_BOTTOM = -91 * MM;

export const LCD_PIXEL_WIDTH = 480;
export const LCD_PIXEL_HEIGHT = 272;
/** 4.3-inch 480x272 active panel (94.5 mm x 53.55 mm, exact 480:272 pixel aspect). */
export const LCD_WIDTH = 94.5 * MM;
export const LCD_HEIGHT = 53.55 * MM;
export const LCD_CENTER = { x: 0, y: -43 * MM, z: -5.42 * MM } as const;

/** Gimbal centers at x = +-49 mm, y = +30 mm, outer AG01 ring radius 25.5 mm. */
export const GIMBAL_CENTER_X = 49 * MM;
export const GIMBAL_CENTER_Y = 30 * MM;
export const GIMBAL_OUTER_RADIUS = 25.5 * MM;
export const GIMBAL_MAX_ANGLE = 0.39; // ~22.3 degrees mechanical stick deflection
export const STICK_TRAVEL_RADIUS = 18.5 * MM;

export const DIAL_MAX_ANGLE = (135 * Math.PI) / 180;
export const SLIDER_TRAVEL = 6.5 * MM;
export const SWITCH_THROW_ANGLE = 0.38; // ~21.8 degrees toggle throw
export const WHEEL_STEP_ANGLE = Math.PI / 14;
export const WHEEL_SLOT_HEIGHT = 29 * MM;
export const WHEEL_CENTRE_Z = -19.65 * MM;

export interface SwitchSpec {
  id: SwitchId;
  mode: '3pos' | '2pos' | 'momentary';
  longBat: boolean;
  shoulder: boolean;
  pos: readonly [number, number, number];
  /** Base forward/upward mounting pitch around X, and inward/outward yaw around Y (rad). */
  rotX: number;
  rotY: number;
  rotZ: number;
  label: string;
  labelPos: readonly [number, number];
}

// The top switches stand perpendicular to the curved shoulders. The front four
// point almost directly out of the case and have flat paddle tips.
function toggle(id: SwitchId, side: -1 | 1, outer: boolean, top: boolean): SwitchSpec {
  const mode = id === 'SF' ? '2pos' : id === 'SH' ? 'momentary' : '3pos';
  const x = top ? (outer ? 77 : 72) : (outer ? 63.5 : 48.5);
  const y = top ? (outer ? 70.3 : 73.1) : (outer ? 67.1 : 70.3);
  return {
    id, mode, longBat: !outer, shoulder: top,
    pos: [side * x * MM, y * MM, (top ? (outer ? -15.63 : -32.35) : -1.96) * MM],
    rotX: top ? -1.42 : -0.022,
    rotY: top ? 0 : side * 0.035,
    rotZ: top ? -side * (outer ? 0.59 : 0.36) : side * 0.05,
    label: id + (mode === 'momentary' ? ' (Momentary)' : mode === '2pos' ? ' (2-Pos)' : ' (3-Pos)'),
    labelPos: [(x + (outer ? 8.7 : -8.4)) * side * MM, (y - 1.5) * MM],
  };
}

export const SWITCH_SPECS: readonly SwitchSpec[] = [
  toggle('SF', -1, true, true), toggle('SE', -1, false, true),
  toggle('SA', -1, true, false), toggle('SB', -1, false, false),
  toggle('SC', 1, false, false), toggle('SD', 1, true, false),
  toggle('SG', 1, false, true), toggle('SH', 1, true, true),
];

export const DIAL_SPECS = [
  { id: 'S1' as const, pos: [-19 * MM, 80 * MM, 1.1 * MM] as const, label: 'S1 Dial' },
  { id: 'S2' as const, pos: [19 * MM, 80 * MM, 1.1 * MM] as const, label: 'S2 Dial' },
] as const;

export const SLIDER_SPECS = [
  {
    id: 'LS' as const,
    pos: [-85.86 * MM, 56.35 * MM, -32.4 * MM] as const,
    rotY: -Math.PI / 2,
    label: 'LS Left Slider',
  },
  {
    id: 'RS' as const,
    pos: [85.86 * MM, 56.35 * MM, -32.4 * MM] as const,
    rotY: Math.PI / 2,
    label: 'RS Right Slider',
  },
] as const;

export interface NavKeySpec {
  id: Exclude<NavKeyId, 'ENTER'>;
  text: string;
  pos: readonly [number, number, number];
  size: readonly [number, number];
  variant: 'wide' | 'bar' | 'power';
  label: string;
}

export const NAV_KEY_SPECS: readonly NavKeySpec[] = [
  {
    id: 'SYS',
    text: 'SYS',
    pos: [-65 * MM, -14 * MM, 1.3 * MM],
    size: [22.8 * MM, 8.4 * MM],
    variant: 'wide',
    label: 'SYS (System Menu)',
  },
  {
    id: 'RTN',
    text: 'RTN',
    pos: [-65 * MM, -25 * MM, 1.3 * MM],
    size: [15.38 * MM, 2.12 * MM],
    variant: 'bar',
    label: 'RTN (Return / Back)',
  },
  {
    id: 'PAGE+',
    text: 'PAGE >',
    pos: [-65 * MM, -36 * MM, 1.3 * MM],
    size: [15.38 * MM, 2.12 * MM],
    variant: 'bar',
    label: 'PAGE> (Next Page)',
  },
  {
    id: 'PAGE-',
    text: 'PAGE <',
    pos: [-65 * MM, -47 * MM, 1.3 * MM],
    size: [15.38 * MM, 2.12 * MM],
    variant: 'bar',
    label: 'PAGE< (Previous Page)',
  },
  {
    id: 'TELE',
    text: 'TELE',
    pos: [-65 * MM, -58 * MM, 1.3 * MM],
    size: [15.38 * MM, 2.12 * MM],
    variant: 'bar',
    label: 'TELE (Telemetry)',
  },
  {
    id: 'MDL',
    text: 'MDL',
    pos: [65 * MM, -14 * MM, 1.3 * MM],
    size: [22.8 * MM, 8.4 * MM],
    variant: 'wide',
    label: 'MDL (Model Menu)',
  },
  {
    id: 'POWER',
    text: '',
    pos: [0, 29 * MM, 1.3 * MM],
    size: [29.6 * MM, 9.3 * MM],
    variant: 'power',
    label: 'POWER Button',
  },
] as const;

export interface TrimSpec {
  trim: TrimNumber;
  orientation: 'horizontal' | 'vertical';
  pos: readonly [number, number, number];
  label: string;
}

export const TRIM_SPECS: readonly TrimSpec[] = [
  { trim: 1, orientation: 'horizontal', pos: [41 * MM, -2 * MM, 1.1 * MM], label: 'T1 (Aileron Trim)' },
  { trim: 2, orientation: 'vertical', pos: [17 * MM, 11 * MM, 1.1 * MM], label: 'T2 (Elevator Trim)' },
  { trim: 3, orientation: 'vertical', pos: [-17 * MM, 11 * MM, 1.1 * MM], label: 'T3 (Throttle Trim)' },
  { trim: 4, orientation: 'horizontal', pos: [-41 * MM, -2 * MM, 1.1 * MM], label: 'T4 (Rudder Trim)' },
  { trim: 5, orientation: 'vertical', pos: [-18.5 * MM, 44 * MM, 1.1 * MM], label: 'T5 (Aux Trim)' },
  { trim: 6, orientation: 'vertical', pos: [18.5 * MM, 44 * MM, 1.1 * MM], label: 'T6 (Aux Trim)' },
] as const;

export const SIX_POS_X = [-25, -15, -5, 5, 15, 25].map((v) => v * MM);
export const SIX_POS_Y = 60 * MM;

export const RADIOMASTER_LOGO_Y = 67.9 * MM;
export const SPEAKER_POS = [0, 45 * MM, 0.25 * MM] as const;
export const WHEEL_POS = [65 * MM, -43 * MM, 0.6 * MM] as const;
