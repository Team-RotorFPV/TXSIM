import * as THREE from 'three';
import type { ProceduralTextureSet } from './textures.ts';

export type RadioMaterialSet = ReturnType<typeof createRadioMaterials>;

export function createRadioMaterials(t: ProceduralTextureSet) {
  const standard = (color: number, roughness: number, metalness = 0.02, normalMap?: THREE.Texture, amplitude = 0.15) =>
    new THREE.MeshStandardMaterial({
      color, roughness, metalness, normalMap: normalMap ?? null,
      normalScale: new THREE.Vector2(amplitude, amplitude),
    });
  const print = (map: THREE.Texture) => new THREE.MeshBasicMaterial({
    map: map ?? null, transparent: true, toneMapped: false, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const anodized = (color: number, roughness: number) => {
    const mat = new THREE.MeshPhysicalMaterial({
      color, roughness, metalness: 0.46, clearcoat: 0.79, clearcoatRoughness: 0.32,
    });
    mat.roughnessMap = t.brushedRoughness ?? null;
    return mat;
  };
  const surfaces = {
    graphitePlastic: standard(0x48474b, 0.52, 0.06, t.plasticNormal, 0.105),
    graphiteTrim: standard(0x323134, 0.59, 0.08, t.plasticNormal, 0.12),
    carbonFaceplate: new THREE.MeshPhysicalMaterial({
      map: t.carbonMap ?? null, normalMap: t.carbonNormal ?? null,
      normalScale: new THREE.Vector2(0.13, 0.13),
      roughnessMap: t.carbonRoughness ?? null, roughness: 0.74, metalness: 0.085,
      clearcoat: 0.17, clearcoatRoughness: 0.53,
    }),
    rubberGrip: standard(0x242225, 0.91, 0.01, t.rubberNormal, 0.3),
    leather: standard(0x5a5759, 0.76, 0.01, t.grain, 0.41),
    palmRubber: standard(0x4b494c, 0.74, 0.03, t.gripNormal, 0.83),
    bayInset: standard(0x48474a, 0.79, 0.02, t.plasticNormal),
    darkRecess: standard(0x0f0e11, 0.95, 0),
    cncDarkMetal: standard(0x211f21, 0.4, 0.52),
    cncTitanium: standard(0x959292, 0.35, 0.78),
    chromeToggle: standard(0xe4e1dd, 0.17, 0.91),
    silverEdge: standard(0xf2ede7, 0.28, 0.7),
    ink: standard(0xfffcf5, 0.68),
    redAnodized: anodized(0xee1547, 0.43),
    deepRed: anodized(0x80152d, 0.48),
    keyRed: anodized(0xfb2452, 0.5),
    knurledRed: standard(0xc9123b, 0.48, 0.51, t.knurlNormal, 0.48),
    rollerRed: standard(0xe8213f, 0.4, 0.55),
    ag01Ring: new THREE.MeshPhysicalMaterial({
      clearcoat: 1, clearcoatRoughness: 0.28,
      map: t.ag01RingMap ?? null, roughnessMap: t.brushedRoughness ?? null, roughness: 0.47, metalness: 0.33,
    }),
    gimbalPlate: new THREE.MeshStandardMaterial({ map: t.gimbalPlateMap ?? null, roughness: 0.68, metalness: 0.19 }),
    speakerGrille: new THREE.MeshStandardMaterial({
      map: t.speakerGrilleMap ?? null, normalMap: t.speakerGrilleNormal ?? null, normalScale: new THREE.Vector2(0.51,0.51),
      roughness: 0.59, metalness: 0.36,
    }),
    frontSilkscreen: print(t.frontSilkscreen),
    speakerBadge: print(t.speakerBadge),
    powerLabel: print(t.powerLabel),
    backPlate: print(t.backPlate),
    backShadows: print(t.backShadows),
    sideStamp: print(t.sideStamp),
    hitCollider: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }),
  };
  surfaces.palmRubber.vertexColors = true;
  surfaces.palmRubber.map = t.palmRibs ?? null;
  for (const [name, material] of Object.entries(surfaces)) material.name = name;
  return { ...surfaces, all: Object.values(surfaces) };
}
