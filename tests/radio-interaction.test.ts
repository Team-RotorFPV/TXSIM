import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  HERO_TILT_X,
  MM,
  NAV_KEY_SPECS,
  SLIDER_SPECS,
  SWITCH_SPECS,
} from '../src/radio/constants.ts';
import { attachInteraction, createOrbitController } from '../src/radio/interaction.ts';
import { createRadioMaterials } from '../src/radio/materials.ts';
import { buildChassis } from '../src/radio/model/chassis.ts';
import { createBootRadioState } from '../src/radio/state.ts';
import type { ControlDescriptor, RadioAssembly, RadioEvent } from '../src/radio/types.ts';

function createMockDomElement(width = 800, height = 600) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const capturedPointers = new Set<number>();

  const domElement = {
    style: { cursor: 'grab' },
    ownerDocument: null,
    getBoundingClientRect() {
      return { left: 0, top: 0, width, height, right: width, bottom: height };
    },
    setPointerCapture(pointerId: number) {
      capturedPointers.add(pointerId);
    },
    hasPointerCapture(pointerId: number) {
      return capturedPointers.has(pointerId);
    },
    releasePointerCapture(pointerId: number) {
      capturedPointers.delete(pointerId);
    },
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      const ev = {
        preventDefault() {},
        ...event,
      };
      for (const cb of [...(listeners.get(type) ?? [])]) {
        cb(ev);
      }
    },
  };

  return domElement;
}

function createMockWindow() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    },
    dispatch(type: string, event: Record<string, unknown> = {}) {
      for (const cb of [...(listeners.get(type) ?? [])]) {
        cb(event);
      }
    },
  };
}

function installCanvasStub() {
  const prev = (globalThis as { document?: unknown }).document;
  const ctxStub = {
    clearRect() {},
    fillRect() {},
    beginPath() {},
    roundRect() {},
    fill() {},
    stroke() {},
    fillText() {},
    set fillStyle(_v: unknown) {},
    set strokeStyle(_v: unknown) {},
    set lineWidth(_v: unknown) {},
    set font(_v: unknown) {},
    set textAlign(_v: unknown) {},
    set textBaseline(_v: unknown) {},
  };
  (globalThis as { document?: unknown }).document = {
    createElement() {
      return {
        width: 64,
        height: 32,
        getContext() {
          return ctxStub;
        },
      };
    },
  };
  return () => {
    if (prev === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prev;
    }
  };
}

function createTestAssembly(): {
  assembly: RadioAssembly;
  wheelMesh: THREE.Mesh;
  sysMesh: THREE.Mesh;
  six1Mesh: THREE.Mesh;
  rsMesh: THREE.Mesh;
  shMesh: THREE.Mesh;
} {
  const dummyTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  dummyTex.needsUpdate = true;
  const texProxy = new Proxy(
    { all: [dummyTex] },
    {
      get(target, prop) {
        if (prop === 'all') return target.all;
        return dummyTex;
      },
    },
  );
  const materials = createRadioMaterials(texProxy as unknown as Parameters<typeof createRadioMaterials>[0]);
  const restoreDoc = installCanvasStub();
  let chassis: ReturnType<typeof buildChassis>;
  try {
    chassis = buildChassis(materials);
  } finally {
    restoreDoc();
  }
  const root = new THREE.Group();
  root.rotation.x = HERO_TILT_X;
  root.add(chassis.group);

  const hitObjects: THREE.Object3D[] = [];
  const hitMeta = new WeakMap<THREE.Object3D, ControlDescriptor>();

  const addHit = (mesh: THREE.Mesh, desc: ControlDescriptor, pos: readonly [number, number, number]) => {
    mesh.position.set(pos[0], pos[1], pos[2]);
    root.add(mesh);
    hitObjects.push(mesh);
    hitMeta.set(mesh, desc);
    return mesh;
  };

  const wheelMesh = addHit(
    new THREE.Mesh(new THREE.BoxGeometry(14 * MM, 22 * MM, 6 * MM), materials.hitCollider),
    { kind: 'wheel', label: 'Rotary Scroll Wheel / ENTER' },
    [65 * MM, -32 * MM, 4 * MM],
  );

  const sysSpec = NAV_KEY_SPECS.find((s) => s.id === 'SYS')!;
  const sysMesh = addHit(
    new THREE.Mesh(new THREE.BoxGeometry(18.5 * MM, 6.2 * MM, 4 * MM), materials.hitCollider),
    { kind: 'key', id: 'SYS', label: sysSpec.label },
    [sysSpec.pos[0], sysSpec.pos[1], sysSpec.pos[2] + 1.6 * MM],
  );

  const six1Mesh = addHit(
    new THREE.Mesh(new THREE.BoxGeometry(8 * MM, 8 * MM, 4 * MM), materials.hitCollider),
    { kind: 'six', value: 1, label: '6-Pos Mode 1' },
    [-25 * MM, 67 * MM, 2.5 * MM],
  );

  const rsSpec = SLIDER_SPECS.find((s) => s.id === 'RS')!;
  const rsRoot = new THREE.Group();
  rsRoot.position.set(rsSpec.pos[0], rsSpec.pos[1], rsSpec.pos[2]);
  rsRoot.rotation.y = rsSpec.rotY;
  root.add(rsRoot);
  const rsMesh = new THREE.Mesh(new THREE.BoxGeometry(11 * MM, 30 * MM, 15 * MM), materials.hitCollider);
  rsMesh.position.set(3 * MM, 0, 3 * MM);
  rsRoot.add(rsMesh);
  hitObjects.push(rsMesh);
  hitMeta.set(rsMesh, { kind: 'slider', id: 'RS', label: rsSpec.label });

  const shSpec = SWITCH_SPECS.find((s) => s.id === 'SH')!;
  const shRoot = new THREE.Group();
  shRoot.position.set(shSpec.pos[0], shSpec.pos[1], shSpec.pos[2]);
  shRoot.rotation.set(shSpec.rotX, shSpec.rotY, shSpec.rotZ);
  root.add(shRoot);
  const shMesh = new THREE.Mesh(new THREE.BoxGeometry(14 * MM, 14 * MM, 18 * MM), materials.hitCollider);
  shMesh.position.set(0, 0, 9.6 * MM);
  shRoot.add(shMesh);
  hitObjects.push(shMesh);
  hitMeta.set(shMesh, { kind: 'switch', id: 'SH', mode: 'momentary', label: shSpec.label });

  root.updateMatrixWorld(true);

  const assembly = {
    root,
    hitObjects,
    occlusionObjects: chassis.occlusionObjects,
    hitMeta,
  } as unknown as RadioAssembly;

  return { assembly, wheelMesh, sysMesh, six1Mesh, rsMesh, shMesh };
}

function projectToClient(obj: THREE.Object3D, camera: THREE.PerspectiveCamera, width = 800, height = 600) {
  camera.updateMatrixWorld(true);
  const pos = new THREE.Vector3();
  obj.getWorldPosition(pos);
  pos.project(camera);
  return {
    clientX: (pos.x * 0.5 + 0.5) * width,
    clientY: (-pos.y * 0.5 + 0.5) * height,
  };
}

function setupHarness() {
  const domElement = createMockDomElement(800, 600);
  const mockWin = createMockWindow();
  (domElement as unknown as { ownerDocument: { defaultView: unknown } }).ownerDocument = {
    defaultView: mockWin,
  };

  const { assembly, wheelMesh, sysMesh, six1Mesh, rsMesh, shMesh } = createTestAssembly();
  const camera = new THREE.PerspectiveCamera(30, 800 / 600, 0.1, 25);
  const orbit = createOrbitController();
  orbit.target.set(0, 0.04, -0.10);
  orbit.distance = 4.0;
  orbit.targetDistance = 4.0;
  orbit.applyToCamera(camera);

  const state = createBootRadioState();
  const events: RadioEvent[] = [];
  const hovers: Array<string | null> = [];

  const controller = attachInteraction({
    domElement: domElement as unknown as HTMLCanvasElement,
    camera,
    assembly,
    state,
    orbit,
    emit: (ev) => events.push(ev),
    hover: (label) => hovers.push(label),
    onSixTransient: () => {},
    requestRender: () => {},
  });

  return {
    domElement,
    mockWin,
    camera,
    orbit,
    state,
    events,
    hovers,
    controller,
    wheelMesh,
    sysMesh,
    six1Mesh,
    rsMesh,
    shMesh,
  };
}

test('wheel stationary tap emits ENTER down then up on release', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = setupHarness();
  const pt = projectToClient(h.wheelMesh, h.camera);

  h.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...pt });
  assert.deepEqual(h.events, []);

  t.mock.timers.tick(100);
  assert.deepEqual(h.events, []);

  h.domElement.dispatch('pointerup', { button: 0, pointerId: 1, ...pt });
  assert.deepEqual(h.events, [
    { type: 'key', id: 'ENTER', down: true },
    { type: 'key', id: 'ENTER', down: false },
  ]);

  t.mock.timers.tick(300);
  assert.equal(h.events.length, 2);
  h.controller.destroy();
});

test('wheel stationary hold defers ENTER down (~220ms), blocks scrolling once committed, and releases on up', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = setupHarness();
  const pt = projectToClient(h.wheelMesh, h.camera);

  h.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...pt });
  assert.deepEqual(h.events, []);

  t.mock.timers.tick(250);
  assert.deepEqual(h.events, [{ type: 'key', id: 'ENTER', down: true }]);

  // Moving >= 10px after hold commitment must NOT emit wheel detents
  h.domElement.dispatch('pointermove', {
    button: 0,
    pointerId: 1,
    clientX: pt.clientX,
    clientY: pt.clientY + 30,
  });
  assert.deepEqual(h.events, [{ type: 'key', id: 'ENTER', down: true }]);

  h.domElement.dispatch('pointerup', {
    button: 0,
    pointerId: 1,
    clientX: pt.clientX,
    clientY: pt.clientY + 30,
  });
  assert.deepEqual(h.events, [
    { type: 'key', id: 'ENTER', down: true },
    { type: 'key', id: 'ENTER', down: false },
  ]);
  h.controller.destroy();
});

test('wheel drag (>=5px before commitment) emits detents ONLY with zero ENTER events', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = setupHarness();
  const pt = projectToClient(h.wheelMesh, h.camera);

  h.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...pt });
  // Cross 5px drag threshold before hold timer fires
  h.domElement.dispatch('pointermove', {
    button: 0,
    pointerId: 1,
    clientX: pt.clientX,
    clientY: pt.clientY + 6,
  });
  // Advance past hold delay to verify timer was cancelled
  t.mock.timers.tick(300);
  assert.deepEqual(h.events, []);

  // Scroll 2 detents (20px)
  h.domElement.dispatch('pointermove', {
    button: 0,
    pointerId: 1,
    clientX: pt.clientX,
    clientY: pt.clientY + 26,
  });
  h.domElement.dispatch('pointerup', {
    button: 0,
    pointerId: 1,
    clientX: pt.clientX,
    clientY: pt.clientY + 26,
  });

  assert.deepEqual(h.events, [{ type: 'wheel', delta: 2 }]);
  h.controller.destroy();
});

test('wheel cleanup on cancel, lostpointercapture, blur, destroy, power off, and repeated pointer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const cleanupCases: Array<{
    name: string;
    trigger: (h: ReturnType<typeof setupHarness>, pt: { clientX: number; clientY: number }) => void;
  }> = [
    {
      name: 'pointercancel',
      trigger: (h, pt) => h.domElement.dispatch('pointercancel', { button: 0, pointerId: 1, ...pt }),
    },
    {
      name: 'lostpointercapture',
      trigger: (h, pt) => h.domElement.dispatch('lostpointercapture', { button: 0, pointerId: 1, ...pt }),
    },
    {
      name: 'window blur',
      trigger: (h) => h.mockWin.dispatch('blur'),
    },
    {
      name: 'destroy',
      trigger: (h) => h.controller.destroy(),
    },
    {
      name: 'power off (cancelAll)',
      trigger: (h) => h.controller.cancelAll(),
    },
  ];

  for (const c of cleanupCases) {
    // 1. Cleanup during pending phase: no click, timer cancelled
    const hPending = setupHarness();
    const ptPending = projectToClient(hPending.wheelMesh, hPending.camera);
    hPending.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...ptPending });
    c.trigger(hPending, ptPending);
    t.mock.timers.tick(300);
    assert.deepEqual(hPending.events, [], `${c.name} (pending) must not emit ENTER`);
    hPending.controller.destroy();

    // 2. Cleanup during hold phase: releases held ENTER without stuck key
    const hHold = setupHarness();
    const ptHold = projectToClient(hHold.wheelMesh, hHold.camera);
    hHold.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...ptHold });
    t.mock.timers.tick(250);
    assert.deepEqual(hHold.events, [{ type: 'key', id: 'ENTER', down: true }]);
    c.trigger(hHold, ptHold);
    assert.deepEqual(
      hHold.events,
      [
        { type: 'key', id: 'ENTER', down: true },
        { type: 'key', id: 'ENTER', down: false },
      ],
      `${c.name} (hold) must release ENTER`,
    );
    hHold.controller.destroy();
  }

  // Repeated pointerdown with same pointerId during hold releases previous hold cleanly
  const hRepeat = setupHarness();
  const ptRepeat = projectToClient(hRepeat.wheelMesh, hRepeat.camera);
  hRepeat.domElement.dispatch('pointerdown', { button: 0, pointerId: 7, ...ptRepeat });
  t.mock.timers.tick(250);
  hRepeat.domElement.dispatch('pointerdown', { button: 0, pointerId: 7, ...ptRepeat });
  assert.deepEqual(hRepeat.events, [
    { type: 'key', id: 'ENTER', down: true },
    { type: 'key', id: 'ENTER', down: false },
  ]);
  hRepeat.controller.destroy();
});

test('mousewheel scrolling on roller emits wheel detents', () => {
  const h = setupHarness();
  const pt = projectToClient(h.wheelMesh, h.camera);
  h.domElement.dispatch('wheel', { deltaY: 40, ...pt });
  h.domElement.dispatch('wheel', { deltaY: -40, ...pt });
  assert.deepEqual(h.events, [
    { type: 'wheel', delta: 1 },
    { type: 'wheel', delta: -1 },
  ]);
  h.controller.destroy();
});

test('occlusion blocks front controls from 180-degree rear while preserving free orbit and visible side/shoulder controls', () => {
  const h = setupHarness();

  // Front view: SYS and 6-Pos Mode 1 are hoverable & clickable
  const sysFront = projectToClient(h.sysMesh, h.camera);
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...sysFront });
  assert.equal(h.hovers.at(-1), 'SYS (System Menu)');

  const sixFront = projectToClient(h.six1Mesh, h.camera);
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...sixFront });
  assert.equal(h.hovers.at(-1), '6-Pos Mode 1');

  // Orbit 180 degrees to rear
  h.orbit.theta = Math.PI;
  h.orbit.targetTheta = Math.PI;
  h.orbit.applyToCamera(h.camera);

  const sysBack = projectToClient(h.sysMesh, h.camera);
  const sixBack = projectToClient(h.six1Mesh, h.camera);
  const wheelBack = projectToClient(h.wheelMesh, h.camera);

  // Hovering back case must NOT show mirrored front labels
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...sixBack });
  assert.equal(h.hovers.at(-1), null);
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...sysBack });
  assert.equal(h.hovers.at(-1), null);

  // Clicking & dragging back case must orbit instead of pressing SYS or scrolling wheel
  h.domElement.dispatch('pointerdown', { button: 0, pointerId: 1, ...sysBack });
  h.domElement.dispatch('pointermove', {
    button: 0,
    pointerId: 1,
    clientX: sysBack.clientX + 20,
    clientY: sysBack.clientY,
  });
  h.domElement.dispatch('pointerup', {
    button: 0,
    pointerId: 1,
    clientX: sysBack.clientX + 20,
    clientY: sysBack.clientY,
  });
  assert.deepEqual(h.events, []);
  assert.notEqual(h.orbit.targetTheta, Math.PI);

  // Mousewheel over occluded roller from rear must zoom camera, not emit wheel detents
  h.orbit.theta = Math.PI;
  h.orbit.targetTheta = Math.PI;
  h.orbit.applyToCamera(h.camera);
  const prevDist = h.orbit.targetDistance;
  h.domElement.dispatch('wheel', { deltaY: 120, ...wheelBack });
  assert.deepEqual(h.events, []);
  assert.notEqual(h.orbit.targetDistance, prevDist);

  // Natural right-side angle: RS slider and SH shoulder switch remain pickable, occluded SYS does not
  h.orbit.theta = Math.PI * 0.42;
  h.orbit.targetTheta = Math.PI * 0.42;
  h.orbit.applyToCamera(h.camera);

  const rsSide = projectToClient(h.rsMesh, h.camera);
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...rsSide });
  assert.equal(h.hovers.at(-1), 'RS Right Slider');

  const shSide = projectToClient(h.shMesh, h.camera);
  h.domElement.dispatch('pointermove', { button: 0, pointerId: 1, ...shSide });
  assert.equal(h.hovers.at(-1), 'SH (Momentary)');

  h.controller.destroy();
});
