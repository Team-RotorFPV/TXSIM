import type * as THREE from 'three';
import type { AxisId, RadioEvent, SwitchId } from '../types';

export type { AxisId, RadioEvent, SwitchId };

export type NavKeyId = 'SYS' | 'MDL' | 'RTN' | 'PAGE+' | 'PAGE-' | 'TELE' | 'ENTER' | 'POWER';

export type TrimNumber = 1 | 2 | 3 | 4 | 5 | 6;

export type TrimKeyId =
  | 'T1+' | 'T1-'
  | 'T2+' | 'T2-'
  | 'T3+' | 'T3-'
  | 'T4+' | 'T4-'
  | 'T5+' | 'T5-'
  | 'T6+' | 'T6-';

export type RadioKeyId = NavKeyId | TrimKeyId;

export type SixPosition = 1 | 2 | 3 | 4 | 5 | 6;

export interface RadioState {
  axes: Record<AxisId, number>;
  switches: Record<SwitchId, number>;
  six: SixPosition;
  keysDown: Set<string>;
  wheelAngle: number;
  powerOn: boolean;
}

export interface StickPose {
  x: number;
  y: number;
}

export interface ProjectedControlHit {
  /** Control identifier (axis/stick, switch, key, six button, wheel, or LCD). */
  id: string;
  /** Human-readable hover label. */
  label: string;
  /** Client-space X relative to the host element's top-left corner (CSS pixels). */
  x: number;
  /** Client-space Y relative to the host element's top-left corner (CSS pixels). */
  y: number;
  /** Normalized device coordinate X (-1..1). */
  ndcX: number;
  /** Normalized device coordinate Y (-1..1). */
  ndcY: number;
  /** True when inside viewport and facing camera. */
  visible: boolean;
}

export type ControlDescriptor =
  | { kind: 'stick'; side: 'left' | 'right'; label: string }
  | { kind: 'switch'; id: SwitchId; mode: '3pos' | '2pos' | 'momentary'; label: string }
  | { kind: 'dial'; id: 'S1' | 'S2'; label: string }
  | { kind: 'slider'; id: 'LS' | 'RS'; label: string }
  | { kind: 'six'; value: SixPosition; label: string }
  | { kind: 'key'; id: NavKeyId; label: string }
  | { kind: 'trim'; trim: TrimNumber; dir: '+' | '-'; id: TrimKeyId; label: string }
  | { kind: 'wheel'; label: string }
  | { kind: 'lcd'; label: string };

export type RadioView = 'front' | 'left' | 'right' | 'rear' | 'detail';

export interface RadioHandle {
  apply(event: RadioEvent): void;
  resetView(): void;
  /** Move to an inspection view, optionally skipping the animated transition. */
  setView(view: RadioView, instant?: boolean): void;
  setPower(on: boolean): void;
  destroy(): void;
  /** Optional helper returning projected CSS-pixel coordinates for automated hit testing. */
  getControlHitPositions?(): Record<string, ProjectedControlHit>;
}

export interface GimbalRig {
  side: 'left' | 'right';
  root: THREE.Group;
  outerCradle: THREE.Group;
  innerHub: THREE.Group;
  stickGroup: THREE.Group;
  stickTipMarker: THREE.Object3D;
  shaftHit: THREE.Mesh;
  hitMesh: THREE.Mesh;
  localCenter: THREE.Vector3;
  planeNormal: THREE.Vector3;
}

export interface SwitchRig {
  id: SwitchId;
  mode: '3pos' | '2pos' | 'momentary';
  root: THREE.Group;
  pivot: THREE.Group;
  hitMesh: THREE.Mesh;
  basePitchRad: number;
}

export interface DialRig {
  id: 'S1' | 'S2';
  root: THREE.Group;
  rotor: THREE.Group;
  hitMesh: THREE.Mesh;
}

export interface SliderRig {
  id: 'LS' | 'RS';
  root: THREE.Group;
  thumb: THREE.Group;
  thumbTip: THREE.Group;
  hitMesh: THREE.Mesh;
  labelHit: THREE.Mesh;
  trackTravel: number;
}

export interface KeyRig {
  id: NavKeyId;
  root: THREE.Group;
  cap: THREE.Group;
  hitMesh: THREE.Mesh;
  pressAxis: THREE.Vector3;
  pressDepth: number;
}

export interface TrimRig {
  trim: TrimNumber;
  orientation: 'horizontal' | 'vertical';
  root: THREE.Group;
  rocker: THREE.Group;
  plusHitMesh: THREE.Mesh;
  minusHitMesh: THREE.Mesh;
}

export interface SixPosRig {
  buttons: Array<{
    value: SixPosition;
    cap: THREE.Group;
    ledMat: THREE.MeshStandardMaterial;
    hitMesh: THREE.Mesh;
  }>;
}

export interface WheelRig {
  root: THREE.Group;
  drum: THREE.Group;
  pressGroup: THREE.Group;
  hitMesh: THREE.Mesh;
}

export interface LcdRig {
  screenMesh: THREE.Mesh;
  screenMaterial: THREE.MeshStandardMaterial;
  glassMesh: THREE.Mesh;
  backlightColor: THREE.Color;
  offColor: THREE.Color;
  localOrigin: THREE.Vector3;
  localRight: THREE.Vector3;
  localUp: THREE.Vector3;
  width: number;
  height: number;
}

export interface RadioAssembly {
  root: THREE.Group;
  gimbals: { left: GimbalRig; right: GimbalRig };
  switches: Record<SwitchId, SwitchRig>;
  dials: Record<'S1' | 'S2', DialRig>;
  sliders: Record<'LS' | 'RS', SliderRig>;
  keys: Record<Exclude<NavKeyId, 'ENTER'>, KeyRig>;
  trims: Record<TrimNumber, TrimRig>;
  sixPos: SixPosRig;
  wheel: WheelRig;
  lcd: LcdRig;
  powerHaloMat: THREE.MeshStandardMaterial;
  hitObjects: THREE.Object3D[];
  occlusionObjects: THREE.Object3D[];
  hitMeta: WeakMap<THREE.Object3D, ControlDescriptor>;
  hitRegistry: Map<string, { object: THREE.Object3D; label: string }>;
  contactShadowTexture: THREE.Texture;
  disposables: Array<{ dispose(): void }>;
}
