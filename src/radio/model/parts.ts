import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MM } from '../constants.ts';

export type Resources = Array<{ dispose(): void }>;
export type XY = readonly [number, number];
export type XYZ = readonly [number, number, number];
export const tau = Math.PI * 2;
export const sides = [-1, 1] as const;

// All profiles and offsets here are in millimetres. Each part is scaled once at construction.
export function group(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(x * MM, y * MM, z * MM);
  parent.add(g);
  return g;
}

export function rounded(w: number, h: number, radius: number, x = 0, y = 0) {
  const r = Math.min(radius, w / 2, h / 2);
  const s = new THREE.Shape();
  const l = x - w / 2, b = y - h / 2, t = b + h, a = l + w;
  s.moveTo(l + r, b);
  s.lineTo(a - r, b);
  s.quadraticCurveTo(a, b, a, b + r);
  s.lineTo(a, t - r);
  s.quadraticCurveTo(a, t, a - r, t);
  s.lineTo(l + r, t);
  s.quadraticCurveTo(l, t, l, t - r);
  s.lineTo(l, b + r);
  s.quadraticCurveTo(l, b, l + r, b);
  return s;
}

export function disc(r: number, x = 0, y = 0) {
  const s = new THREE.Shape();
  s.absarc(x, y, r, 0, tau, false);
  return s;
}

/** Fillet the corners of a closed profile. */
export function outline(pts: readonly XY[], fillet = 0) {
  const s = new THREE.Shape();
  const toward = ([x, y]: XY, [u, v]: XY): XY => {
    const f = Math.min(0.48, fillet / (Math.hypot(u - x, v - y) || 1));
    return [x + f * (u - x), y + f * (v - y)];
  };
  pts.forEach((p, i) => {
    const start = toward(p, pts[(i + pts.length - 1) % pts.length]);
    const end = toward(p, pts[(i + 1) % pts.length]);
    if (i === 0) s.moveTo(...start);
    else s.lineTo(...start);
    if (fillet > 0) s.quadraticCurveTo(...p, ...end);
  });
  s.closePath();
  return s;
}

/** XY projection for maps registered to a surface instead of each triangle. */
export function planar(geo: THREE.BufferGeometry, width: number, height = width, x = 0, y = 0) {
  const pos = geo.getAttribute('position');
  const uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) - x) / width + 0.5, (pos.getY(i) - y) / height + 0.5);
  }
  geo.setAttribute('uv', uv);
  return geo;
}

/** Revolve a turned part around Z. Profile pairs are radius and axial offset. */
export function turned(profile: readonly XY[], segments = 48) {
  const path = profile.map(([r, z]) => new THREE.Vector2(r, z));
  const geo = new THREE.LatheGeometry(path, segments);
  return geo.rotateX(Math.PI / 2);
}

/** A curved skin with continuous UVs; the first two axes define the outside normal. */
export function skin(columns: number, rows: number, point: (u: number, v: number) => XYZ,
                     reverse = false, occlusion?: (u: number, v: number) => number) {
  const pos: number[] = [], uv: number[] = [], faces: number[] = [], shade: number[] = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      const u = i / columns, v = j / rows;
      pos.push(...point(u, v));
      uv.push(u, v);
      if (occlusion) {
        const a = occlusion(u, v);
        shade.push(a, a, a);
      }
      if (i && j) {
        const k = i + j * (columns + 1);
        const a = k - columns - 2, b = a + 1, c = k - 1;
        if (reverse) faces.push(a,k,b,a,c,k);
        else faces.push(a,b,k,a,k,c);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (occlusion) geo.setAttribute('color', new THREE.Float32BufferAttribute(shade, 3));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  return geo;
}

export function tooling(dispose: Resources) {
  function mesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material,
                x = 0, y = 0, z = 0, casts = true) {
    dispose.push(geo);
    const m = new THREE.Mesh(geo.scale(MM, MM, MM), mat);
    m.position.set(x * MM, y * MM, z * MM);
    m.castShadow = casts && mat.colorWrite && !mat.transparent;
    m.receiveShadow = mat.colorWrite && !mat.transparent;
    if (!mat.colorWrite) m.visible = false; // raycast only
    parent.add(m);
    return m;
  }
  function box(parent: THREE.Object3D, mat: THREE.Material, [x, y, z]: XYZ, [w, h, d]: XYZ, r = 0) {
    return mesh(parent, r > 0 ? new RoundedBoxGeometry(w, h, d, r > 1.5 ? 4 : 2, r)
      : new THREE.BoxGeometry(w, h, d), mat, x, y, z);
  }
  function cylinder(parent: THREE.Object3D, mat: THREE.Material, center: XYZ, r: number,
                    height: number, segments = 32, baseR = r) {
    const geo = new THREE.CylinderGeometry(r, baseR, height, segments).rotateX(Math.PI * 0.5);
    return mesh(parent, geo, mat, ...center);
  }
  function ring(parent: THREE.Object3D, mat: THREE.Material, center: XYZ,
                outer: number, inner: number, height: number, bevel = 0.1, segments = 48) {
    const d = height / 2, r = Math.min(bevel, d * 0.9, (outer - inner) * 0.46);
    const geo = turned([[outer - r, -d], [outer, -d + r], [outer, d - r],
      [outer - r, d], [inner + r, d], [inner, d - r], [inner, -d], [outer - r, -d]], segments);
    return mesh(parent, geo, mat, ...center);
  }
  function plate(parent: THREE.Object3D, mat: THREE.Material, shape: THREE.Shape, xyz: XYZ,
                 depth: number, bevel = 0.12, uv?: XY, segments = 8) {
    const b = Math.min(depth * 0.48, bevel);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: depth - 2 * b, curveSegments: segments,
      bevelEnabled: b > 0, bevelThickness: b, bevelSize: b, bevelSegments: b > 0.55 ? 4 : 2,
    }).translate(0, 0, b - depth / 2);
    if (uv) planar(g, ...uv);
    return mesh(parent, g, mat, ...xyz);
  }
  function plane(parent: THREE.Object3D, mat: THREE.Material, center: XYZ, w: number, h: number) {
    return mesh(parent, new THREE.PlaneGeometry(w, h), mat, ...center, false);
  }
  function screw(parent: THREE.Object3D, mat: THREE.Material, socket: THREE.Material,
                 [x, y, z]: XYZ, r: number) {
    cylinder(parent, socket, [x, y, z], r * 1.09, 0.23, 24);
    cylinder(parent, mat, [x, y, z + 0.13], r * 0.79, 0.25, 24, r * 0.96);
    cylinder(parent, socket, [x, y, z + 0.265], r * 0.47, 0.04, 6).rotation.z = 0.37;
  }
  return { mesh, box, cylinder, ring, plate, plane, screw };
}

/** Batch the fixed details on each rigid part, keeping all moving pivots and hit targets separate. */
export function batchDetails(parent: THREE.Group, resources: Resources, skip: Set<THREE.Object3D>) {
  const sets = new Map<THREE.Material, THREE.Mesh[]>();
  const retired = new Set<THREE.BufferGeometry>();
  const walk = (obj: THREE.Object3D) => {
    if (skip.has(obj) || !obj.visible) return;
    if (obj instanceof THREE.Mesh && !Array.isArray(obj.material) && !obj.material.transparent) {
      if (!sets.has(obj.material)) sets.set(obj.material, []);
      sets.get(obj.material)!.push(obj);
    }
    for (const child of obj.children) walk(child);
  };
  parent.updateWorldMatrix(true, true);
  const origin = parent.matrixWorld.clone().invert();
  for (const child of parent.children) walk(child);
  for (const [mat, parts] of sets) {
    if (parts.length < 2) continue;
    const geometries = parts.map(part => {
      const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
      return g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(origin, part.matrixWorld));
    });
    const geometry = mergeGeometries(geometries, false);
    for (const g of geometries) g.dispose();
    if (!geometry) continue;
    const combined = new THREE.Mesh(geometry, mat);
    combined.name = parent.name + ' / ' + (mat.name || 'detail');
    combined.castShadow = parts.some(part => part.castShadow);
    combined.receiveShadow = parts.some(part => part.receiveShadow);
    resources.push(geometry);
    for (const item of parts) {
      item.removeFromParent();
      retired.add(item.geometry);
    }
    parent.add(combined);
  }
  // Each part owns its source geometry. Drop those references immediately
  // after merging instead of keeping a second copy until the app closes.
  if (!retired.size) return;
  let keep = 0;
  for (const resource of resources) {
    if (resource instanceof THREE.BufferGeometry && retired.has(resource)) resource.dispose();
    else resources[keep++] = resource;
  }
  resources.length = keep;
}
