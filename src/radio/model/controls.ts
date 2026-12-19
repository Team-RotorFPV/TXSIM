import * as THREE from 'three';
import {
  DIAL_SPECS,
  LCD_CENTER,
  LCD_HEIGHT,
  LCD_WIDTH,
  MM,
  NAV_KEY_SPECS,
  SIX_POS_X,
  SIX_POS_Y,
  SLIDER_SPECS,
  SLIDER_TRAVEL,
  SWITCH_SPECS,
  TRIM_SPECS,
  WHEEL_POS,
  WHEEL_CENTRE_Z,
  WHEEL_SLOT_HEIGHT,
} from '../constants.ts';
import type { RadioMaterialSet } from '../materials.ts';
import type { ProceduralTextureSet } from '../textures.ts';
import type {
  DialRig,
  KeyRig,
  LcdRig,
  NavKeyId,
  SixPosRig,
  SixPosition,
  SliderRig,
  SwitchId,
  SwitchRig,
  TrimNumber,
  TrimRig,
  WheelRig,
} from '../types.ts';

import { group, outline, rounded, sides, tau, tooling, turned, type Resources } from './parts.ts';

export function buildSwitches(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { box, cylinder, ring, mesh } = tooling(res);
  const switches = {} as Record<SwitchId, SwitchRig>;
  const markers = {} as Record<SwitchId, THREE.Object3D>;
  for (const spec of SWITCH_SPECS) {
    const id = spec.id;
    const top = spec.shoulder;
    const root = group(parent, 'Switch ' + id);
    root.position.set(...spec.pos);
    root.rotation.set(spec.rotX, spec.rotY, spec.rotZ, 'ZXY');
    // Recess, anodized castellated lock nut and a black pivot socket.
    if (!top) {
      cylinder(root, m.darkRecess, [0,0,-0.29], 5.35, 1.14, 48, 5.68);
      ring(root, m.graphiteTrim, [0,0,0.18], 5.47, 4.97, 0.52, 0.19);
    }
    const radius = top ? 4.59 : 4.12;
    cylinder(root, m.deepRed, [0,0,-0.23], radius, top ? 4.1 : 1.86, 40, radius + 0.73);
    ring(root, m.redAnodized, [0,0,1.21], radius, 2.24, 2.86, 0.31, 44);
    for (const sign of sides) {
      box(root, m.deepRed, [sign * (radius - 0.67),0,2.55], [1.31,0.95,0.33], 0.13);
    }
    ring(root, m.silverEdge, [0,0,2.44], 2.61, 2.28, 0.47, 0.11);
    cylinder(root, m.darkRecess, [0,0,2.26], 2.38, 0.71, 28);
    const pivot = group(root, 'Toggle lever', 0, 0, 2.35);
    const length = spec.longBat ? 18.4 : 12.45;
    const stem = length - 6.18;
    cylinder(pivot, m.chromeToggle, [0,0,stem / 2], 1.05, stem + 0.6, 24, 1.35);
    const paddle = box(pivot, m.chromeToggle, [0,0,stem + 2.8], [3.53,1.56,7.02], 0.45);
    paddle.rotation.z = top ? -spec.rotZ * 0.85 : spec.rotZ;
    box(pivot, m.silverEdge, [0,0,length + 0.12], [3.13,1.18,0.25], 0.12);
    mesh(pivot, new THREE.SphereGeometry(1.65, 16, 10), m.cncDarkMetal, 0,0,0.52);
    const hitMesh = cylinder(pivot, m.hitCollider, [0,0,length * 0.47], top ? 3.4 : 5.04, length + 5.9, 18);
    hitMesh.name = 'hit-' + id;
    markers[id] = group(pivot, 'Lever contact', 0, 0, length - 1.4);
    switches[id] = { id, mode: spec.mode, root, pivot, hitMesh, basePitchRad: spec.rotX };
  }
  return { switches, markers };
}

export function buildDials(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { mesh, box, cylinder, ring } = tooling(res);
  const dials = {} as Record<'S1' | 'S2', DialRig>;
  for (const spec of DIAL_SPECS) {
    const root = group(parent, 'Potentiometer ' + spec.id);
    root.position.set(...spec.pos);
    root.position.y -= 2.34 * MM;
    root.rotation.x = -0.254;
    cylinder(root, m.darkRecess, [0,0,0], 5.97, 2.75, 48, 6.45);
    ring(root, m.cncDarkMetal, [0,0,1.2], 5.78, 3.08, 1.15);
    const rotor = group(root, 'Knurled knob', 0, 0, 7.1);
    mesh(rotor, turned([[0,-5.43],[4.67,-5.43],[5.06,-5.2],[5.14,-4.91],
      [5.14,5.05],[4.94,5.37],[0,5.37]], 60), m.knurledRed);
    ring(rotor, m.silverEdge, [0,0,5.21], 5.05, 4.44, 0.5, 0.17);
    cylinder(rotor, m.redAnodized, [0,0,5.44], 4.53, 0.35, 48);
    cylinder(rotor, m.ink, [0,3.69,5.64], 0.54, 0.14, 18);
    box(rotor, m.ink, [0,4.74,4.9], [0.63,0.26,0.96], 0.1);
    const hitMesh = cylinder(root, m.hitCollider, [0,0,6], 6.62, 15.2, 24);
    dials[spec.id] = { id: spec.id, root, rotor, hitMesh };
  }
  return dials;
}

export function buildSliders(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const result = {} as Record<'LS' | 'RS', SliderRig>;
  const { box, cylinder } = tooling(res);
  for (const spec of SLIDER_SPECS) {
    const sign = spec.id === 'LS' ? -1 : 1;
    const root = group(parent, 'Shoulder slider ' + spec.id);
    root.position.set(...spec.pos);
    root.rotation.set(-0.304, spec.rotY, 0, 'YXZ');
    box(root, m.darkRecess, [0, -0.15, -0.97], [7.58, 18.36, 2.32], 0.78);
    box(root, m.darkRecess, [0, -0.15, 0.11], [3.52, 16.83, 0.78], 0.33);
    const thumb = group(root, 'Slider tab');
    box(thumb, m.graphiteTrim, [0,0,0.42], [5.85, 4.68, 3.84], 0.74);
    box(thumb, m.rubberGrip, [0,0,2.45], [6.34, 4.81, 1.61], 0.51);
    for (let i = -1; i <= 1; i++) box(thumb, m.graphiteTrim, [0, i * 1.16, 3.26], [5.49,0.44,0.39], 0.15);
    cylinder(thumb, m.darkRecess, [0,0,3.42], 0.74, 0.26, 16);
    const hitMesh = box(root, m.hitCollider, [0,0,1.48], [10,22.8,8]);
    const thumbTip = group(thumb, 'Slider contact', 0, 0, 3.13);
    // The side tab is only a few pixels wide in front elevation. Its printed
    // LS/RS legend on the shoulder is also a useful drag target on a phone.
    const labelHit = box(parent, m.hitCollider, [sign * 80.52,55.4,-2.85], [10.34,13.9,6.2]);
    result[spec.id] = { id: spec.id, root, thumb, thumbTip, hitMesh, labelHit, trackTravel: SLIDER_TRAVEL };
  }
  return result;
}

export function buildKeys(parent: THREE.Group, m: RadioMaterialSet, textures: ProceduralTextureSet, res: Resources) {
  const { plate, plane } = tooling(res);
  const keys = {} as Record<Exclude<NavKeyId, 'ENTER'>, KeyRig>;
  for (const spec of NAV_KEY_SPECS) {
    const root = group(parent, spec.id);
    root.position.set(spec.pos[0], spec.pos[1], 0);
    const cap = group(root, 'Moving keycap');
    const w = spec.size[0] / MM, h = spec.size[1] / MM;
    const wide = spec.variant === 'wide', bar = spec.variant === 'bar';
    const sign = spec.id === 'MDL' ? -1 : 1;
    const profile = (extra: number) => {
      const a = w/2 + extra, b = h/2 + extra;
      if (wide) {
        return outline([[-sign * (a + 1.65), b], [sign * (a + 1.6), b],
          [sign * (a - 0.68), -b], [-sign * (a + 1.65), -b]], 0.96);
      }
      return rounded(2 * a, 2 * b, bar ? 0.82 : 0.91);
    };
    plate(root, m.darkRecess, profile(bar ? 0.44 : 0.34), [0,0,0.046], 0.54, 0.18);
    const d = wide ? 1.11 : bar ? 1.67 : 2.21;
    plate(cap, m.keyRed, profile(0), [0,0,d/2 + 0.14], d, bar ? 0.28 : 0.24, [w, h]);
    if (wide) {
      const legend = new THREE.MeshBasicMaterial({
        map: textures.keyLegends.get(spec.id), transparent: true,
        depthWrite: false, toneMapped: false, color: 0xfff7ed,
      });
      res.push(legend);
      plane(cap, legend, [sign * 1.12, 0, d + 0.21], w - 1.3, h - 0.35);
    }
    const hitMesh = tooling(res).box(root, m.hitCollider, [0, 0, 0.73], [w + 2.2, bar ? 8.7 : h + 1.43, 4.5]);
    hitMesh.name = 'hit-' + spec.id;
    keys[spec.id] = { id: spec.id, root, cap, hitMesh, pressAxis: new THREE.Vector3(0,0,-1), pressDepth: MM * (wide ? 0.67 : 0.92) };
  }
  return keys;
}

export function buildTrims(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const trims = {} as Record<TrimNumber, TrimRig>;
  const markers: Record<string, THREE.Object3D> = {};
  const { plate, box } = tooling(res);
  for (const spec of TRIM_SPECS) {
    const root = group(parent, 'Trim T' + spec.trim);
    root.position.set(spec.pos[0], spec.pos[1], 0);
    const horizontal = spec.orientation === 'horizontal';
    const rocker = group(root, 'Spring rocker');
    const axes = (x: number, y: number, z: number) => horizontal ? [y,x,z] as const : [x,y,z] as const;
    const base = axes(4.37, 13.55, 0.66);
    plate(root, m.darkRecess, rounded(base[0], base[1], 0.93), [0,0,0.17], 0.63, 0.21);
    box(rocker, m.graphitePlastic, [0,0,0.88], axes(3.8,11.21,1.64), 0.74);
    box(rocker, m.cncDarkMetal, [0,0,1.79], axes(3.85,6.1,1.88), 0.51);
    for (let j = -2; j <= 2; ++j) {
      box(rocker, m.graphiteTrim, axes(0,j * 1.08,2.74), axes(3.86,0.52,0.54), 0.21);
    }
    const hit = (s: number) => {
      const part = box(root, m.hitCollider, axes(0, s * 3.82, 1.64), axes(7.38,7.62,4.88));
      const id = 'T' + spec.trim + (s > 0 ? '+' : '-');
      part.name = 'hit-' + id;
      markers[id] = part;
      return part;
    };
    trims[spec.trim] = { trim: spec.trim, orientation: spec.orientation, root, rocker,
      plusHitMesh: hit(1), minusHitMesh: hit(-1) };
  }
  return { trims, markers };
}

export function buildSixPos(parent: THREE.Group, m: RadioMaterialSet, res: Resources): SixPosRig {
  const { plate, box } = tooling(res);
  const buttons: SixPosRig['buttons'] = [];
  for (let i = 0; i < SIX_POS_X.length; i++) {
    const value = (i + 1) as SixPosition;
    const s = i < 3 ? 1 : -1;
    const profile = outline([[-s * 4.26,0.7], [s * 0.28,0.7], [s * 2.75,2.15],
      [s * 4.6,2.15], [s * 2.1,0], [s * 4.6,-2.1], [s * 2.75,-2.1],
      [s * 0.28,-0.9], [-s * 4.26,-0.9]], 0.36);
    const root = group(parent, 'Mode button ' + value, SIX_POS_X[i] / MM, SIX_POS_Y / MM + 1.12, 0);
    const cap = group(root, 'Light pipe');
    const ledMat = new THREE.MeshStandardMaterial({ color: 0xb8b9bd, roughness: 0.39,
      metalness: 0.17, emissive: 0x86dfff, emissiveIntensity: 0 });
    res.push(ledMat);
    plate(root, m.darkRecess, profile, [0,0,0.18], 0.68, 0.27);
    plate(cap, ledMat, profile, [0,0,0.86], 1.18, 0.12);
    const hitMesh = box(root, m.hitCollider, [0,0,1.03], [9.93,6.96,3.71]);
    buttons.push({ value, cap, ledMat, hitMesh });
  }
  return { buttons };
}

/** Each row has flat-topped teeth and a machined trough. Staggering the
 * cuts produces the fine cross-hatch without a band of diagonal triangles. */
function rollerSurface(radius: number, width: number) {
  const rows = 10, teeth = 128;
  const vertices: number[] = [], uv: number[] = [];
  const point = (x: number, t: number, r: number) => {
    const phi = t * tau / teeth;
    vertices.push((x / rows - 0.5) * width, r * Math.sin(phi), r * Math.cos(phi));
    uv.push(x / rows, t / teeth);
  };
  for (let x = 0; x < rows; ++x) {
    for (let i = 0; i < teeth; ++i) {
      const t = i + (x % 2) / 2;
      const base = (j: number) => point(x + (j === 1 || j === 2 ? 1 : 0), t + (j >= 2 ? 1 : 0), radius - 0.18);
      const top = (j: number) => point(x + (j === 1 || j === 2 ? 0.88 : 0.12), t + (j >= 2 ? 0.74 : 0.26), radius);
      for (let j = 0; j < 4; ++j) {
        const k = (j + 1) % 4;
        base(j); base(k); top(k);
        base(j); top(k); top(j);
      }
      top(0); top(1); top(2);
      top(0); top(2); top(3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

export function buildWheel(parent: THREE.Group, m: RadioMaterialSet, res: Resources): WheelRig {
  const { box, plate, cylinder, mesh } = tooling(res);
  const root = group(parent, 'Menu encoder', WHEEL_POS[0] / MM, WHEEL_POS[1] / MM, 0);
  const h = WHEEL_SLOT_HEIGHT / MM;
  const rim = rounded(12, h + 1.43, 0.92);
  rim.holes.push(rounded(10.46, h, 0.45));
  plate(root, m.darkRecess, rim, [0,0,-1.5], 3.58, 0.13);
  box(root, m.darkRecess, [0,0,-9.9], [13.2,34,2.1]);
  const pressGroup = group(root, 'Encoder push', 0,0,WHEEL_CENTRE_Z / MM);
  const drum = group(pressGroup, 'Knurled roller');
  mesh(drum, rollerSurface(24.54, 8.7), m.rollerRed);
  for (const sign of sides) {
    cylinder(drum, m.redAnodized, [sign * 4.54,0,0], 24.49, 0.51, 96, 24.38).rotation.y = sign * Math.PI / 2;
  }
  const hitMesh = box(root, m.hitCollider, [0, 0, 2.47], [13.3, h + 2, 7.82]);
  return { root, drum, pressGroup, hitMesh };
}

export function buildLcd(
  parent: THREE.Group,
  lcdCanvas: HTMLCanvasElement,
  disposables: Array<{ dispose(): void }>,
): LcdRig {
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const lcdTexture = track(new THREE.CanvasTexture(lcdCanvas));
  lcdTexture.colorSpace = THREE.SRGBColorSpace;
  lcdTexture.minFilter = THREE.LinearMipmapLinearFilter;
  lcdTexture.anisotropy = 4;
  lcdTexture.magFilter = THREE.LinearFilter;
  lcdTexture.generateMipmaps = true;

  const backlightColor = new THREE.Color(0x000000);
  const offColor = new THREE.Color(0x77787d);

  // Reflections belong on the cover glass. Keep the EdgeTX framebuffer emissive.
  const screenMaterial = track(
    new THREE.MeshPhysicalMaterial({
      specularIntensity: 0,
      color: offColor.clone(),
      emissiveMap: lcdTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0,
      roughness: 0.42,
      metalness: 0.0,
      envMapIntensity: 0.06,
      toneMapped: false,
    }),
  );

  const screenMesh = new THREE.Mesh(
    track(new THREE.PlaneGeometry(LCD_WIDTH, LCD_HEIGHT)),
    screenMaterial,
  );
  screenMesh.position.set(LCD_CENTER.x, LCD_CENTER.y, LCD_CENTER.z);
  screenMesh.name = 'hit-lcd';
  parent.add(screenMesh);

  // Specular-only anti-reflective cover glass (black diffuse base = zero milky veil)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.012,
      roughness: 0.06,
      metalness: 0.0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.06,
      envMapIntensity: 0.24,
      depthWrite: false,
    }),
  );
  const glassMesh = new THREE.Mesh(
    track(new THREE.PlaneGeometry(LCD_WIDTH, LCD_HEIGHT)),
    glassMat,
  );
  glassMesh.position.set(LCD_CENTER.x, LCD_CENTER.y, LCD_CENTER.z + 0.32 * MM);
  parent.add(glassMesh);

  return {
    screenMesh,
    screenMaterial,
    glassMesh,
    backlightColor,
    offColor,
    localOrigin: new THREE.Vector3(LCD_CENTER.x, LCD_CENTER.y, LCD_CENTER.z),
    localRight: new THREE.Vector3(1, 0, 0),
    localUp: new THREE.Vector3(0, 1, 0),
    width: LCD_WIDTH,
    height: LCD_HEIGHT,
  };
}
