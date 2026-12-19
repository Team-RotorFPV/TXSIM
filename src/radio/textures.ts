import * as THREE from 'three';
import { DIAL_SPECS, MM, RADIOMASTER_LOGO_Y, SIX_POS_X, SWITCH_SPECS } from './constants.ts';

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  return [canvas, ctx];
}

function heightToNormalCanvas(
  size: number,
  heightFn: (x: number, y: number) => number,
  strength: number,
): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      heights[y * size + x] = heightFn(x / size, y / size);
    }
  }

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function configureRepeating(
  tex: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number,
  anisotropy: number,
  srgb: boolean,
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const w = 512;
  const h = 256;
  const [canvas, ctx] = makeCanvas(w, h);

  // Cool pale neutral studio gradient for crisp anodized red, carbon & chrome reflections
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0.0, '#ffffff');
  bg.addColorStop(0.25, '#f2efed');
  bg.addColorStop(0.50, '#c8c6ca');
  bg.addColorStop(0.56, '#858287');
  bg.addColorStop(1.0, '#b1b1b6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const drawSoftbox = (cx: number, cy: number, rx: number, ry: number, core: string, edge: string) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, rx * 0.15, 0, 0, rx);
    g.addColorStop(0, core);
    g.addColorStop(0.65, edge);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawSoftbox(w * 0.34, h * 0.22, 120, 48, 'rgba(255,254,250,0.92)', 'rgba(255,251,244,0.44)');
  drawSoftbox(w * 0.68, h * 0.26, 95, 42, 'rgba(235,244,255,0.88)', 'rgba(212,230,254,0.36)');
  // Soft vertical studio strip softboxes for clean bevel & toggle reflections without pixel glints
  drawSoftbox(w * 0.16, h * 0.40, 42, 77, 'rgba(255,255,255,0.78)', 'rgba(255,255,255,0.22)');
  // Vertical strip reflections define the polish on the metal and the satin sides.
  drawSoftbox(w * 0.47, h * 0.48, 14, 72, 'rgba(255,255,255,0.88)', 'rgba(250,252,255,0.2)');
  drawSoftbox(w * 0.94, h * 0.52, 26, 58, 'rgba(255,255,255,0.77)', 'rgba(255,253,251,0.2)');
  drawSoftbox(w * 0.84, h * 0.40, 30, 68, 'rgba(225,238,255,0.74)', 'rgba(225,238,255,0.20)');

  // Preserve light values above display white. Long softboxes are reflected
  // across the anodized faces in the two oblique views, leaving the lettering
  // and black levels intact in the straight-on working view.
  const data = ctx.getImageData(0, 0, w, h).data;
  const linear = Float32Array.from({ length: 256 }, (_, i) =>
    new THREE.Color(i / 255, 0, 0).convertSRGBToLinear().r);
  const hdr = new Float32Array(w*h*4);
  for (let row = 0; row < h; ++row) {
    for (let col = 0; col < w; ++col) {
      const u = col / w, v = row / h;
      const box = (x: number, y: number, rx: number, ry: number) =>
        Math.max(0, 1 - ((u - x) / rx) ** 4 - ((v - y) / ry) ** 4) ** 2;
      const lamp = 6.4 * box(0.861, 0.47, 0.032, 0.17)
        + 3.9 * box(0.614, 0.468, 0.024, 0.15)
        + 2.1 * box(0.191, 0.387, 0.025, 0.174)
        + 1.4 * box(0.363, 0.43, 0.014, 0.204);
      const factor = 0.91 - 0.44 * box(0.76, 0.524, 0.044, 0.118);
      const dst = ((h - row - 1) * w + col) * 4, src = (row * w + col) * 4;
      for (let ch = 0; ch < 3; ++ch) hdr[dst + ch] = factor * linear[data[src + ch]] + lamp;
      hdr[dst + 3] = 1;
    }
  }
  const equirect = new THREE.DataTexture(hdr, w, h, THREE.RGBAFormat, THREE.FloatType);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  return envRT;
}

export type ProceduralTextureSet = ReturnType<typeof createProceduralTextures>;

export function createProceduralTextures(anisotropy: number) {
  const all: THREE.Texture[] = [];

  // 1. 3K Twill Carbon Fiber (higher contrast dark resin vs satin fiber tow)
  const carbonSize = 256;
  const [cCanvas, cCtx] = makeCanvas(carbonSize, carbonSize);
  const [crCanvas, crCtx] = makeCanvas(carbonSize, carbonSize);
  const cell = 32;
  for (let y = 0; y < carbonSize; y += 2) {
    for (let x = 0; x < carbonSize; x += 2) {
      const tx = Math.floor(x / cell);
      const ty = Math.floor(y / cell);
      const diag = (tx + ty) % 4;
      const isWarp = diag < 2;
      const lx = (x % cell) / cell;
      const ly = (y % cell) / cell;
      const fiberWave = isWarp
        ? Math.sin(ly * Math.PI) * (0.86 + 0.14 * Math.cos(lx * Math.PI * 6))
        : Math.sin(lx * Math.PI) * (0.86 + 0.14 * Math.cos(ly * Math.PI * 6));
      const base = isWarp ? 48 : 59;
      const lum = Math.round(base + fiberWave * 15);
      cCtx.fillStyle = `rgb(${lum+1},${lum-1},${lum + 2})`;
      cCtx.fillRect(x, y, 2, 2);

      const rough = Math.round(isWarp ? 196 - fiberWave * 13 : 220 - fiberWave * 13);
      crCtx.fillStyle = `rgb(${rough},${rough},${rough})`;
      crCtx.fillRect(x, y, 2, 2);
    }
  }
  const carbonNormalCanvas = heightToNormalCanvas(
    carbonSize,
    (u, v) => {
      const tx = Math.floor(u * 8);
      const ty = Math.floor(v * 8);
      const isWarp = (tx + ty) % 4 < 2;
      const lx = (u * 8) % 1;
      const ly = (v * 8) % 1;
      return isWarp
        ? Math.sin(ly * Math.PI) * 0.65 + 0.12 * Math.sin(lx * Math.PI * 8)
        : Math.sin(lx * Math.PI) * 0.65 + 0.12 * Math.sin(ly * Math.PI * 8);
    },
    2.4,
  );
  const carbonMap = configureRepeating(new THREE.CanvasTexture(cCanvas), 1, 1, anisotropy, true);
  const carbonNormal = configureRepeating(new THREE.CanvasTexture(carbonNormalCanvas), 1, 1, anisotropy, false);
  const carbonRoughness = configureRepeating(new THREE.CanvasTexture(crCanvas), 1, 1, anisotropy, false);
  all.push(carbonMap, carbonNormal, carbonRoughness);

  // 2. Molded graphite micro-grain normal map
  const hash2 = (u: number, v: number) => {
    const ix = Math.floor(u * 128);
    const iy = Math.floor(v * 128);
    const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  };
  const plasticNormalCanvas = heightToNormalCanvas(128, (u, v) => hash2(u, v) * 0.42, 1.25);
  const plasticNormal = configureRepeating(new THREE.CanvasTexture(plasticNormalCanvas), 12, 12, anisotropy, false);
  all.push(plasticNormal);

  // 3. Stippled leatherette/rubber grip normal map
  const rubberNormalCanvas = heightToNormalCanvas(
    128,
    (u, v) => {
      const gx = ((u * 16) % 1) - 0.5;
      const gy = ((v * 16) % 1) - 0.5;
      const d = Math.hypot(gx, gy);
      return Math.max(0, 1 - d * 2.1) + hash2(u, v) * 0.14;
    },
    2.4,
  );
  const rubberNormal = configureRepeating(new THREE.CanvasTexture(rubberNormalCanvas), 4, 8, anisotropy, false);
  all.push(rubberNormal);

  // 4. Smooth rounded diamond CNC knurl normal map for stick ends (prevents specular sparkle)
  const knurlNormalCanvas = heightToNormalCanvas(
    256,
    (u, v) => {
      const a = 0.5 - 0.5 * Math.cos((u + v) * Math.PI * 2 * 10);
      const b = 0.5 - 0.5 * Math.cos((u - v) * Math.PI * 2 * 10);
      return Math.pow(a * b, 0.72);
    },
    1.85,
  );
  const knurlNormal = configureRepeating(new THREE.CanvasTexture(knurlNormalCanvas), 2, 1.5, anisotropy, false);
  all.push(knurlNormal);

  // 5. Brushed anodized aluminum roughness map
  const [bCanvas, bCtx] = makeCanvas(128, 128);
  for (let y = 0; y < 128; y++) {
    const streak = 219 + Math.round((Math.sin(y * 1.7) * 0.5 + 0.5) * 16 + hash2(0.1, y / 128) * 17);
    bCtx.fillStyle = `rgb(${streak},${streak},${streak})`;
    bCtx.fillRect(0, y, 128, 1);
  }
  const brushedRoughness = configureRepeating(new THREE.CanvasTexture(bCanvas), 2, 2, anisotropy, false);
  all.push(brushedRoughness);


  const label = (width: number, height: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const [c,ctx] = makeCanvas(width, height);
    draw(ctx, width, height);
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = anisotropy;
    all.push(texture);
    return texture;
  };
  const ribCount = 14;
  const gripNormal = configureRepeating(new THREE.CanvasTexture(heightToNormalCanvas(256,
    (x,y) => Math.pow(0.5 + Math.cos((x + y) * Math.PI * 2 * ribCount) * 0.5, 0.61) + 0.025 * hash2(x,y), 1.5)),
    1,1,anisotropy,false);
  const grain = configureRepeating(new THREE.CanvasTexture(heightToNormalCanvas(128,
    (x,y) => hash2(x,y) * 0.24 + hash2(x * 0.29, y * 0.29) * 0.21, 1.46)), 2,9,anisotropy,false);
  const ag01RingMap = label(768,768,engraving);
  const gimbalPlateMap = label(512,700,shutterScales);
  const { map: speakerGrilleMap, normal: speakerGrilleNormal } = createSpeakerGrilleTextures(anisotropy);
  const contactShadow = createContactShadowTexture(anisotropy);
  all.push(gripNormal, grain, speakerGrilleMap, speakerGrilleNormal, contactShadow);
  const frontSilkscreen = label(2088,2172,legends);
  const backShadows = label(1192,1112,backDetails);
  const [pad, padCtx] = makeCanvas(256, 256);
  padCtx.fillStyle = '#ffffff';
  padCtx.fillRect(0, 0, 256, 256);
  padCtx.lineWidth = 3.8;
  padCtx.strokeStyle = '#aaaaaa';
  for (let i = -ribCount; i <= ribCount; ++i) {
    const d = i * 256 / ribCount;
    padCtx.beginPath(); padCtx.moveTo(d, 256); padCtx.lineTo(256 + d, 0); padCtx.stroke();
  }
  const palmRibs = configureRepeating(new THREE.CanvasTexture(pad), 1, 1, anisotropy, true);
  all.push(palmRibs);
  const speakerBadge = label(544,268,(ctx,w,h) => {
    lettering(ctx,'TX16S',w/2,h/2,358,140,'#fffefa',true, '900');
  });
  const powerLabel = label(400,88,(ctx,w,h)=>lettering(ctx,'POWER',w/2,h/2,308,57,'#fff7ec'));
  const sideStamp = label(256,1152,stitching);
  const backPlate = label(600,372,(ctx,w,h)=>{
    ctx.transform(1,0,-0.2,1,38,0);
    lettering(ctx,'RADIO',269,139,405,77,'#888587',false,'900');
    lettering(ctx,'MASTER',302,230,499,78,'#888587',false,'900');
    waves(ctx,451,155,70,'#888587');
  });
  const keyLegends = new Map<string,THREE.CanvasTexture>();
  for (const id of ['SYS','MDL']) {
    keyLegends.set(id,label(384,144,(ctx,w,h)=>lettering(ctx,id,w/2,h/2,id==='SYS'?196:220,69,'#fffdfc',false,'700')));
  }
  return { all, carbonMap, carbonNormal, carbonRoughness, plasticNormal, rubberNormal,
    grain, gripNormal, knurlNormal, brushedRoughness, ag01RingMap, gimbalPlateMap, speakerGrilleMap,
    speakerGrilleNormal, speakerBadge, powerLabel, frontSilkscreen, sideStamp, backPlate, backShadows, palmRibs, contactShadow, keyLegends };
}

/** Fit cap height and printed width independently of the installed system font. */
function lettering(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number,
  ink = '#f6f4f2', shadow = false, weight = '700') {
  ctx.save();
  ctx.font = weight + ' 96px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const box = ctx.measureText(text);
  const height = box.actualBoundingBoxAscent + box.actualBoundingBoxDescent || 70;
  ctx.translate(x, y); ctx.scale(w / box.width, h / height);
  const baseline = (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2;
  if (shadow) {
    ctx.lineWidth=12;ctx.strokeStyle='#181517';ctx.lineJoin='round';ctx.strokeText(text,0,baseline);
  }
  ctx.fillStyle=ink;
  ctx.fillText(text,0,baseline);
  ctx.restore();
}

function waves(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: string) {
  ctx.save();
  ctx.strokeStyle = c; ctx.lineCap = 'round'; ctx.lineWidth = r * 0.1;
  for (const size of [0.36,0.68,1]) {
    ctx.beginPath();ctx.arc(x,y,size*r,-1.51,-0.06);ctx.stroke();
  }
  ctx.fillStyle=c;ctx.beginPath();ctx.arc(x,y,r*0.14,0,Math.PI*2);ctx.fill();
  ctx.restore();
}

function engraving(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.translate(w/2,h/2);
  const r = w * 0.5;
  const col = ctx.createLinearGradient(-r,-r,r,r);
  col.addColorStop(0,'#ed264e');col.addColorStop(0.52,'#e9194c');col.addColorStop(1,'#d41b49');
  ctx.fillStyle=col;ctx.fillRect(-r,-r,2*r,2*r);
  for (let i = 1; i < 178; ++i) {
    ctx.lineWidth=0.83;ctx.strokeStyle=i%3===0?'#6e172e24':'#ffb8bc18';
    ctx.beginPath();ctx.arc(0,0,r*i/178,0,Math.PI*2);ctx.stroke();
  }
  const shade = ctx.createRadialGradient(0,0,r*0.81,0,0,r);
  shade.addColorStop(0,'#260c1800');shade.addColorStop(0.86,'#23060e0b');shade.addColorStop(1,'#19040c79');
  ctx.fillStyle=shade;ctx.fillRect(-r,-r,2*r,2*r);
  ctx.shadowColor='#26061092';ctx.shadowBlur=17;
  ctx.fillStyle='#130909';ctx.beginPath();ctx.roundRect(-r*0.755,-r*0.527,r*1.51,r*1.054,26);ctx.fill();
  ctx.shadowBlur=0;
  ctx.fillStyle='#ffebdf';
  for (let i=0;i<4;i++) {
    ctx.fillRect(-r*0.012,-r*0.98,r*0.024,r*(i%2===0?0.202:0.179));
    ctx.rotate(Math.PI/2);
  }
}

function shutterScales(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const g=ctx.createLinearGradient(0,0,0,h);
  g.addColorStop(0,'#0e0d0f');g.addColorStop(0.31,'#262528');g.addColorStop(0.47,'#423e41');
  g.addColorStop(0.63,'#333033');g.addColorStop(1,'#0a090b');
  ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
  for (let n=-6; n<=6; n++) {
    const x=w/2+n*23;
    for(const sense of [-1,1]){
      const y=h/2+sense*79, length=sense*(n===0?78:n%2===0?53:31);
      ctx.fillStyle='#676264';ctx.fillRect(x-3,y+2,6,length);
      ctx.fillStyle='#141315';ctx.fillRect(x-3,y,5.1,length);
    }
  }
}

function stitching(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.save();
  const grain = ctx.createLinearGradient(0,0,w,0);
  grain.addColorStop(0,'#09080b66');grain.addColorStop(0.14,'#66636905');
  grain.addColorStop(0.81,'#66636908');grain.addColorStop(1,'#0a080d55');
  ctx.fillStyle=grain;ctx.beginPath();ctx.roundRect(0,0,w,h,30);ctx.fill();
  ctx.lineWidth=5.3;ctx.setLineDash([11,7]);
  for (const dy of [2,0]) {
    ctx.strokeStyle=dy?'#827e7c84':'#151415c9';
    ctx.beginPath();ctx.roundRect(13,13+dy,w-26,h-26,23);ctx.stroke();
  }
  ctx.translate(w/2,h/2);ctx.rotate(-Math.PI/2);
  ctx.transform(1,0,-0.25,1,0,0);
  lettering(ctx,'RADIOMASTER',1.5,3,418,44,'#9e9b997a',false,'900');
  lettering(ctx,'RADIOMASTER',0,0,418,44,'#15131747',false,'900');
  waves(ctx,-91,-27,33,'#1413154e');
  ctx.restore();
}

/** Soft contact shading at the edges of the module, grips and battery hatch. */
function backDetails(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.translate(w/2, h/2 + 8);
  ctx.scale(8, -8);
  ctx.fillStyle = '#0807097d';
  ctx.shadowColor = '#0a090c9a';
  ctx.shadowBlur = 34;
  ctx.shadowOffsetY = 13;
  ctx.beginPath(); ctx.roundRect(-26,-74,52,142,5); ctx.fill();
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(sign, 1);
    ctx.beginPath();
    ctx.moveTo(40.34,39.7); ctx.lineTo(59,54.5); ctx.lineTo(69,49.2);
    ctx.lineTo(69,-53.8); ctx.lineTo(62.7,-56.08); ctx.lineTo(40.45,-42.3);
    ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.roundRect(41.46,49.84,8.38,15.4,4); ctx.fill();
    ctx.restore();
  }
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 0.53;
  ctx.strokeStyle = '#1c1b1ede';
  ctx.fillStyle = ctx.strokeStyle;
  ctx.beginPath(); ctx.arc(-34.29, -41.97, 1.64, 0, Math.PI); ctx.stroke();
  for (const s of [-1, 1]) ctx.fillRect(-34.64 + s*1.44, -43.34, 0.74, 1.78);
}

function legends(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Work on the same datum as the case. The canvas's Y axis points down.
  ctx.translate(w/2,h/2);ctx.scale(w/174,h/181);
  const ink='#fbfaf9';
  const path=(points:number[][], colour: string, thickness: number) => {
    ctx.lineJoin='round';ctx.beginPath();
    points.forEach(([x,y],i)=>i?ctx.lineTo(x,-y):ctx.moveTo(x,-y));
    ctx.lineWidth=thickness;ctx.strokeStyle=colour;ctx.stroke();
  };
  const seam=(points:number[][])=>{
    path(points.map(([x,y])=>[x,y-0.28]),'#a2a0a071',0.28);
    path(points,'#0a090ddb',0.47);
  };
  const ao=(x:number,y:number,rx:number,ry:number) => {
    ctx.save();ctx.translate(x,-y);ctx.scale(rx,ry);
    const g=ctx.createRadialGradient(0,0,0.48,0,0,1);
    g.addColorStop(0,'#07050a9e');g.addColorStop(0.76,'#0a070b68');g.addColorStop(1,'#0a070b00');
    ctx.fillStyle=g;ctx.fillRect(-1,-1,2,2);ctx.restore();
  };
  seam([[-82,-9.58],[-36,-9.58],[-31,-10.89],[31,-10.89],[36,-9.58],[82,-9.58]]);
  seam([[-31,57.2],[-26,55.7],[26,55.7],[31,57.2]]);
  for (const side of [-1,1]) {
    seam([[side*35.8,84.6],[side*34.2,71.4],[side*33,62.3],[side*31,57.2]]);
    seam([[side*79,-18.63],[side*58,-18.63],[side*55.83,-17.76],[side*53.6,-10.23]]);
    ao(side*49,29.44,31.7,31.9);
    ao(side*18.5,43.2,4.72,10.1);
    ao(side*17,10.8,4.65,9);
    ao(side*41,-2.45,9.05,4.72);
    lettering(ctx,side===1?'T1':'T4',side*29.65,2.35,4.83,2.77);
    lettering(ctx,side===1?'T2':'T3',side*17.51,2.04,4.83,2.71);
    lettering(ctx,side===1?'T6':'T5',side*18.07,-31.56,4.54,2.53);
    lettering(ctx,side===1?'RS':'LS',side*78.72,-55.61,4.83,2.86);
    lettering(ctx,side===1?'S2':'S1',side*29.71,-77.97,4.51,2.59);
  }
  for (const {pos} of DIAL_SPECS) ao(pos[0]/MM,pos[1]/MM-1.5,8.6,8.45);
  for (const sw of SWITCH_SPECS) {
    if (sw.shoulder) continue;
    const x = sw.labelPos[0]/MM, y = sw.labelPos[1]/MM;
    ao(sw.pos[0]/MM,sw.pos[1]/MM-0.48,7.27,7.36);
    lettering(ctx,sw.id,x,-y,4.46,2.79);
    for(const sign of [-1,1]){
      ctx.fillStyle=ink;
      ctx.beginPath();ctx.moveTo(x-1.44,-y+4.8);
      ctx.lineTo(x,-y+4.8+sign*2.66);ctx.lineTo(x+1.44,-y+4.8);ctx.closePath();ctx.fill();
    }
    path([[x-1.9,y-4.8],[x+1.9,y-4.8]],'#332d32',0.46);
  }
  // Printed reveal along the lower keys and moulded indicator arrows.
  for (const y of [-25,-36,-47,-58]) {
    const a = y === -47 || y === -58 ? 1 : -1;
    ao(-65,y-0.7,9.5,2.75);
    path([[-59,y+1.28*a],[-61.6,y+4.5*a]],'#100d13cf',0.96);
    path([[-58.6,y+1.28*a],[-61.2,y+4.5*a]],'#85808096',0.31);
  }
  for (let i=0;i<6;i++) {
    const x=SIX_POS_X[i]/MM;
    ao(x,60.79,5.09,2.85);
    lettering(ctx,String(i+1),x, -58.27, 1.9,2.33);
  }
  ctx.save();
  ctx.translate(0,-RADIOMASTER_LOGO_Y / MM);
  ctx.transform(1,0,-0.34,1,0,0);
  ctx.font='900 96px Arial, sans-serif';ctx.textAlign='center';
  ctx.textBaseline='alphabetic';ctx.lineJoin='round';
  const word='RADIOMASTER';
  ctx.scale(51/ctx.measureText(word).width,4.06/69);
  ctx.strokeStyle='#221c228f';ctx.lineWidth=25;ctx.strokeText(word,0,35);
  ctx.strokeStyle='#fbf8f2';ctx.lineWidth=11;ctx.strokeText(word,0,35);
  ctx.fillStyle='#313033';ctx.fillText(word,0,35);
  ctx.restore();
  waves(ctx,-9.7,-71.52,5.75,ink);
}

function createSpeakerGrilleTextures(anisotropy: number): {
  map: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
} {
  const W = 512;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  // Dark gunmetal stamped mesh background with contrast so perforations pop around TX16S
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#686565');
  bg.addColorStop(0.5, '#494548');
  bg.addColorStop(1, '#343334');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const [nCanvas, nCtx] = makeCanvas(W, H);
  nCtx.fillStyle = 'rgb(128,128,255)';
  nCtx.fillRect(0, 0, W, H);

  // Staggered honeycomb micro-perforations across the entire grille (matches ref-2.jpg & back-4.jpg)
  const stepX = 21;
  const stepY = 18;
  const holeR = 7.21;
  for (let row = 0; row * stepY < H + stepY; row++) {
    const offset = (row % 2) * (stepX * 0.5);
    const cy = row * stepY + 7;
    for (let x = offset; x < W + stepX; x += stepX) {
      // Subtle metallic lower bevel catchlight on mesh edge
      ctx.fillStyle = 'rgba(130, 140, 158, 0.35)';
      ctx.beginPath();
      ctx.arc(x, cy + 0.9, holeR + 0.4, 0, Math.PI * 2);
      ctx.fill();

      // Deep acoustic dark hole
      ctx.fillStyle = '#030406';
      ctx.beginPath();
      ctx.arc(x, cy, holeR, 0, Math.PI * 2);
      ctx.fill();

      // Embossed dimple normal gradient for realistic specular catch on grille lattice
      const nGrad = nCtx.createRadialGradient(x, cy - 1.2, 0.5, x, cy, holeR + 1.5);
      nGrad.addColorStop(0, 'rgb(128,128,255)');
      nGrad.addColorStop(0.7, 'rgb(128,165,245)');
      nGrad.addColorStop(1, 'rgb(128,128,255)');
      nCtx.fillStyle = nGrad;
      nCtx.beginPath();
      nCtx.arc(x, cy, holeR + 1.5, 0, Math.PI * 2);
      nCtx.fill();
    }
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.needsUpdate = true;

  const normal = new THREE.CanvasTexture(nCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.anisotropy = anisotropy;
  normal.needsUpdate = true;
  return { map, normal };
}

function createContactShadowTexture(anisotropy: number): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  // Outer soft ambient studio falloff (fades cleanly to zero well inside all 4 edges)
  ctx.save();
  ctx.translate(W * 0.5, H * 0.5);
  ctx.scale(1, 0.5);
  const outer = ctx.createRadialGradient(0, 0, W * 0.08, 0, 0, W * 0.46);
  outer.addColorStop(0.0, 'rgba(18, 22, 30, 0.28)');
  outer.addColorStop(0.35, 'rgba(18, 22, 30, 0.16)');
  outer.addColorStop(0.68, 'rgba(18, 22, 30, 0.05)');
  outer.addColorStop(1.0, 'rgba(18, 22, 30, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, W * 0.46, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Tight grounded contact core directly under the stand bar & two rubber feet
  ctx.save();
  ctx.translate(W * 0.5, H * 0.5);
  ctx.scale(1, 0.34);
  const core = ctx.createRadialGradient(0, 0, W * 0.06, 0, 0, W * 0.30);
  core.addColorStop(0.0, 'rgba(12, 15, 22, 0.34)');
  core.addColorStop(0.55, 'rgba(12, 15, 22, 0.16)');
  core.addColorStop(1.0, 'rgba(12, 15, 22, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, W * 0.30, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  for (const fx of [W * 0.36, W * 0.64]) {
    ctx.save();
    ctx.translate(fx, H * 0.5);
    ctx.scale(1, 0.42);
    const footGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 56);
    footGrad.addColorStop(0.0, 'rgba(10, 13, 20, 0.22)');
    footGrad.addColorStop(0.55, 'rgba(10, 13, 20, 0.08)');
    footGrad.addColorStop(1.0, 'rgba(10, 13, 20, 0)');
    ctx.fillStyle = footGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}
