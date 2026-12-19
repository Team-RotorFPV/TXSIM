import * as THREE from 'three';
import { GIMBAL_CENTER_X, GIMBAL_CENTER_Y, GIMBAL_OUTER_RADIUS, MM } from '../constants.ts';
import type { RadioMaterialSet } from '../materials.ts';
import type { GimbalRig } from '../types.ts';
import { disc, group, rounded, sides, tau, tooling, turned, type Resources } from './parts.ts';

const PIVOT_Z = -13.1;
const TIP_Z = 30.15;

/** A cylindrical shutter slides under the rectangular aperture as the gimbal rotates. */
function shutter() {
  const pos: number[] = [], uv: number[] = [], tri: number[] = [];
  const steps = 48, r = 16.05;
  for (let j = 0; j <= steps; j++) {
    const v = j / steps;
    const a = (v - 0.5) * 2.92;
    for (const sign of sides) {
      pos.push(sign * 17.14, r * Math.sin(a), r * Math.cos(a));
      uv.push((sign + 1) / 2, v);
    }
    const k = 2 * j;
    if (j) tri.push(k - 2, k - 1, k + 1, k - 2, k + 1, k);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(tri);
  geo.computeVertexNormals();
  return geo;
}

function buildStick(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { mesh, cylinder, ring } = tooling(res);
  const spindle = group(parent, 'Adjustable stick end', 0, 0, -PIVOT_Z);
  // Base collet, dark central shaft and two independently machined grips.
  cylinder(spindle, m.darkRecess, [0,0,3.7], 4.26, 2.25, 32, 5);
  ring(spindle, m.cncDarkMetal, [0,0,4.9], 3.72, 1.74, 1.22, 0.27);
  cylinder(spindle, m.cncDarkMetal, [0,0,10.28], 2.22, 12.4, 32, 2.8);
  cylinder(spindle, m.redAnodized, [0,0,12.38], 3.19, 2.45, 40, 2.87);
  const red = turned([[2.84,11.96], [3.63,12.66], [3.85,13.45], [3.85,18.16],
    [3.57,18.52], [3.27,18.56], [3.27,18.93], [3.74,19.05],
    [3.8,19.56], [3.65,22.64], [3.8,25.94], [4.1,26.67], [4.1,27.24], [3.75,27.63], [0,27.63]], 48);
  mesh(spindle, red, m.knurledRed);
  ring(spindle, m.deepRed, [0,0,18.74], 3.6, 3.1, 0.32, 0.07);
  for (const z of [13.56, 17.94, 19.49, 26.76]) {
    ring(spindle, m.redAnodized, [0,0,z], z === 26.76 ? 4.16 : 3.89, 3.51, 0.27, 0.1);
  }
  // The crown is hollow. Each serration has a small, flat machined top.
  cylinder(spindle, m.deepRed, [0,0,27.7], 3.44, 0.5, 40);
  cylinder(spindle, m.darkRecess, [0,0,27.98], 1.15, 0.17, 6);
  const vertices: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = tau * i / 12, da = tau / 24;
    const point = (az: number, r: number, z: number) => [Math.cos(az)*r, Math.sin(az)*r, z];
    const p = point(a - da,4.08,27.05), q = point(a + da,4.08,27.05);
    const u = point(a - da,2.32,27.7), v = point(a + da,2.32,27.7);
    const tipL = point(a - da*0.29,3.93,TIP_Z-0.14), tipR = point(a + da*0.29,3.93,TIP_Z-0.14);
    const tip = point(a,3.1,TIP_Z);
    vertices.push(...p,...q,...tipR, ...p,...tipR,...tipL, ...q,...v,...tipR, ...v,...tip,...tipR,
      ...v,...u,...tip, ...u,...p,...tipL, ...u,...tipL,...tip, ...tipL,...tipR,...tip);
  }
  const crown = new THREE.BufferGeometry();
  crown.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  crown.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(vertices.length * 2 / 3), 2));
  crown.computeVertexNormals();
  mesh(spindle, crown, m.redAnodized);
  const shaftHit = cylinder(spindle, m.hitCollider, [0,0,17.8], 5.12, 29, 18);
  const stickTipMarker = group(spindle, 'Thumb contact', 0, 0, TIP_Z - 1.1);
  return { stickGroup: spindle, shaftHit, stickTipMarker };
}

export function buildGimbal(
  side: 'left' | 'right', m: RadioMaterialSet, res: Resources,
): GimbalRig {
  const { mesh, cylinder, plate, ring, box } = tooling(res);
  const root = new THREE.Group();
  root.name = side + ' gimbal';
  const x = (side === 'left' ? -1 : 1) * GIMBAL_CENTER_X;
  const y = GIMBAL_CENTER_Y;
  root.position.set(x, y, 0);
  const r = GIMBAL_OUTER_RADIUS / MM;
  // Wide black surround, distinctly separate from the narrower red face disc.
  mesh(root, turned([[r + 0.25,-0.9],[r + 1.82,0.1],[r + 1.7,0.75],
    [r + 0.82,3.72],[r + 0.28,5.15],[r - 0.36,5.74],[r - 1.17,6.02],
    [r - 1.83,5.72],[r - 2.08,5.13],[r - 2.18,3.4],[r - 3.25,2.85],
    [r - 3.25,-0.9],[r + 0.25,-0.9]], 96), m.graphiteTrim);
  ring(root, m.darkRecess, [0,0,4.03], 23.63, 22.38, 1.52, 0.28, 80);
  const face = disc(23.04);
  face.holes.push(rounded(34.88, 24.32, 1.9));
  const turn = side === 'left' ? 1 : -1;
  const holes = [[-11.3,16.15,1.28], [10.6,18.15,1.46], [20.02,-6.51,1.52], [-9.6,-16.74,1.32]];
  for (const [cx,cy,radius] of holes) {
    const px = cx * turn, py = cy * turn;
    face.holes.push(disc(radius + 0.15, px, py));
    cylinder(root, m.darkRecess, [px,py,3.85], radius + 0.45, 0.76, 24);
    cylinder(root, m.cncDarkMetal, [px,py,4.17], radius * 0.71, 0.39, 24);
    cylinder(root, m.darkRecess, [px,py,4.38], radius * 0.41, 0.11, 6);
  }
  plate(root, m.ag01Ring, face, [0,0,4.16], 1.36, 0.11, [46.3,46.3], 48);
  const well = rounded(35.43,24.94,1.97);
  well.holes.push(rounded(33.28,22.88,1.48));
  plate(root, m.darkRecess, well, [0,0,-1.64], 12.25, 0.13);
  cylinder(root, m.darkRecess, [0,0,-14.4], 22.7, 1.3);
  const outerCradle = group(root, 'Vertical shutter', 0, 0, PIVOT_Z);
  mesh(outerCradle, shutter(), m.gimbalPlate);
  const collar = rounded(23.8, 8.82, 0.9);
  collar.holes.push(rounded(20.54,7.44,0.55));
  plate(outerCradle, m.graphitePlastic, collar, [0,0,16.26], 0.72, 0.18);
  box(outerCradle, m.darkRecess, [0, 0, 16.12], [21.5,8.2,0.45], 0.2);
  for (const sign of sides) {
    box(outerCradle, m.cncDarkMetal, [sign * 10,0,16.53], [1.3,7.74,0.72], 0.31);
  }
  const innerHub = group(outerCradle, 'Horizontal bearing');
  const stick = buildStick(innerHub, m, res);
  // The opening and protruding stick have independent pick volumes. A tall,
  // fixed cylinder here would obscure the trim switches in an oblique view.
  const hitMesh = cylinder(root, m.hitCollider, [0,0,3.6], 23.1, 7, 32);
  hitMesh.name = 'hit-gimbal-' + side;
  return {
    side, root, outerCradle, innerHub, ...stick, hitMesh,
    localCenter: new THREE.Vector3(x, y, (TIP_Z - 3.4) * MM),
    planeNormal: new THREE.Vector3(0, 0, 1),
  };
}
