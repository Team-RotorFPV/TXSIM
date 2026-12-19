import * as THREE from 'three';
import { BODY_DEPTH, MM } from '../constants.ts';
import type { RadioMaterialSet } from '../materials.ts';
import { group, outline, rounded, sides, skin, tooling, type Resources, type XY } from './parts.ts';

export function buildCarryHandle(parent: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { plate, cylinder, screw, box, ring } = tooling(res);
  const pivot = group(parent, 'Carry handle', 0, 66.65, -54.68);
  const bridge = group(pivot, 'Raked aluminium bail');
  bridge.rotation.x = -1.08;
  const s = new THREE.Shape();
  s.moveTo(-50.6, 0);
  s.lineTo(-50.6, 45.4);
  s.bezierCurveTo(-50.6, 53.2, -46.9, 58.56, -38.82, 58.56);
  s.lineTo(38.82, 58.56);
  s.bezierCurveTo(46.9, 58.56, 50.6, 53.2, 50.6, 45.4);
  s.lineTo(50.6, 0);
  s.quadraticCurveTo(46, -6.3, 41.8, 0);
  s.lineTo(41.8, 43.9);
  s.quadraticCurveTo(41.8, 49.05, 36.4, 49.05);
  for (let i = 0; i < 4; i++) {
    const x = 36.4 - i * 18.2;
    s.bezierCurveTo(x - 4.5, 51.62, x - 13.7, 51.62, x - 18.2, 49.05);
  }
  s.quadraticCurveTo(-41.8, 49.05, -41.8, 43.9);
  s.lineTo(-41.8, 0);
  s.quadraticCurveTo(-46, -6.3, -50.6, 0);
  for (const sign of sides) {
    for (const px of [12.9, 29.2]) {
      const hole = new THREE.Path();
      hole.absarc(sign * px, 54.33, 1.1, 0, Math.PI * 2);
      s.holes.push(hole);
    }
    // Cast saddle enters the shell. The pin, washer and screw sit outside
    // the bail so that both hinge ends are visible from a rear quarter view.
    const saddle = group(pivot, 'Handle saddle', sign * 46.2, -4.9, 5.34);
    saddle.rotation.x = -0.48;
    box(saddle, m.graphiteTrim, [0,0,0], [11.8, 22.3, 8.95], 4.07);
    box(saddle, m.graphitePlastic, [0,-2.28,3.43], [16.7, 27.5, 9.2], 4.56);
    const arm = group(pivot, 'Handle pivot', sign * 46.2, 0, 0);
    arm.rotation.y = Math.PI * sign * 0.5;
    cylinder(arm, m.redAnodized, [0,0,0], 4.29, 10.9);
    ring(arm, m.deepRed, [0,0,5.48], 3.7, 2.45, 0.82, 0.2);
    ring(arm, m.silverEdge, [0,0,5.92], 2.76, 1.6, 0.53);
    screw(arm, m.cncTitanium, m.darkRecess, [0,0,6.13], 2.1);
  }
  plate(bridge, m.redAnodized, s, [0, 0, 0], 5.08, 0.72, [100, 59]);
}

// The raised finger rest and palm each form one moulded rubber insert.
// The steep inside flank, flat lateral ridge and overhanging ledge are
// deliberately asymmetric, with a taper at both ends.
function palm(side: number, backing: boolean) {
  const e = backing ? 0.63 : 0;
  const surface = skin(backing ? 24 : 38, backing ? 25 : 62, (u, v) => {
    const x = 39.22 - e + (32.72 + 2 * e) * u;
    const round = Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 12));
    const top = 41.55 + 15.3 * Math.min(u / 0.65, 1) - 7.8 * Math.max(0, (u - 0.72) / 0.28)
      - 6.3 * (1 - round) + e;
    const bottom = -42.65 - 15.2 * Math.min(1, 1.36 * u) + 8.5 * (1 - round) - e;
    const y = bottom + (top - bottom) * v;
    const edge = Math.sin(Math.min(1, u * 13, (1 - u) * 8.5, v * 14, (1 - v) * 15) * Math.PI / 2);
    const flank = THREE.MathUtils.smoothstep(u, 0.27, 0.49);
    const shoulder = Math.exp(-(((y - 37.8 - 7 * (u - 0.6)) / 5.65) ** 2));
    const rise = 1.3 + 2.4 * u + flank * (9.05 + v * 2.1 - 4.6 * u ** 8);
    const shelf = Math.min(1, Math.max(0, 1 - Math.abs(y - 38.9 - 6 * (u - 0.5)) / 7.6));
    const channels = 1.43 * Math.exp(-(((u - 0.317) / 0.028) ** 2))
      + 0.72 * Math.exp(-(((u - 0.841) / 0.021) ** 2));
    const depth = (rise - channels + (2.5 + 5.9 * flank) * (0.4 * shoulder + 0.74 * shelf ** 0.41)) * edge;
    return [side * (x - 0.65 * Math.sin(v * Math.PI)), y, backing ? 1.02 : 1.06 + depth];
  }, side < 0, backing ? undefined : (u, v) => {
    const groove = Math.exp(-(((u - 0.32) / 0.04) ** 2));
    const underside = Math.exp(-(((v - 0.78) / 0.045) ** 2));
    const seam = Math.exp(-(((u - 0.85) / 0.026) ** 2));
    return 0.9 - 0.51 * groove - 0.45 * underside - 0.38 * seam - 0.14 * Math.cos(2 * Math.PI * u);
  });
  if (!backing) {
    const uv = surface.getAttribute('uv');
    const p = surface.getAttribute('position');
    for (let i = 0; i < uv.count; ++i) {
      // Unroll the flank before laying out the diagonal ribs. Keeping them
      // parallel makes the thumb shelf read separately from the palm below.
      uv.setXY(i, (side * p.getX(i) + 0.14 * p.getZ(i)) / 34, p.getY(i) / 34);
    }
  }
  return surface;
}

type WidthAt = (y: number, z: number) => number;
function sidePanel(parent: THREE.Group, sign: number, m: RadioMaterialSet, res: Resources, width: WidthAt) {
  const { mesh } = tooling(res);
  const grip = group(parent, 'Stitched side panel');
  // Map every layer, including the stitching and embossed mark, to the body.
  const patch = (w: number, h: number, bias: number, padded = false) => skin(28, 54, (u, v) => {
    const z = -26.7 - sign * w * (u - 0.5);
    const round = Math.sqrt(Math.max(0, 1 - (u * 2 - 1) ** 16));
    const y = -12.16 + (v - 0.5) * (h - 6.24 * (1 - round));
    const edge = Math.min(1, 8 * u, 8 * (1 - u), 24 * v, 24 * (1 - v));
    const rise = padded ? 0.89 * Math.sin(edge * Math.PI / 2) : 0;
    // Return each edge into the case to close the silhouette at grazing angles.
    return [sign * (width(y, z) + bias + rise - 0.54 * (1 - edge) ** 4), y, z];
  });
  mesh(grip, patch(29.98, 117.4, 0.21), m.darkRecess);
  mesh(grip, patch(29.25, 116.1, 0.32), m.graphiteTrim);
  mesh(grip, patch(27.9, 114.65, 0.38, true), m.leather);
  mesh(grip, patch(27.9, 114.65, 0.437, true), m.sideStamp, 0, 0, 0, false);
  for (const top of [1, -1]) {
    const line = skin(22, 1, (u, v) => {
      const y = -12.16 + top * 59.8 + v * 0.45;
      const z = -26.87 - sign * 30 * (u - 0.5);
      return [sign * (width(y, z) + 0.13), y, z];
    });
    mesh(grip, line, m.darkRecess, 0, 0, 0, false);
  }
}

function moduleBay(back: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { plate, plane, box } = tooling(res);
  const bay = group(back, 'Recessed JR module cover', 0, 44.7, 5.75);
  const wings: XY[] = [[-31,-34],[-31,23],[-26,31],[-26,36],[26,36],[26,31],[31,23],
    [31,-34],[24,-36],[-24,-36]];
  plate(bay, m.graphitePlastic, outline(wings, 3.1), [0,0,1.24], 5.31, 0.97, [61,73]);
  const frame = rounded(47.3, 70.4, 2.05);
  frame.holes.push(rounded(42.4, 63.9, 1.3));
  plate(bay, m.darkRecess, frame, [0, 0, 5.6], 4.4, 0.22, [49,72]);
  const upper = rounded(45.68, 68.9, 1.8);
  upper.holes.push(rounded(40.5, 62.7, 1.35));
  plate(bay, m.graphiteTrim, upper, [0, 0, 8.25], 6.72, 0.53, [48,70]);
  plate(bay, m.bayInset, rounded(41.1, 64.3, 1.8), [0,0,4.34], 1.61, 0.36, [41.6,65]);
  plane(bay, m.backPlate, [0, 0, 5.23], 38.9, 24.18);
  for (const d of sides) {
    // Top and bottom slopes down into the rectangular module pocket.
    const lip = box(bay, m.graphiteTrim, [0, d * 28.11, 7.95], [40.7, 9.06, 1.4], 0.6);
    lip.rotation.x = d * 0.86;
    const flank = box(bay, m.graphiteTrim, [d * 19.08, 0, 7.96], [7.16, 56, 0.94], 0.43);
    flank.rotation.y = -d * 1.22;
    box(bay, m.darkRecess, [d * 22.4, 1.21, 10.03], [6.22, 21.4, 4.4], 1.65);
    box(bay, m.graphitePlastic, [d * 23.0, 1.21, 11.27], [5.7, 15.8, 4.53], 1.7);
    box(bay, m.graphiteTrim, [d * 24.35, 1.21, 12.17], [2.66, 11.52, 3.5], 0.83);
    box(bay, m.graphiteTrim, [d * 24.85, 25.3, 4.8], [4.4, 25, 6.55], 1.54);
  }
}

function batteryDoor(back: THREE.Group, m: RadioMaterialSet, res: Resources) {
  const { box, plate, ring, cylinder } = tooling(res);
  const hatch = group(back, 'Battery compartment', 0, -39.75, 4.5);
  plate(hatch, m.darkRecess, rounded(48.9, 96, 2.67), [0, 0, 1.94], 5.52, 0.56);
  plate(hatch, m.graphitePlastic, rounded(47.35, 95.1, 2.27), [0, 0, 3.21], 6.95, 0.55, [48,96]);
  box(hatch, m.darkRecess, [0, 42.87, 6.7], [19.1, 10.08, 0.75], 0.35);
  box(hatch, m.graphiteTrim, [0, 42.82, 7.01], [18.1, 9.76, 1.5], 0.56);
  for (let i = 0; i < 5; i++) {
    box(hatch, m.graphiteTrim, [0, 44.38 - i * 4.04, i < 2 ? 7.91 : 6.87], [14.2, 1.2, 1.13], 0.47);
  }
  box(hatch, m.darkRecess, [-13.8, -2.75, 6.7], [10.65, 6.85, 0.65], 0.25);
  box(hatch, m.graphiteTrim, [-13.8, -2.75, 7.1], [9.35, 5.63, 0.67], 0.33);
  const kick = outline([[-14,-46.9],[-14,-20],[-9,-6.7],[9,-6.7],[14,-20],[14,-46.9]], 1.85);
  plate(hatch, m.graphiteTrim, kick, [0, 0, 7.61], 3.1, 0.44, [29,48]);
  plate(hatch, m.graphitePlastic, outline([[-12.8,-46.7],[-12.8,-25],[-6.3,-10.85],[6.3,-10.85],[12.8,-25],[12.8,-46.7]], 1.42),
    [0,0,9.29], 1.2, 0.4, [26,44]);
  const lower = group(back, 'Jack and feet', 0, -39.75, 0);
  cylinder(lower, m.darkRecess, [31.67, -5.93, 1.17], 6.71, 2.81);
  cylinder(lower, m.rubberGrip, [31.67, -5.93, 2.94], 6.14, 2.17);
  cylinder(lower, m.darkRecess, [-34.29, 4.12, 0.82], 3.21, 1.02);
  ring(lower, m.cncTitanium, [-34.29, 4.12, 1.22], 2.74, 1.93, 0.6);
  cylinder(lower, m.darkRecess, [-34.29, 4.12, 1.21], 1.98, 0.46);
  for (const d of sides) {
    const wedge = group(lower, 'Rear support', 46.6 * d, -42.2, 0);
    const foot = outline([[-15.3,-8.8],[4.5,-8.8],[4.5,10.65],[-4.3,10.65]], 0.76);
    plate(wedge, m.graphiteTrim, foot, [0,0,0], 26.8, 0.64, [24,26]).rotation.y = Math.PI / 2;
    box(wedge, m.rubberGrip, [0,-8.52,5.8], [27.1,1.18,20.4], 0.48);
  }
}

export function buildRear(parent: THREE.Group, m: RadioMaterialSet, res: Resources, width: WidthAt) {
  const { mesh, plane, plate, screw, box } = tooling(res);
  for (const sign of sides) sidePanel(parent, sign, m, res, width);
  const back = group(parent, 'Rear housing', 0, 0, -BODY_DEPTH / MM);
  back.rotation.y = Math.PI;
  // Raised, radiused back insert under the palm pads, leaving a moulded reveal around the sides.
  plate(back, m.graphitePlastic, rounded(143, 132.6, 18), [0, 1, -2.47], 6.3, 1.59, [148,133]);
  plane(back, m.backShadows, [0, 1, 0.737], 149, 139);
  // Structural spine under both removable covers, flaring at the latch shoulders.
  const spine = outline([[-24.8,-86.1],[-24.8,29],[-32.3,48.5],[-32.3,68.8],
    [-27,82.2],[27,82.2],[32.3,68.8],[32.3,48.5],[24.8,29],[24.8,-86.1]], 3.13);
  plate(back, m.graphiteTrim, spine, [0,0,2.54], 9.15, 1.16, [72,169]);
  box(back, m.graphitePlastic, [0,81.3,2.73], [54.61, 8.1, 10.78], 3.67);
  for (const sign of sides) {
    const web = group(back, 'Module latch rib', sign * 30.35, 58.3, 6.13);
    web.rotation.z = sign * 0.24;
    box(web, m.graphitePlastic, [0,0,0], [3.52, 26, 9.6], 1.51);
  }
  moduleBay(back, m, res);
  batteryDoor(back, m, res);
  for (const sign of sides) {
    mesh(back, palm(sign, true), m.darkRecess);
    mesh(back, palm(sign, false), m.palmRubber);
    for (const y of [64.2, -68.9]) {
      screw(back, m.cncDarkMetal, m.darkRecess, [sign * (y > 0 ? 59.6 : 66.3), y, 0.47], 2.29);
    }
  }
}
