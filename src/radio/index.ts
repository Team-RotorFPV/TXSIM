import * as THREE from 'three';
import { LCD_FRAME_EVENT } from '../lcd-event.ts';
import { ANTENNA_TIP, HERO_TILT_X, MM, STAND_BOTTOM } from './constants.ts';
import { attachInteraction, createOrbitController } from './interaction.ts';
import { applyPoseToAssembly, buildRadioAssembly } from './model/assembly.ts';
import {
  applyEventToState,
  createAnimatedPose,
  createBootRadioState,
  stepAnimatedPose,
} from './state.ts';
import { createStudioEnvironment } from './textures.ts';
import type { ProjectedControlHit, RadioEvent, RadioHandle } from './types.ts';

export type {
  AxisId,
  ProjectedControlHit,
  RadioEvent,
  RadioHandle,
  RadioView,
  SwitchId,
} from './types.ts';

export interface RenderFlags {
  updatePose: boolean;
  updateOrbit: boolean;
  updateShadow: boolean;
  uploadLcd: boolean;
}

export interface RenderSchedulerHost {
  now(): number;
  isHidden(): boolean;
  isPowerOn(): boolean;
  stepAnimation(dt: number): { poseActive: boolean; orbitActive: boolean };
  render(flags: RenderFlags): void;
  requestFrame(cb: (now: number) => void): number;
  cancelFrame(id: number): void;
  setTimer(cb: () => void, ms: number): number;
  clearTimer(id: number): void;
}

export interface RenderScheduler {
  renderInitial(): void;
  requestRender(opts?: { pose?: boolean; orbit?: boolean; shadow?: boolean; lcd?: boolean }): void;
  notifyLcdFrame(): void;
  handleVisibilityChange(): void;
  destroy(): void;
}

const LCD_THROTTLE_MS = 100;

/**
 * Coordinates demand-driven WebGL repaints for the 3D radio:
 * animates pose/orbit until settled, coalesces and throttles LCD-only updates,
 * and avoids idle redraws, shadow updates, or texture uploads when unchanged.
 */
export function createRenderScheduler(
  host: RenderSchedulerHost,
  lcdThrottleMs = LCD_THROTTLE_MS,
): RenderScheduler {
  let destroyed = false;
  let rafId = 0;
  let lcdTimerId = 0;
  let needsRender = false;
  let needsPoseApply = true;
  let needsOrbitApply = true;
  let needsShadowUpdate = true;
  let needsLcdUpload = true;
  let lastLcdRenderMs = -Infinity;
  let lastTime = host.now();

  const renderNow = (updatePose: boolean, updateOrbit: boolean, updateShadow: boolean) => {
    if (destroyed) return;
    const uploadLcd = needsLcdUpload && host.isPowerOn();
    if (uploadLcd) {
      needsLcdUpload = false;
      lastLcdRenderMs = host.now();
    }
    if (updatePose) needsPoseApply = false;
    if (updateOrbit) needsOrbitApply = false;
    if (updateShadow) needsShadowUpdate = false;
    host.render({ updatePose, updateOrbit, updateShadow, uploadLcd });
  };

  const tick = (now: number) => {
    rafId = 0;
    if (destroyed || host.isHidden()) return;
    const dt = (now - lastTime) / 1000;
    lastTime = now;

    const { poseActive, orbitActive } = host.stepAnimation(dt);

    if (poseActive || orbitActive || needsRender) {
      const doPose = poseActive || needsPoseApply;
      const doOrbit = orbitActive || needsOrbitApply;
      const doShadow = poseActive || needsShadowUpdate;
      needsRender = false;
      renderNow(doPose, doOrbit, doShadow);
    }

    if (poseActive || orbitActive || needsRender) {
      rafId = host.requestFrame(tick);
    }
  };

  const requestRender = (opts?: {
    pose?: boolean;
    orbit?: boolean;
    shadow?: boolean;
    lcd?: boolean;
  }) => {
    if (opts?.pose) needsPoseApply = true;
    if (opts?.orbit) needsOrbitApply = true;
    if (opts?.shadow) needsShadowUpdate = true;
    if (opts?.lcd) needsLcdUpload = true;
    needsRender = true;

    if (lcdTimerId !== 0) {
      host.clearTimer(lcdTimerId);
      lcdTimerId = 0;
    }
    if (!destroyed && !host.isHidden() && rafId === 0) {
      lastTime = host.now();
      rafId = host.requestFrame(tick);
    }
  };

  return {
    renderInitial() {
      renderNow(true, true, true);
    },

    requestRender,

    notifyLcdFrame() {
      if (destroyed) return;
      needsLcdUpload = true;
      if (!host.isPowerOn() || host.isHidden()) return;
      if (rafId !== 0) {
        needsRender = true;
        return;
      }
      const elapsed = host.now() - lastLcdRenderMs;
      if (elapsed >= lcdThrottleMs) {
        requestRender();
        return;
      }
      if (lcdTimerId === 0) {
        const delay = Math.max(0, lcdThrottleMs - elapsed);
        lcdTimerId = host.setTimer(() => {
          lcdTimerId = 0;
          if (destroyed || host.isHidden() || !host.isPowerOn()) return;
          requestRender();
        }, delay);
      }
    },

    handleVisibilityChange() {
      if (host.isHidden()) {
        if (rafId !== 0) {
          host.cancelFrame(rafId);
          rafId = 0;
        }
        if (lcdTimerId !== 0) {
          host.clearTimer(lcdTimerId);
          lcdTimerId = 0;
        }
      } else if (!destroyed) {
        requestRender();
      }
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId !== 0) {
        host.cancelFrame(rafId);
        rafId = 0;
      }
      if (lcdTimerId !== 0) {
        host.clearTimer(lcdTimerId);
        lcdTimerId = 0;
      }
    },
  };
}

/**
 * Mounts the interactive 3D RadioMaster TX16S Mark II radio inside `host`,
 * displaying the shared 480x272 `lcd` canvas on its screen and emitting
 * synchronous `RadioEvent` actions for pointer/wheel interactions.
 */
export function createRadio(
  host: HTMLElement,
  lcd: HTMLCanvasElement,
  emit: (event: RadioEvent) => void,
  hover: (label: string | null) => void,
): RadioHandle {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  // Retain low-end separation in charcoal plastics and the rubber grips.
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const canvas = renderer.domElement;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  canvas.style.userSelect = 'none';
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const studio = createStudioEnvironment(renderer);
  scene.environment = studio.texture;
  scene.environmentIntensity = 0.65;

  const camera = new THREE.PerspectiveCamera(13, 1, 0.1, 52);

  // Studio 3-point + bounce lighting with soft self-shadows
  const hemiLight = new THREE.HemisphereLight(0xfffdfa, 0xd7d5db, 0.49);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfffcfa, 1.54);
  keyLight.position.set(-3.44, 3.45, 4.6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1536, 1536);
  keyLight.shadow.camera.near = 0.8;
  keyLight.shadow.camera.far = 9.0;
  keyLight.shadow.camera.left = -1.45;
  keyLight.shadow.camera.right = 1.45;
  keyLight.shadow.camera.top = 1.45;
  keyLight.shadow.camera.bottom = -1.45;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.004;
  keyLight.shadow.radius = 4.4;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xf2f6ff, 0.79);
  fillLight.position.set(2.6, 0.85, 2.6);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xfffafa, 1.91);
  rimLight.position.set(-1.45, 2.25, -3.6);
  scene.add(rimLight);

  const bounceLight = new THREE.DirectionalLight(0xfffbf7, 0.22);
  bounceLight.position.set(0, -2.1, 2.2);
  scene.add(bounceLight);

  // Broad strips at both edges lift the stitched panels as the case turns.
  for (const direction of [-1, 1]) {
    const sideLight = new THREE.PointLight(0xfffcfb, 7.95, 0, 2);
    sideLight.position.set(2.78 * direction, 1.32, -0.96);
    scene.add(sideLight);
  }

  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const assembly = buildRadioAssembly(lcd, anisotropy);
  assembly.root.rotation.x = HERO_TILT_X;
  scene.add(assembly.root);

  // Soft grounded studio contact shadow on neutral stage (fades smoothly to zero on all edges)
  const contactShadowGeo = new THREE.PlaneGeometry(2.9, 1.65);
  contactShadowGeo.rotateX(-Math.PI * 0.5);
  const contactShadowMat = new THREE.MeshBasicMaterial({
    map: assembly.contactShadowTexture,
    transparent: true,
    depthWrite: false,
    opacity: 0.92,
  });
  const contactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat);
  contactShadow.position.set(0, STAND_BOTTOM - 0.6 * MM, -0.28);
  scene.add(contactShadow);

  const state = createBootRadioState();
  const pose = createAnimatedPose(state);
  const orbit = createOrbitController();
  orbit.target.set(0, (ANTENNA_TIP + STAND_BOTTOM) / 2, -0.226);

  let sixTransientDown: number | null = null;
  let destroyed = false;

  const scheduler = createRenderScheduler({
    now: () => performance.now(),
    isHidden: () => document.hidden,
    isPowerOn: () => state.powerOn,
    stepAnimation: (dt) => ({
      poseActive: stepAnimatedPose(pose, state, dt, sixTransientDown),
      orbitActive: orbit.step(dt),
    }),
    render: ({ updatePose, updateOrbit, updateShadow, uploadLcd }) => {
      if (destroyed) return;
      if (uploadLcd) {
        const lcdTex = assembly.lcd.screenMaterial.emissiveMap;
        if (lcdTex) lcdTex.needsUpdate = true;
      }
      if (updatePose) {
        applyPoseToAssembly(assembly, pose, state);
      }
      if (updateOrbit) {
        // Move focus from the entire transmitter to the sticks and screen when zooming.
        const full = THREE.MathUtils.smoothstep(orbit.distance / orbit.defaultDistance, orbit.detailScale, 1);
        orbit.target.y = (ANTENNA_TIP + STAND_BOTTOM) * 0.5 * full;
        orbit.applyToCamera(camera);
        // Long lens for the front controls. At the sides use a closer,
        // wider lens with the same scale at the pivot to show the case depth.
        const lens = 1 - 0.4 * THREE.MathUtils.smoothstep(Math.abs(Math.sin(orbit.theta)), 0.1, 0.68);
        camera.position.sub(orbit.target).multiplyScalar(lens).add(orbit.target);
        if (camera.zoom !== lens) {
          camera.zoom = lens;
          camera.updateProjectionMatrix();
        }
      }
      if (updateShadow) {
        renderer.shadowMap.needsUpdate = true;
      }
      renderer.render(scene, camera);
    },
    requestFrame: (cb) => requestAnimationFrame(cb),
    cancelFrame: (id) => cancelAnimationFrame(id),
    setTimer: (cb, ms) => window.setTimeout(cb, ms),
    clearTimer: (id) => clearTimeout(id),
  });

  const updateViewportSize = () => {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false);
    const aspect = w / h;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();

    // Tightly fill available viewport in straight-on front hero view
    const halfFovY = THREE.MathUtils.degToRad(camera.fov * 0.5);
    const tanHalfY = Math.tan(halfFovY);
    const heroHeight = ANTENNA_TIP - STAND_BOTTOM;
    const heroWidth = 1.84; // ~184mm across side sliders
    const fillRatio = 0.909;
    const distY = (heroHeight * 0.5) / (fillRatio * tanHalfY);
    const distX = (heroWidth * 0.5) / (fillRatio * tanHalfY * aspect);
    const distance = Math.max(distY, distX);
    // On a tall phone the horizontal clearance can limit the close-up.
    orbit.setDefaultDistance(distance, Math.min(0.99, Math.max(0.69, distX / distance)));
  };

  const onLcdFrame = () => {
    scheduler.notifyLcdFrame();
  };
  lcd.addEventListener(LCD_FRAME_EVENT, onLcdFrame);

  const onVisibilityChange = () => {
    scheduler.handleVisibilityChange();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  const interaction = attachInteraction({
    domElement: canvas,
    camera,
    assembly,
    state,
    orbit,
    emit,
    hover,
    onSixTransient: (value) => {
      sixTransientDown = value;
      scheduler.requestRender({ pose: true });
    },
    requestRender: () => scheduler.requestRender(),
  });

  const resizeObserver = new ResizeObserver(() => {
    updateViewportSize();
    scheduler.requestRender({ orbit: true });
  });
  resizeObserver.observe(host);

  updateViewportSize();
  scheduler.renderInitial();

  return {
    apply(event: RadioEvent): void {
      if (event.type === 'touch') return;
      applyEventToState(state, event);
      scheduler.requestRender({ pose: true });
    },

    resetView(): void {
      orbit.reset();
      scheduler.requestRender({ orbit: true });
    },

    setView(view, instant = false): void {
      orbit.setView(view, instant);
      scheduler.requestRender({ orbit: true });
    },

    setPower(on: boolean): void {
      if (state.powerOn === on) return;
      state.powerOn = on;
      if (!on) {
        interaction.cancelAll();
      }
      scheduler.requestRender({ pose: true, lcd: on });
    },

    getControlHitPositions(): Record<string, ProjectedControlHit> {
      const result: Record<string, ProjectedControlHit> = {};
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      const bounds = canvas.getBoundingClientRect();
      const worldPos = new THREE.Vector3();
      const projected = new THREE.Vector3();

      assembly.root.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);

      for (const [id, entry] of assembly.hitRegistry.entries()) {
        entry.object.getWorldPosition(worldPos);
        projected.copy(worldPos).project(camera);
        const x = (projected.x * 0.5 + 0.5) * width;
        const y = (-projected.y * 0.5 + 0.5) * height;
        const visible =
          projected.z >= -1 &&
          projected.z <= 1 &&
          projected.x >= -1 &&
          projected.x <= 1 &&
          projected.y >= -1 &&
          projected.y <= 1 &&
          interaction.pickLabel(bounds.left + x, bounds.top + y) === entry.label;

        result[id] = {
          id,
          label: entry.label,
          x,
          y,
          ndcX: projected.x,
          ndcY: projected.y,
          visible,
        };
      }
      return result;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      scheduler.destroy();
      lcd.removeEventListener(LCD_FRAME_EVENT, onLcdFrame);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver.disconnect();
      interaction.destroy();

      for (const item of assembly.disposables) {
        item.dispose();
      }
      contactShadowGeo.dispose();
      contactShadowMat.dispose();
      studio.dispose();
      keyLight.shadow.dispose();
      renderer.dispose();
      if (canvas.parentElement === host) {
        host.removeChild(canvas);
      }
    },
  };
}
