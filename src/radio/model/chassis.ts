import * as THREE from 'three';
import { BODY_DEPTH, GIMBAL_CENTER_X, GIMBAL_CENTER_Y, LCD_CENTER, MM, SPEAKER_POS } from '../constants.ts';
import type { RadioMaterialSet } from '../materials.ts';
import { disc, group, outline, planar, rounded, sides, tooling, type Resources, type XY } from './parts.ts';
import { buildRear, buildCarryHandle } from './rear.ts';

// Corresponding stations on the shell let the edge turn from the flat face
// to the sides and back without the swollen corners of a constant bevel.
function perimeter(inset: number) {
  const s = new THREE.Path();
  const x = 86.55 - inset;
  const top = 87.3 - inset * 0.49;
  const bottom = -84.7 + inset * 0.55;
  const d = inset * 0.57;
  s.moveTo(0, top);
  s.lineTo(30.9 - d, top);
  s.quadraticCurveTo(34 - d, top, 35 - d, 84.9 - d);
  s.lineTo(36 - d, 80.4 - d);
  s.bezierCurveTo(44, 79.9 - d, 56, 78.5 - d, 64 - d, 76.5 - d);
  s.bezierCurveTo(79 - inset, 73.9 - d, x, 65.8 - d, x, 49);
  s.bezierCurveTo(x + 0.6, 23, x - 0.2, -31, x - 0.85, -58);
  s.bezierCurveTo(x - 1, -76.2 + d, x - 8.2, bottom, x - 20, bottom);
  s.quadraticCurveTo(35, bottom - 0.7, 0, bottom - 0.7);
  const right = s.getPoints(12);
  const left = right.slice(1, -1).reverse().map(p => new THREE.Vector2(-p.x, p.y));
  return right.concat(left);
}

// Use exactly the same section samples for fitting the side inlays as for
// the outer shell. A planar inlay would float at the rounded bottom corners.
function widthSampler(stations: XY[]) {
  const sections = stations.map(([z, inset]) => {
    const ring = perimeter(inset);
    const half = ring.slice(0, 1 + ring.length / 2);
    return { z, half };
  });
  return (y: number, z: number) => {
    const match = sections.findIndex(s => z <= s.z);
    const j = match < 0 ? sections.length - 1 : Math.max(1, match);
    const front = sections[j], back = sections[j - 1];
    let i = 1;
    while (i < front.half.length - 1 && front.half[i].y > y) i++;
    const depth = THREE.MathUtils.clamp((z - back.z) / (front.z - back.z), 0, 1);
    const a = back.half[i - 1].clone().lerp(front.half[i - 1], depth);
    const b = back.half[i].clone().lerp(front.half[i], depth);
    return THREE.MathUtils.lerp(a.x, b.x, (y - a.y) / (b.y - a.y || 1));
  };
}

function shellBand(stations: XY[], carbon = false) {
  const vectors: number[] = [], uv: number[] = [], indices: number[] = [];
  stations.forEach(([z, inset], j) => {
    const ring = perimeter(inset);
    ring.forEach(({ x, y }, i) => {
      vectors.push(x, y, z);
      // Blend planar coordinates into the developed width over the rolled edge.
      const sx = x / 87, sy = y / 87;
      const step = carbon ? 9.4 : 152;
      uv.push((x - 0.6 * z * sx ** 5) / step, (y - 0.55 * z * sy ** 5) / step);
      if (j === 0) return;
      const b = j * ring.length + i;
      const c = j * ring.length + (i + 1) % ring.length;
      const a = b - ring.length, d = c - ring.length;
      indices.push(a, b, c, a, c, d);
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vectors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// The controls and display are pressed forward of the shoulder panel. At the
// bottom, angled returns follow the keys before sweeping around the screen.
function controlPanel() {
  const line = new THREE.Path();
  line.moveTo(0, 55.76);
  line.lineTo(27, 55.76);
  line.bezierCurveTo(34.7, 55.76, 39.2, 58.1, 49, 58.1);
  line.bezierCurveTo(65.5, 58.1, 77.64, 46.5, 77.64, 29.8);
  line.lineTo(77.64, -57.9);
  line.bezierCurveTo(77.64, -65.8, 74.8, -69.22, 67, -69.61);
  line.lineTo(63.1, -69.85);
  line.bezierCurveTo(57.9, -70.2, 55.4, -77.45, 50.16, -77.45);
  line.lineTo(0, -77.45);
  const points = line.getPoints(12);
  const shape = new THREE.Shape([...points, ...points.slice(1, -1).reverse().map(p => new THREE.Vector2(-p.x, p.y))]);
  for (const sign of sides) {
    const x = sign * GIMBAL_CENTER_X / MM;
    shape.holes.push(disc(22.32, x, GIMBAL_CENTER_Y / MM));
  }
  shape.holes.push(rounded(99.4, 58.15, 1.75, 0, LCD_CENTER.y / MM));
  shape.holes.push(rounded(11.8, 30.4, 1.1, 65, -43));
  return shape;
}

function dialPanel() {
  return outline([[-26.4,56.21],[-30.94,57.54],[-33.14,62.23],[-35.1,81.6],
    [-34.1,85.61],[34.1,85.61],[35.1,81.6],[33.14,62.23],[30.94,57.54],[26.4,56.21]], 1.06);
}

/** The screen glass sits under a splayed rectangular aperture. */
function buildDisplayFrame(parent: THREE.Group, mat: RadioMaterialSet, res: Resources) {
  const { mesh, plate, box } = tooling(res);
  const bezel = group(parent, 'LCD aperture', 0, LCD_CENTER.y / MM);
  const vertices: number[] = [], indices: number[] = [];
  const layers = [[99.62, 58.4, 1.78, 0.015], [98.85, 57.74, 1.56, -0.28],
    [96.99, 56.16, 1.17, -1.48], [96.79, 55.89, 0.77, -2.19]];
  layers.forEach(([w, h, r, z], j) => {
    const points = rounded(w, h, r).getPoints(6);
    const n = points.length;
    for (let i = 0; i < n; i++) {
      const p = points[i];
      vertices.push(p.x, p.y, z);
      if (j && i) {
        const a = j * n + i;
        indices.push(a - n - 1, a - n, a, a - n - 1, a, a - 1);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  mesh(bezel, planar(geo, 9.4), mat.carbonFaceplate, 0, 0, 0, false);
  const lip = rounded(97.08, 56.27, 0.84);
  lip.holes.push(rounded(94.52, 53.57, 0.24));
  plate(bezel, mat.darkRecess, lip, [0, 0, -3.75], 3.6, 0.11);
  box(bezel, mat.darkRecess, [0, 0, -6], [97, 56, 1]);
}

function buildCentre(parent: THREE.Group, mat: RadioMaterialSet, res: Resources) {
  const { box, plate, plane, cylinder } = tooling(res);
  const speaker = group(parent, 'Perforated speaker', 0, SPEAKER_POS[1] / MM, 0);
  plate(speaker, mat.darkRecess, rounded(29.2, 14.3, 2.2), [0, 0, 0.08], 0.27, 0.12);
  plate(speaker, mat.speakerGrille, rounded(28.75, 13.95, 2.1), [0, 0, 0.32], 0.32, 0.1, [28.9, 14.1]);
  plane(speaker, mat.speakerBadge, [0, 0, 0.53], 28.9, 14.1);

  // A single T-shaped power escutcheon carries the vertical two-hole strap lug.
  const bracket = group(parent, 'Power and strap mount');
  const profile: XY[] = [[-15.1, 24], [-15.1, 22.6], [-11.15, 19.6], [-11.15, -4.7],
    [11.15, -4.7], [11.15, 19.6], [15.1, 22.6], [15.1, 24]];
  plate(bracket, mat.darkRecess, outline(profile, 1.25), [0, 0, 0.31], 0.62, 0.3);
  plate(bracket, mat.redAnodized, outline(profile, 1.25), [0, 0, 1.08], 1.86, 0.28, [32, 30]);
  const powerHaloMat = new THREE.MeshStandardMaterial({ color: 0x6a6871, emissive: 0xecf9ff, roughness: 0.34 });
  res.push(powerHaloMat);
  box(bracket, mat.darkRecess, [0, 24.05, 1.96], [19.9, 2.16, 0.82], 0.38);
  box(bracket, powerHaloMat, [0, 24.11, 2.27], [19, 1.21, 0.45], 0.21);
  plane(bracket, mat.powerLabel, [0, 19.9, 2.08], 20.4, 4.3);
  const lug = group(bracket, 'Two-position lanyard lug', 0, 4.55, 1.96);
  box(lug, mat.redAnodized, [0, 0, 0.61], [7.3, 18.4, 1.7], 0.84);
  const fin = outline([[0, -8.8], [-9.06, -8.8], [-10.28, -7.6],
    [-10.28, 7.6], [-9.06, 8.8], [0, 8.8]], 0.83);
  for (const sign of sides) fin.holes.push(disc(2.91, -5.85, sign * 4.15));
  const tab = plate(lug, mat.redAnodized, fin, [0, 0, 0.65], 5.25, 0.31, [12, 18], 20);
  tab.rotation.y = Math.PI / 2;
  box(lug, mat.silverEdge, [0, 0, 11.03], [5.17, 16.28, 0.66], 0.23);
  box(lug, mat.keyRed, [0, 0, 11.36], [3.76, 15.31, 0.28], 0.13);
  for (const sign of sides) cylinder(lug, mat.redAnodized, [0, sign * 8.14, 10.66], 0.36, 0.34);
  return powerHaloMat;
}

function buildAntenna(parent: THREE.Group, mat: RadioMaterialSet, res: Resources) {
  const { box, cylinder, ring, screw, mesh } = tooling(res);
  const turret = group(parent, 'RF antenna pedestal', 0, 0, -22.5);
  box(turret, mat.graphiteTrim, [0, 86.45, 0], [61, 5.5, 31], 2.7);
  box(turret, mat.graphitePlastic, [0, 89.1, 0], [53, 3.15, 24], 1.55);
  const pivot = group(turret, 'Antenna hinge', 0, 90.45, 0);
  pivot.rotation.x = -Math.PI / 2;
  cylinder(pivot, mat.graphiteTrim, [0, 0, 1.5], 5.35, 3.3, 48, 6.3);
  cylinder(pivot, mat.darkRecess, [0, 0, 4], 4.35, 2.28);
  ring(pivot, mat.graphitePlastic, [0, 0, 5.46], 4.66, 3.2, 1.2, 0.19);
  cylinder(pivot, mat.graphitePlastic, [0, 0, 14], 4.46, 16, 48);
  box(pivot, mat.darkRecess, [0, 4.14, 10.47], [5, 0.9, 8.3], 0.4);
  box(pivot, mat.graphiteTrim, [0, 4.55, 9.2], [3.22, 0.62, 5.63], 0.24);
  for (const sign of sides) {
    const pin = group(pivot, 'Hinge pin', sign * 4.4, 0, 10.8);
    pin.rotation.y = sign * Math.PI / 2;
    screw(pin, mat.cncDarkMetal, mat.darkRecess, [0, 0, 0], 0.87);
  }
  cylinder(pivot, mat.graphiteTrim, [0, 0, 25.2], 4.35, 6.4, 48, 4.6);
  cylinder(pivot, mat.darkRecess, [0, 0, 28.45], 4.34, 0.28, 48);
  cylinder(pivot, mat.graphitePlastic, [0, 0, 57.95], 3.56, 58.9, 48, 4.36);
  const cap = new THREE.SphereGeometry(3.56, 36, 14, 0, Math.PI * 2, 0, Math.PI / 2);
  mesh(pivot, cap.rotateX(Math.PI / 2), mat.graphitePlastic, 0, 0, 87.4);
  // Recessed trainer jack and data connector on the upper deck.
  for (const sign of sides) {
    const socket = group(turret, 'Top connectors', sign * 15.9, 90.62, 0);
    socket.rotation.x = -Math.PI / 2;
    if (sign < 0) {
      ring(socket, mat.cncDarkMetal, [0, 0, 0.23], 3.72, 2.18, 0.63);
      cylinder(socket, mat.darkRecess, [0, 0, 0.08], 2.4, 0.29);
    } else {
      box(socket, mat.cncDarkMetal, [0, 0, 0.09], [10.6, 4.15, 0.51], 0.26);
      box(socket, mat.darkRecess, [0, 0, 0.37], [9.2, 3.25, 0.4], 0.19);
      box(socket, mat.graphiteTrim, [0, 0, 0.59], [6.8, 0.86, 0.12]);
    }
  }
}

export function buildChassis(materials: RadioMaterialSet) {
  const disposables: Resources = [];
  const { mesh, plate, box } = tooling(disposables);
  const body = new THREE.Group();
  body.name = 'TX16S carbon shell';
  const back = -BODY_DEPTH / MM;
  const stations: XY[] = [[back, 10], [back + 0.5, 7.2], [back + 1.65, 4.6],
    [-44.2, 2.15], [-41.3, 0.76], [-37.6, 0.15], [-30, 0], [-16, 0], [-11.8, 0.1], [-11.4, 0.64]];
  const sideWall = mesh(body, shellBand(stations), materials.graphitePlastic);
  const rear = new THREE.Shape(perimeter(10));
  const rearCover = mesh(body, planar(new THREE.ShapeGeometry(rear), 170), materials.graphitePlastic, 0, 0, back);
  rearCover.rotation.y = Math.PI;
  mesh(body, shellBand([[-11.45, 0.48], [-11.17, 0.41], [-10.52, 0.45], [-10.12, 0.79]]), materials.darkRecess);
  const rolledEdgeGeo = shellBand([[-10.25, 1], [-10, 0.48], [-9.54, 0.32], [-8.6, 0.42], [-7.34, 0.68],
    [-5.57, 1.24], [-4.13, 2.32], [-3.14, 3.83], [-2.72, 5.55], [-2.6, 7.35]], true);
  const rollInk = planar(rolledEdgeGeo.clone(), 174, 181);
  mesh(body, rollInk, materials.frontSilkscreen, 0, 0, 0.046, false);
  const rolledEdge = mesh(body, rolledEdgeGeo, materials.carbonFaceplate);
  const backer = new THREE.Shape(perimeter(7.35));
  backer.holes.push(rounded(101, 59, 1.7, 0, LCD_CENTER.y / MM));
  backer.holes.push(rounded(12.6, 31.25, 1.14, 65, -43));
  for (const sign of sides) backer.holes.push(disc(22.45, 49 * sign, 30));
  const shoulder = mesh(body, planar(new THREE.ShapeGeometry(backer, 32), 9.4), materials.carbonFaceplate, 0, 0, -2.6);
  const deck = controlPanel(), top = dialPanel();
  const frontBodyMesh = plate(body, materials.carbonFaceplate, deck, [0, 0, -1.3], 2.6, 0.74, [9.4, 9.4], 20);
  const controlCap = plate(body, materials.carbonFaceplate, top, [0, 0, -1.34], 2.68, 0.43, [9.4, 9.4]);
  for (const [surface, z] of [[backer, -2.544], [top, 0.052], [deck, 0.05]] as const) {
    const ink = planar(new THREE.ShapeGeometry(surface, 32), 174, 181);
    mesh(body, ink, materials.frontSilkscreen, 0, 0, z, false);
  }
  // A light-tight internal bulkhead also prevents picking controls through the rear.
  const bulkhead = plate(body, materials.darkRecess, new THREE.Shape(perimeter(4)), [0, 0, -28.5], 0.9, 0);
  sideWall.name = 'Wraparound shell';
  frontBodyMesh.name = 'Front panel with routed openings';
  buildDisplayFrame(body, materials, disposables);
  const powerHaloMat = buildCentre(body, materials, disposables);
  buildAntenna(body, materials, disposables);
  buildRear(body, materials, disposables, widthSampler(stations));
  buildCarryHandle(body, materials, disposables);
  const stand = group(body, 'Desk stand');
  box(stand, materials.graphiteTrim, [0, -85.6, -15.5], [137.3, 9.1, 26.6], 2.3);
  box(stand, materials.rubberGrip, [0, -90.28, -15.8], [134, 1.4, 22], 0.62);
  box(stand, materials.darkRecess, [0, -90.75, -15], [10.6, 0.6, 4.35], 0.25);
  box(stand, materials.cncDarkMetal, [0, -91.1, -15], [6.5, 0.2, 0.67]);
  const occlusionObjects = [frontBodyMesh, shoulder, controlCap, rolledEdge, sideWall, rearCover, bulkhead];
  return { group: body, occlusionObjects, powerHaloMat, disposables };
}
