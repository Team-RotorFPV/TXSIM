import * as THREE from 'three';
import {
  DIAL_MAX_ANGLE,
  DIAL_SPECS,
  GIMBAL_MAX_ANGLE,
  MM,
  NAV_KEY_SPECS,
  SLIDER_SPECS,
  SWITCH_SPECS,
  SWITCH_THROW_ANGLE,
  TRIM_SPECS,
  WHEEL_CENTRE_Z,
} from '../constants.ts';
import type { AnimatedPose } from '../state.ts';
import type { RadioAssembly, RadioState, SixPosition, SwitchId, TrimNumber } from '../types.ts';
import { createRadioMaterials } from '../materials.ts';
import { createProceduralTextures } from '../textures.ts';
import { buildChassis } from './chassis.ts';
import {
  buildDials,
  buildKeys,
  buildLcd,
  buildSixPos,
  buildSliders,
  buildSwitches,
  buildTrims,
  buildWheel,
} from './controls.ts';
import { buildGimbal } from './gimbals.ts';
import { batchDetails } from './parts.ts';

export function buildRadioAssembly(
  lcdCanvas: HTMLCanvasElement,
  anisotropy: number,
): RadioAssembly {
  const root = new THREE.Group();
  root.name = 'radiomaster-tx16s';

  const textures = createProceduralTextures(anisotropy);
  const materials = createRadioMaterials(textures);
  const disposables: Array<{ dispose(): void }> = [...textures.all, ...materials.all];

  // 1. Chassis & Body
  const chassis = buildChassis(materials);
  root.add(chassis.group);
  disposables.push(...chassis.disposables);

  // 2. Gimbals
  const leftGimbal = buildGimbal('left', materials, disposables);
  const rightGimbal = buildGimbal('right', materials, disposables);
  root.add(leftGimbal.root);
  root.add(rightGimbal.root);

  // 3. Controls
  const { switches, markers: switchMarkers } = buildSwitches(root, materials, disposables);
  const dials = buildDials(root, materials, disposables);
  const sliders = buildSliders(root, materials, disposables);
  const keys = buildKeys(root, materials, textures, disposables);
  const { trims, markers: trimMarkers } = buildTrims(root, materials, disposables);
  const sixPos = buildSixPos(root, materials, disposables);
  const wheel = buildWheel(root, materials, disposables);
  const lcd = buildLcd(root, lcdCanvas, disposables);

  // 4. Register interactive hit colliders & projected hit markers
  const hitObjects: THREE.Object3D[] = [];
  const hitMeta = new WeakMap<THREE.Object3D, Parameters<RadioAssembly['hitMeta']['set']>[1]>();
  const hitRegistry = new Map<string, { object: THREE.Object3D; label: string }>();

  const registerHit = (
    hitObj: THREE.Object3D,
    descriptor: Parameters<RadioAssembly['hitMeta']['set']>[1],
    registryId?: string,
    markerObj?: THREE.Object3D,
  ) => {
    hitObjects.push(hitObj);
    hitMeta.set(hitObj, descriptor);
    if (registryId) {
      hitRegistry.set(registryId, { object: markerObj ?? hitObj, label: descriptor.label });
    }
  };

  registerHit(
    leftGimbal.hitMesh,
    { kind: 'stick', side: 'left', label: 'Left Gimbal (Throttle / Rudder)' },
    'gimbal-left',
    leftGimbal.stickTipMarker,
  );
  registerHit(
    rightGimbal.hitMesh,
    { kind: 'stick', side: 'right', label: 'Right Gimbal (Elevator / Aileron)' },
    'gimbal-right',
    rightGimbal.stickTipMarker,
  );

  for (const gimbal of [leftGimbal, rightGimbal]) {
    registerHit(gimbal.shaftHit, hitMeta.get(gimbal.hitMesh)!);
  }

  for (const spec of SWITCH_SPECS) {
    const rig = switches[spec.id];
    registerHit(
      rig.hitMesh,
      { kind: 'switch', id: spec.id, mode: spec.mode, label: spec.label },
      spec.id,
      switchMarkers[spec.id],
    );
  }

  for (const spec of DIAL_SPECS) {
    const rig = dials[spec.id];
    registerHit(rig.hitMesh, { kind: 'dial', id: spec.id, label: spec.label }, spec.id, rig.rotor);
  }

  for (const spec of SLIDER_SPECS) {
    const rig = sliders[spec.id];
    const desc = { kind: 'slider' as const, id: spec.id, label: spec.label };
    registerHit(rig.hitMesh, desc, spec.id, rig.thumbTip);
    registerHit(rig.labelHit, desc);
  }

  for (const spec of NAV_KEY_SPECS) {
    const rig = keys[spec.id];
    registerHit(rig.hitMesh, { kind: 'key', id: spec.id, label: spec.label }, spec.id, rig.cap);
  }

  for (const spec of TRIM_SPECS) {
    const rig = trims[spec.trim];
    const plusId = `T${spec.trim}+` as const;
    const minusId = `T${spec.trim}-` as const;
    registerHit(
      rig.plusHitMesh,
      { kind: 'trim', trim: spec.trim, dir: '+', id: plusId, label: `${spec.label} +` },
      plusId,
      trimMarkers[plusId],
    );
    registerHit(
      rig.minusHitMesh,
      { kind: 'trim', trim: spec.trim, dir: '-', id: minusId, label: `${spec.label} -` },
      minusId,
      trimMarkers[minusId],
    );
  }

  for (const btn of sixPos.buttons) {
    registerHit(
      btn.hitMesh,
      { kind: 'six', value: btn.value, label: `6-Pos Mode ${btn.value}` },
      `SIX_${btn.value}`,
      btn.cap,
    );
  }

  registerHit(
    wheel.hitMesh,
    { kind: 'wheel', label: 'Rotary Scroll Wheel / ENTER' },
    'wheel',
    wheel.hitMesh,
  );
  registerHit(lcd.screenMesh, { kind: 'lcd', label: 'Touchscreen LCD' }, 'lcd', lcd.screenMesh);

  const { occlusionObjects } = chassis;
  const moving = [
    leftGimbal.outerCradle, leftGimbal.innerHub, rightGimbal.outerCradle, rightGimbal.innerHub,
    ...Object.values(switches).map(s => s.pivot), ...Object.values(dials).map(s => s.rotor),
    ...Object.values(sliders).map(s => s.thumb), ...Object.values(keys).map(s => s.cap),
    ...Object.values(trims).map(s => s.rocker), ...sixPos.buttons.map(b => b.cap), wheel.pressGroup, wheel.drum,
  ];
  const independent = new Set<THREE.Object3D>([...occlusionObjects, ...moving, lcd.screenMesh, ...hitObjects]);
  batchDetails(root, disposables, independent);
  for (const joint of moving) batchDetails(joint, disposables, independent);

  return {
    root,
    gimbals: { left: leftGimbal, right: rightGimbal },
    switches,
    dials,
    sliders,
    keys,
    trims,
    sixPos,
    wheel,
    lcd,
    powerHaloMat: chassis.powerHaloMat,
    hitObjects,
    occlusionObjects,
    hitMeta,
    hitRegistry,
    contactShadowTexture: textures.contactShadow,
    disposables,
  };
}

export function applyPoseToAssembly(
  assembly: RadioAssembly,
  pose: AnimatedPose,
  state: RadioState,
): void {
  // 1. Gimbals (Mode 2: left = rud/thr, right = ail/ele)
  assembly.gimbals.left.outerCradle.rotation.x = -pose.axes.thr * GIMBAL_MAX_ANGLE;
  assembly.gimbals.left.innerHub.rotation.y = pose.axes.rud * GIMBAL_MAX_ANGLE;

  assembly.gimbals.right.outerCradle.rotation.x = -pose.axes.ele * GIMBAL_MAX_ANGLE;
  assembly.gimbals.right.innerHub.rotation.y = pose.axes.ail * GIMBAL_MAX_ANGLE;

  // 2. Switches
  const switchIds: SwitchId[] = ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH'];
  for (const id of switchIds) {
    assembly.switches[id].pivot.rotation.x = pose.switches[id] * SWITCH_THROW_ANGLE;
  }

  // 3. Dials (S1, S2: +1 = clockwise = negative rotation around +Z)
  assembly.dials.S1.rotor.rotation.z = -pose.axes.S1 * DIAL_MAX_ANGLE;
  assembly.dials.S2.rotor.rotation.z = -pose.axes.S2 * DIAL_MAX_ANGLE;

  // 4. Side Sliders (LS, RS)
  assembly.sliders.LS.thumb.position.y = pose.axes.LS * assembly.sliders.LS.trackTravel;
  assembly.sliders.RS.thumb.position.y = pose.axes.RS * assembly.sliders.RS.trackTravel;

  // 5. Navigation Keys & Power Key
  for (const spec of NAV_KEY_SPECS) {
    const press = pose.keyPress[spec.id] ?? 0;
    assembly.keys[spec.id].cap.position.z = -press * assembly.keys[spec.id].pressDepth;
  }

  // 6. Trims T1..T6
  for (let t = 1; t <= 6; t++) {
    const rig = assembly.trims[t as TrimNumber];
    const tilt = pose.trimTilt[t] ?? 0;
    if (rig.orientation === 'horizontal') {
      rig.rocker.position.x = tilt * 1.6 * MM;
      rig.rocker.rotation.y = tilt * 0.14;
    } else {
      rig.rocker.position.y = tilt * 1.6 * MM;
      rig.rocker.rotation.x = -tilt * 0.14;
    }
  }

  // 7. 6-Position Tactile Chevron Buttons with Embedded LED Light-Pipes
  for (const btn of assembly.sixPos.buttons) {
    const press = pose.sixPress[btn.value] ?? 0;
    btn.cap.position.z = -press * 0.65 * MM;
    const isActive = state.six === (btn.value as SixPosition);
    const glow = isActive ? pose.powerGlow * 1.1 : 0;
    btn.ledMat.emissiveIntensity = glow;
    btn.ledMat.color.setHex(isActive && pose.powerGlow > 0.1 ? 0xe4f9ff : 0xb8b7bb);
  }

  // 8. Rotary Wheel & ENTER press
  assembly.wheel.drum.rotation.x = pose.wheelAngle;
  const enterPress = pose.keyPress['ENTER'] ?? 0;
  assembly.wheel.pressGroup.position.z = WHEEL_CENTRE_Z - enterPress * 0.87 * MM;

  // 9. LCD Backlight & Status LEDs (1:1 crisp un-washed EdgeTX color output)
  assembly.lcd.screenMaterial.emissiveIntensity = pose.powerGlow;
  assembly.lcd.screenMaterial.color
    .copy(assembly.lcd.offColor)
    .lerp(assembly.lcd.backlightColor, pose.powerGlow);

  assembly.powerHaloMat.emissiveIntensity = pose.powerGlow * 0.66;
  assembly.powerHaloMat.color.setHex(pose.powerGlow > 0.1 ? 0xe0e9f0 : 0x777279);
}
