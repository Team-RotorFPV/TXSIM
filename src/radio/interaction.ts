import * as THREE from 'three';
import { LCD_PIXEL_HEIGHT, LCD_PIXEL_WIDTH, MM, STICK_TRAVEL_RADIUS } from './constants.ts';
import { clampAxis, nextSwitchClickValue } from './state.ts';
import type { ControlDescriptor, RadioAssembly, RadioEvent, RadioState, RadioView, SwitchId } from './types.ts';

const WHEEL_DRAG_THRESHOLD_PX = 5;
const WHEEL_STEP_PX = 10;
const WHEEL_HOLD_DELAY_MS = 220;
const OCCLUSION_EPSILON = 1e-4;

type ActiveDrag =
  | {
      kind: 'stick';
      side: 'left' | 'right';
      offsetX: number;
      offsetY: number;
    }
  | {
      kind: 'momentary-switch';
      id: SwitchId;
    }
  | {
      kind: 'click-switch';
      id: SwitchId;
      startX: number;
      startY: number;
    }
  | {
      kind: 'dial';
      id: 'S1' | 'S2';
      startX: number;
      startY: number;
      startVal: number;
    }
  | {
      kind: 'slider';
      id: 'LS' | 'RS';
      startY: number;
      startVal: number;
    }
  | {
      kind: 'key';
      id: string;
    }
  | {
      kind: 'six';
      value: number;
    }
  | {
      kind: 'wheel';
      phase: 'pending' | 'scrolling' | 'hold';
      startX: number;
      startY: number;
      lastStepY: number;
      holdTimerId: ReturnType<typeof setTimeout> | null;
    }
  | {
      kind: 'lcd';
      lastX: number;
      lastY: number;
    }
  | {
      kind: 'orbit';
      lastX: number;
      lastY: number;
    };

/** Yaw, elevation and camera distance relative to the fully framed transmitter. */
const VIEWS: Record<RadioView, readonly [number, number, number]> = {
  front: [0, 0, 1],
  left: [-44.5, -4.1, 1],
  right: [39, -4.15, 1],
  rear: [-147.5, -4.35, 1],
  detail: [0, 0, 0.69],
};

export interface OrbitController {
  theta: number;
  phi: number;
  distance: number;
  targetTheta: number;
  targetPhi: number;
  targetDistance: number;
  defaultDistance: number;
  detailScale: number;
  minDistance: number;
  maxDistance: number;
  target: THREE.Vector3;
  setDefaultDistance(dist: number, detailScale?: number): void;
  reset(): void;
  setView(view: RadioView, instant?: boolean): void;
  applyToCamera(camera: THREE.PerspectiveCamera): void;
  step(dt: number): boolean;
}

export function createOrbitController(): OrbitController {
  const target = new THREE.Vector3(0, 0.015, -0.1);
  const controller: OrbitController = {
    theta: 0,
    phi: Math.PI * 0.5,
    distance: 4.0,
    targetTheta: 0,
    targetPhi: Math.PI * 0.5,
    targetDistance: 4.0,
    defaultDistance: 4.0,
    detailScale: VIEWS.detail[2],
    minDistance: 1.3,
    maxDistance: 8.5,
    target,
    setDefaultDistance(dist: number, detailScale = VIEWS.detail[2]) {
      const atDetail = Math.abs(this.targetDistance / this.defaultDistance - this.detailScale) < 1e-5;
      const scale = dist / this.defaultDistance * (atDetail ? detailScale / this.detailScale : 1);
      this.detailScale = detailScale;
      this.defaultDistance = dist;
      this.minDistance = dist * 0.34;
      this.maxDistance = dist * 2.2;
      this.distance *= scale;
      this.targetDistance *= scale;
    },
    reset() {
      this.setView('front');
    },
    setView(view, instant = false) {
      const [yaw, elevation, zoom] = VIEWS[view];
      const delta = THREE.MathUtils.degToRad(yaw) - this.theta;
      this.targetTheta = this.theta + Math.atan2(Math.sin(delta), Math.cos(delta));
      this.targetPhi = THREE.MathUtils.degToRad(90 - elevation);
      this.targetDistance = this.defaultDistance * (view === 'detail' ? this.detailScale : zoom);
      if (instant) {
        this.theta = this.targetTheta;
        this.phi = this.targetPhi;
        this.distance = this.targetDistance;
      }
    },
    applyToCamera(camera: THREE.PerspectiveCamera) {
      const sinPhi = Math.sin(this.phi);
      const x = this.target.x + this.distance * sinPhi * Math.sin(this.theta);
      const y = this.target.y + this.distance * Math.cos(this.phi);
      const z = this.target.z + this.distance * sinPhi * Math.cos(this.theta);
      camera.position.set(x, y, z);
      camera.lookAt(this.target);
    },
    step(dt: number) {
      const alpha = 1 - Math.exp(-16 * Math.min(0.05, Math.max(0.001, dt)));
      let moved = false;
      const dTheta = this.targetTheta - this.theta;
      const dPhi = this.targetPhi - this.phi;
      const dDist = this.targetDistance - this.distance;
      if (Math.abs(dTheta) > 1e-4) {
        this.theta += dTheta * alpha;
        moved = true;
      } else {
        this.theta = this.targetTheta;
      }
      if (Math.abs(dPhi) > 1e-4) {
        this.phi += dPhi * alpha;
        moved = true;
      } else {
        this.phi = this.targetPhi;
      }
      if (Math.abs(dDist) > 1e-4) {
        this.distance += dDist * alpha;
        moved = true;
      } else {
        this.distance = this.targetDistance;
      }
      return moved;
    },
  };
  return controller;
}

export interface InteractionController {
  cancelAll(): void;
  pickLabel(clientX: number, clientY: number): string | null;
  destroy(): void;
}

export function attachInteraction(options: {
  domElement: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  assembly: RadioAssembly;
  state: RadioState;
  orbit: OrbitController;
  emit: (event: RadioEvent) => void;
  hover: (label: string | null) => void;
  onSixTransient: (value: number | null) => void;
  requestRender: () => void;
}): InteractionController {
  const { domElement, camera, assembly, state, orbit, emit, hover, onSixTransient, requestRender } = options;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmpPlane = new THREE.Plane();
  const tmpPoint = new THREE.Vector3();
  const tmpNormal = new THREE.Vector3();
  const tmpOrigin = new THREE.Vector3();
  const tmpRight = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpDelta = new THREE.Vector3();
  const rootQuat = new THREE.Quaternion();

  const activeDrags = new Map<number, ActiveDrag>();
  const switchDirections = new Map<SwitchId, { dir: 1 | -1 }>();
  let currentHoverLabel: string | null = null;
  let lastWheelRemainder = 0;
  let destroyed = false;

  const setHoverLabel = (label: string | null) => {
    if (label === currentHoverLabel) return;
    currentHoverLabel = label;
    hover(label);
  };

  const updateRay = (clientX: number, clientY: number) => {
    const rect = domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    ndc.x = ((clientX - rect.left) / w) * 2 - 1;
    ndc.y = -((clientY - rect.top) / h) * 2 + 1;
    camera.updateMatrixWorld();
    assembly.root.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
  };

  const pickControl = (clientX: number, clientY: number): { object: THREE.Object3D; desc: ControlDescriptor } | null => {
    updateRay(clientX, clientY);
    const hits = raycaster.intersectObjects(assembly.hitObjects, false);
    if (hits.length === 0) return null;
    const occlusionObjects = assembly.occlusionObjects ?? [];
    const occHits = occlusionObjects.length > 0
      ? raycaster.intersectObjects(occlusionObjects, false)
      : [];
    const minOccDist = occHits.length > 0 ? occHits[0].distance : Number.POSITIVE_INFINITY;
    for (const hit of hits) {
      if (hit.distance > minOccDist + OCCLUSION_EPSILON) break;
      const desc = assembly.hitMeta.get(hit.object);
      if (desc) return { object: hit.object, desc };
    }
    return null;
  };

  const projectOntoGimbal = (
    clientX: number,
    clientY: number,
    side: 'left' | 'right',
  ): { x: number; y: number } | null => {
    updateRay(clientX, clientY);
    const rig = side === 'left' ? assembly.gimbals.left : assembly.gimbals.right;
    assembly.root.updateMatrixWorld();
    assembly.root.getWorldQuaternion(rootQuat);

    tmpOrigin.copy(rig.localCenter).applyMatrix4(assembly.root.matrixWorld);
    tmpNormal.copy(rig.planeNormal).applyQuaternion(rootQuat).normalize();
    tmpPlane.setFromNormalAndCoplanarPoint(tmpNormal, tmpOrigin);

    if (!raycaster.ray.intersectPlane(tmpPlane, tmpPoint)) return null;

    tmpDelta.copy(tmpPoint).sub(tmpOrigin);
    tmpRight.set(1, 0, 0).applyQuaternion(rootQuat);
    tmpUp.set(0, 1, 0).applyQuaternion(rootQuat);

    return {
      x: tmpDelta.dot(tmpRight),
      y: tmpDelta.dot(tmpUp),
    };
  };

  const projectOntoLcd = (clientX: number, clientY: number): { x: number; y: number } | null => {
    updateRay(clientX, clientY);
    const lcd = assembly.lcd;
    assembly.root.updateMatrixWorld();
    assembly.root.getWorldQuaternion(rootQuat);

    tmpOrigin.copy(lcd.localOrigin).applyMatrix4(assembly.root.matrixWorld);
    tmpNormal.set(0, 0, 1).applyQuaternion(rootQuat).normalize();
    tmpPlane.setFromNormalAndCoplanarPoint(tmpNormal, tmpOrigin);

    if (!raycaster.ray.intersectPlane(tmpPlane, tmpPoint)) return null;

    tmpDelta.copy(tmpPoint).sub(tmpOrigin);
    tmpRight.copy(lcd.localRight).applyQuaternion(rootQuat);
    tmpUp.copy(lcd.localUp).applyQuaternion(rootQuat);

    const u = tmpDelta.dot(tmpRight) / lcd.width + 0.5;
    const v = 0.5 - tmpDelta.dot(tmpUp) / lcd.height;
    const px = Math.max(0, Math.min(LCD_PIXEL_WIDTH - 1, Math.floor(u * LCD_PIXEL_WIDTH)));
    const py = Math.max(0, Math.min(LCD_PIXEL_HEIGHT - 1, Math.floor(v * LCD_PIXEL_HEIGHT)));
    return { x: px, y: py };
  };

  const updateCursorForControl = (desc: ControlDescriptor | null) => {
    if (!desc) {
      domElement.style.cursor = 'grab';
      return;
    }
    switch (desc.kind) {
      case 'stick':
      case 'dial':
      case 'slider':
      case 'wheel':
        domElement.style.cursor = 'grab';
        break;
      case 'lcd':
        domElement.style.cursor = 'crosshair';
        break;
      default:
        domElement.style.cursor = 'pointer';
        break;
    }
  };

  const releaseDrag = (
    pointerId: number,
    drag: ActiveDrag,
    cancelled: boolean,
    clientX?: number,
    clientY?: number,
  ) => {
    activeDrags.delete(pointerId);

    try {
      if (domElement.hasPointerCapture?.(pointerId)) {
        domElement.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors on synthetic events
    }

    switch (drag.kind) {
      case 'stick': {
        if (drag.side === 'left') {
          // Mode 2: rudder springs back to center, throttle holds its position
          if (state.axes.rud !== 0) emit({ type: 'axis', id: 'rud', value: 0 });
        } else {
          if (state.axes.ail !== 0) emit({ type: 'axis', id: 'ail', value: 0 });
          if (state.axes.ele !== 0) emit({ type: 'axis', id: 'ele', value: 0 });
        }
        break;
      }

      case 'momentary-switch': {
        emit({ type: 'switch', id: drag.id, value: -1 });
        break;
      }

      case 'click-switch': {
        if (!cancelled && clientX !== undefined && clientY !== undefined) {
          const picked = pickControl(clientX, clientY);
          const overSame = picked && picked.desc.kind === 'switch' && picked.desc.id === drag.id;
          const smallMove = Math.hypot(clientX - drag.startX, clientY - drag.startY) <= 10;
          if (overSame || smallMove) {
            let dirRef = switchDirections.get(drag.id);
            if (!dirRef) {
              dirRef = { dir: 1 };
              switchDirections.set(drag.id, dirRef);
            }
            const nextVal = nextSwitchClickValue(drag.id, state.switches[drag.id], dirRef);
            emit({ type: 'switch', id: drag.id, value: nextVal });
          }
        }
        break;
      }

      case 'key': {
        emit({ type: 'key', id: drag.id, down: false });
        break;
      }

      case 'six': {
        onSixTransient(null);
        break;
      }

      case 'wheel': {
        if (drag.holdTimerId !== null) {
          clearTimeout(drag.holdTimerId);
          drag.holdTimerId = null;
        }
        if (drag.phase === 'hold') {
          emit({ type: 'key', id: 'ENTER', down: false });
        } else if (drag.phase === 'pending' && !cancelled) {
          emit({ type: 'key', id: 'ENTER', down: true });
          emit({ type: 'key', id: 'ENTER', down: false });
        }
        break;
      }

      case 'lcd': {
        const px = (!cancelled && clientX !== undefined && clientY !== undefined
          ? projectOntoLcd(clientX, clientY)
          : null) ?? { x: drag.lastX, y: drag.lastY };
        emit({ type: 'touch', phase: 'up', x: px.x, y: px.y });
        break;
      }

      case 'orbit':
        break;
    }
  };

  const cancelAll = () => {
    if (activeDrags.size === 0) return;
    for (const [pointerId, drag] of [...activeDrags.entries()]) {
      releaseDrag(pointerId, drag, true);
    }
    setHoverLabel(null);
    domElement.style.cursor = 'grab';
    requestRender();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (destroyed || e.button !== 0) return;
    e.preventDefault();
    const existing = activeDrags.get(e.pointerId);
    if (existing) {
      releaseDrag(e.pointerId, existing, true);
    }
    try {
      domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events where pointerId cannot be captured
    }

    const picked = pickControl(e.clientX, e.clientY);
    if (!picked) {
      activeDrags.set(e.pointerId, { kind: 'orbit', lastX: e.clientX, lastY: e.clientY });
      domElement.style.cursor = 'grabbing';
      setHoverLabel(null);
      return;
    }

    const { desc } = picked;
    setHoverLabel(desc.label);

    switch (desc.kind) {
      case 'stick': {
        const hitXY = projectOntoGimbal(e.clientX, e.clientY, desc.side);
        const xId = desc.side === 'left' ? 'rud' : 'ail';
        const yId = desc.side === 'left' ? 'thr' : 'ele';
        const curX = state.axes[xId] * STICK_TRAVEL_RADIUS;
        const curY = state.axes[yId] * STICK_TRAVEL_RADIUS;
        let offsetX = 0;
        let offsetY = 0;
        if (hitXY) {
          const dist = Math.hypot(hitXY.x - curX, hitXY.y - curY);
          if (dist <= 12 * MM) {
            offsetX = hitXY.x - curX;
            offsetY = hitXY.y - curY;
          } else {
            const nx = clampAxis(hitXY.x / STICK_TRAVEL_RADIUS);
            const ny = clampAxis(hitXY.y / STICK_TRAVEL_RADIUS);
            emit({ type: 'axis', id: xId, value: nx });
            emit({ type: 'axis', id: yId, value: ny });
          }
        }
        activeDrags.set(e.pointerId, {
          kind: 'stick',
          side: desc.side,
          offsetX,
          offsetY,
        });
        domElement.style.cursor = 'grabbing';
        break;
      }

      case 'switch': {
        if (desc.mode === 'momentary') {
          emit({ type: 'switch', id: desc.id, value: 1 });
          activeDrags.set(e.pointerId, { kind: 'momentary-switch', id: desc.id });
        } else {
          activeDrags.set(e.pointerId, {
            kind: 'click-switch',
            id: desc.id,
            startX: e.clientX,
            startY: e.clientY,
          });
        }
        break;
      }

      case 'dial': {
        activeDrags.set(e.pointerId, {
          kind: 'dial',
          id: desc.id,
          startX: e.clientX,
          startY: e.clientY,
          startVal: state.axes[desc.id],
        });
        domElement.style.cursor = 'grabbing';
        break;
      }

      case 'slider': {
        activeDrags.set(e.pointerId, {
          kind: 'slider',
          id: desc.id,
          startY: e.clientY,
          startVal: state.axes[desc.id],
        });
        domElement.style.cursor = 'ns-resize';
        break;
      }

      case 'key': {
        emit({ type: 'key', id: desc.id, down: true });
        activeDrags.set(e.pointerId, { kind: 'key', id: desc.id });
        break;
      }

      case 'trim': {
        emit({ type: 'key', id: desc.id, down: true });
        activeDrags.set(e.pointerId, { kind: 'key', id: desc.id });
        break;
      }

      case 'six': {
        onSixTransient(desc.value);
        emit({ type: 'six', value: desc.value });
        activeDrags.set(e.pointerId, { kind: 'six', value: desc.value });
        break;
      }

      case 'wheel': {
        const drag: Extract<ActiveDrag, { kind: 'wheel' }> = {
          kind: 'wheel',
          phase: 'pending',
          startX: e.clientX,
          startY: e.clientY,
          lastStepY: e.clientY,
          holdTimerId: null,
        };
        drag.holdTimerId = setTimeout(() => {
          drag.holdTimerId = null;
          if (destroyed || activeDrags.get(e.pointerId) !== drag || drag.phase !== 'pending') {
            return;
          }
          drag.phase = 'hold';
          emit({ type: 'key', id: 'ENTER', down: true });
          requestRender();
        }, WHEEL_HOLD_DELAY_MS);
        activeDrags.set(e.pointerId, drag);
        break;
      }

      case 'lcd': {
        const px = projectOntoLcd(e.clientX, e.clientY);
        if (px) {
          emit({ type: 'touch', phase: 'down', x: px.x, y: px.y });
          activeDrags.set(e.pointerId, { kind: 'lcd', lastX: px.x, lastY: px.y });
        }
        break;
      }
    }

    requestRender();
  };

  const onPointerMove = (e: PointerEvent) => {
    const drag = activeDrags.get(e.pointerId);
    if (!drag) {
      if (activeDrags.size === 0) {
        const picked = pickControl(e.clientX, e.clientY);
        setHoverLabel(picked ? picked.desc.label : null);
        updateCursorForControl(picked ? picked.desc : null);
      }
      return;
    }

    switch (drag.kind) {
      case 'orbit': {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        orbit.targetTheta -= dx * 0.0075;
        orbit.targetPhi = Math.max(0.18, Math.min(Math.PI - 0.18, orbit.targetPhi - dy * 0.0075));
        requestRender();
        break;
      }

      case 'stick': {
        const hitXY = projectOntoGimbal(e.clientX, e.clientY, drag.side);
        if (!hitXY) break;
        const xId = drag.side === 'left' ? 'rud' : 'ail';
        const yId = drag.side === 'left' ? 'thr' : 'ele';
        const nx = clampAxis((hitXY.x - drag.offsetX) / STICK_TRAVEL_RADIUS);
        const ny = clampAxis((hitXY.y - drag.offsetY) / STICK_TRAVEL_RADIUS);
        if (Math.abs(nx - state.axes[xId]) > 1e-3) {
          emit({ type: 'axis', id: xId, value: nx });
        }
        if (Math.abs(ny - state.axes[yId]) > 1e-3) {
          emit({ type: 'axis', id: yId, value: ny });
        }
        requestRender();
        break;
      }

      case 'dial': {
        const delta = ((e.clientX - drag.startX) - (e.clientY - drag.startY)) / 90;
        const nextVal = clampAxis(drag.startVal + delta);
        if (Math.abs(nextVal - state.axes[drag.id]) > 1e-3) {
          emit({ type: 'axis', id: drag.id, value: nextVal });
        }
        requestRender();
        break;
      }

      case 'slider': {
        const delta = -(e.clientY - drag.startY) / 70;
        const nextVal = clampAxis(drag.startVal + delta);
        if (Math.abs(nextVal - state.axes[drag.id]) > 1e-3) {
          emit({ type: 'axis', id: drag.id, value: nextVal });
        }
        requestRender();
        break;
      }

      case 'wheel': {
        if (drag.phase === 'hold') break;
        if (
          drag.phase === 'pending' &&
          Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= WHEEL_DRAG_THRESHOLD_PX
        ) {
          if (drag.holdTimerId !== null) {
            clearTimeout(drag.holdTimerId);
            drag.holdTimerId = null;
          }
          drag.phase = 'scrolling';
        }
        if (drag.phase === 'scrolling') {
          const dy = e.clientY - drag.lastStepY;
          if (Math.abs(dy) >= WHEEL_STEP_PX) {
            const detents = Math.trunc(dy / WHEEL_STEP_PX);
            drag.lastStepY += detents * WHEEL_STEP_PX;
            emit({ type: 'wheel', delta: detents });
            requestRender();
          }
        }
        break;
      }

      case 'lcd': {
        const px = projectOntoLcd(e.clientX, e.clientY);
        if (px) {
          drag.lastX = px.x;
          drag.lastY = px.y;
          emit({ type: 'touch', phase: 'move', x: px.x, y: px.y });
        }
        break;
      }
    }
  };

  const endPointer = (e: PointerEvent, cancelled: boolean) => {
    const drag = activeDrags.get(e.pointerId);
    if (!drag) return;
    releaseDrag(e.pointerId, drag, cancelled, e.clientX, e.clientY);

    if (activeDrags.size === 0 && !cancelled) {
      const picked = pickControl(e.clientX, e.clientY);
      setHoverLabel(picked ? picked.desc.label : null);
      updateCursorForControl(picked ? picked.desc : null);
    } else if (activeDrags.size === 0) {
      setHoverLabel(null);
      domElement.style.cursor = 'grab';
    }
    requestRender();
  };

  const onPointerUp = (e: PointerEvent) => endPointer(e, false);
  const onPointerCancel = (e: PointerEvent) => endPointer(e, true);

  const onPointerLeave = () => {
    if (activeDrags.size === 0) {
      setHoverLabel(null);
      domElement.style.cursor = 'grab';
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const picked = pickControl(e.clientX, e.clientY);
    if (picked && picked.desc.kind === 'wheel') {
      // Accumulate small trackpad wheel deltas cleanly into integer detents
      lastWheelRemainder += e.deltaY;
      const threshold = Math.abs(e.deltaY) >= 40 ? 40 : 12;
      if (Math.abs(lastWheelRemainder) >= threshold) {
        const detents = Math.sign(lastWheelRemainder) * Math.max(1, Math.floor(Math.abs(lastWheelRemainder) / threshold));
        lastWheelRemainder = 0;
        emit({ type: 'wheel', delta: detents });
        requestRender();
      } else if (e.deltaY !== 0) {
        const step = Math.sign(e.deltaY);
        lastWheelRemainder = 0;
        emit({ type: 'wheel', delta: step });
        requestRender();
      }
      return;
    }

    if (picked && (picked.desc.kind === 'dial' || picked.desc.kind === 'slider')) {
      const id = picked.desc.id;
      const delta = -Math.sign(e.deltaY) * 0.08;
      emit({ type: 'axis', id, value: clampAxis(state.axes[id] + delta) });
      requestRender();
      return;
    }

    const factor = Math.exp(e.deltaY * 0.0011);
    orbit.targetDistance = Math.max(
      orbit.minDistance,
      Math.min(orbit.maxDistance, orbit.targetDistance * factor),
    );
    requestRender();
  };

  const onDblClick = (e: MouseEvent) => {
    const picked = pickControl(e.clientX, e.clientY);
    if (!picked) {
      orbit.reset();
      requestRender();
    }
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  const onWindowBlur = () => {
    cancelAll();
  };

  const win = domElement.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);

  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('pointercancel', onPointerCancel);
  domElement.addEventListener('lostpointercapture', onPointerCancel);
  domElement.addEventListener('pointerleave', onPointerLeave);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('dblclick', onDblClick);
  domElement.addEventListener('contextmenu', onContextMenu);
  win?.addEventListener('blur', onWindowBlur);

  return {
    cancelAll,
    pickLabel: (x, y) => pickControl(x, y)?.desc.label ?? null,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAll();
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', onPointerUp);
      domElement.removeEventListener('pointercancel', onPointerCancel);
      domElement.removeEventListener('lostpointercapture', onPointerCancel);
      domElement.removeEventListener('pointerleave', onPointerLeave);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('dblclick', onDblClick);
      domElement.removeEventListener('contextmenu', onContextMenu);
      win?.removeEventListener('blur', onWindowBlur);
    },
  };
}
