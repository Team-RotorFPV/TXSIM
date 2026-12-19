/** Every control on the radio. Sticks, pots and sliders run -1..1, right and up positive. */
export type AxisId = 'rud' | 'thr' | 'ail' | 'ele' | 'S1' | 'S2' | 'LS' | 'RS';

/** SF and the momentary SH only ever report -1 (up) or 1 (down). */
export type SwitchId = 'SA' | 'SB' | 'SC' | 'SD' | 'SE' | 'SF' | 'SG' | 'SH';

/**
 * One physical action on the radio. The 3D model, the keyboard, the on-screen
 * controls and the firmware all speak this type.
 */
export type RadioEvent =
  | { type: 'axis'; id: AxisId; value: number }
  /** -1 up, 0 middle, 1 down. */
  | { type: 'switch'; id: SwitchId; value: number }
  /** Six-position selector, 1..6. */
  | { type: 'six'; value: number }
  /**
   * SYS MDL RTN PAGE+ PAGE- TELE ENTER POWER, or T1+ T1- through T6+ T6-.
   */
  | { type: 'key'; id: string; down: boolean }
  /** Detents turned, positive clockwise. */
  | { type: 'wheel'; delta: number }
  /** LCD pixels, 0..479 by 0..271. */
  | { type: 'touch'; phase: 'down' | 'move' | 'up'; x: number; y: number };
