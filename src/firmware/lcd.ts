import { LCD_FRAME_EVENT } from '../lcd-event.ts';
import { LCD_HEIGHT, LCD_WIDTH } from './tx16s.ts';

const PIXEL_COUNT = LCD_WIDTH * LCD_HEIGHT;

const RGB565_TO_RGBA = (() => {
  const lut = new Uint32Array(65536);
  for (let c = 0; c < 65536; c++) {
    const r5 = (c >> 11) & 0x1f;
    const g6 = (c >> 5) & 0x3f;
    const b5 = c & 0x1f;
    const r = (r5 << 3) | (r5 >> 2);
    const g = (g6 << 2) | (g6 >> 4);
    const b = (b5 << 3) | (b5 >> 2);
    lut[c] = (0xff << 24) | (b << 16) | (g << 8) | r;
  }
  return lut;
})();

/** Renders 480x272 little-endian RGB565 framebuffers onto the 2D LCD canvas. */
export class LcdCanvas {
  #canvas: HTMLCanvasElement;
  #ctx: CanvasRenderingContext2D;
  #imageData: ImageData;
  #rgba32: Uint32Array;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not obtain 2D canvas context for EdgeTX LCD.');
    this.#canvas = canvas;
    this.#ctx = ctx;
    this.#imageData = ctx.createImageData(LCD_WIDTH, LCD_HEIGHT);
    this.#rgba32 = new Uint32Array(this.#imageData.data.buffer);
  }

  draw(pixels: ArrayBuffer): void {
    if (pixels.byteLength < PIXEL_COUNT * 2) return;
    const src = new Uint16Array(pixels);
    const dst = this.#rgba32;
    for (let i = 0; i < PIXEL_COUNT; i++) {
      dst[i] = RGB565_TO_RGBA[src[i]!]!;
    }
    this.#ctx.putImageData(this.#imageData, 0, 0);
    this.#canvas.dispatchEvent?.(new Event(LCD_FRAME_EVENT));
  }
}
