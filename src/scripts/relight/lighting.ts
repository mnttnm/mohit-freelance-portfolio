import { falloff, projection, shadowPolygon, type Rect, type Vec } from './physics';

export interface PointLight {
  x: number;
  y: number;
  /** Height above the page, px. Lower lights cast longer shadows. */
  z: number;
  radius: number;
  rgb: [number, number, number];
  intensity: number;
  /** Occluder this light sits inside (it never shadows its own source). */
  inside?: Rect;
}

export interface Occluder extends Rect {
  /** Height above the page, px: a button sits low, a floating card high. */
  z: number;
  /** 0–1: how much light the occluder blocks. */
  opacity: number;
}

const FALLOFF_STOPS = 7;

/**
 * A light map rendered at a fraction of screen resolution and multiplied over
 * the page (mix-blend-mode: multiply). White = the page as designed; dark =
 * unlit; coloured = lit by coloured light. The low resolution is a feature:
 * bilinear upscaling softens shadow edges into penumbrae for free.
 */
export class Lightmap {
  private ctx: CanvasRenderingContext2D;
  private tmp: HTMLCanvasElement;
  private tctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  scale = 0.25;
  shadows = true;

  constructor(readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: true });
    this.tmp = document.createElement('canvas');
    const tctx = this.tmp.getContext('2d');
    if (!ctx || !tctx) throw new Error('relight: no 2d context');
    this.ctx = ctx;
    this.tctx = tctx;
  }

  resize(w: number, h: number, scale = this.scale): void {
    this.w = w;
    this.h = h;
    this.scale = scale;
    this.canvas.width = this.tmp.width = Math.max(1, Math.round(w * scale));
    this.canvas.height = this.tmp.height = Math.max(1, Math.round(h * scale));
  }

  render(ambient: [number, number, number], lights: PointLight[], occluders: Occluder[], flood: { x: number; y: number; r: number } | null): void {
    const { ctx, tctx, scale, tmp } = this;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = rgbCss(ambient, 1);
    ctx.fillRect(0, 0, this.w, this.h);

    for (const light of lights) {
      if (light.intensity <= 0.01 || light.radius <= 1) continue;
      const box = { x: light.x - light.radius, y: light.y - light.radius, w: light.radius * 2, h: light.radius * 2 };
      // Device-pixel window of this light, clipped to the canvas.
      const x0 = Math.max(0, Math.floor(box.x * scale) - 1);
      const y0 = Math.max(0, Math.floor(box.y * scale) - 1);
      const x1 = Math.min(tmp.width, Math.ceil((box.x + box.w) * scale) + 1);
      const y1 = Math.min(tmp.height, Math.ceil((box.y + box.h) * scale) + 1);
      if (x1 <= x0 || y1 <= y0) continue;

      tctx.setTransform(1, 0, 0, 1, 0, 0);
      tctx.globalCompositeOperation = 'source-over';
      tctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      tctx.setTransform(scale, 0, 0, scale, 0, 0);
      const g = this.gradient(light);
      tctx.fillStyle = g;
      tctx.fillRect(box.x, box.y, box.w, box.h);

      if (this.shadows) {
        const lit: Occluder[] = [];
        for (const o of occluders) {
          if (light.inside && overlaps(light.inside, o)) continue;
          if (!overlaps(box, o)) continue;
          const k = projection(o.z, light.z);
          const poly = shadowPolygon(light, o, k);
          if (!poly) continue;
          lit.push(o);
          const cx = o.x + o.w / 2;
          const cy = o.y + o.h / 2;
          const reach = Math.hypot(cx - light.x, cy - light.y) * k + Math.max(o.w, o.h) / 2;
          const d = Math.hypot(cx - light.x, cy - light.y) || 1;
          // Contact-dark at the occluder, softening toward the far edge.
          const sg = tctx.createLinearGradient(cx, cy, cx + ((cx - light.x) / d) * reach, cy + ((cy - light.y) / d) * reach);
          sg.addColorStop(0, `rgba(0,0,0,${0.9 * o.opacity})`);
          sg.addColorStop(1, `rgba(0,0,0,${0.35 * o.opacity})`);
          tctx.globalCompositeOperation = 'destination-out';
          tctx.fillStyle = sg;
          tctx.beginPath();
          tctx.moveTo(poly[0].x, poly[0].y);
          for (let i = 1; i < poly.length; i++) tctx.lineTo(poly[i].x, poly[i].y);
          tctx.closePath();
          tctx.fill();
        }
        // The polygon covers the occluder too; its lit face gets its light back.
        if (lit.length) {
          tctx.globalCompositeOperation = 'source-over';
          tctx.fillStyle = g;
          for (const o of lit) tctx.fillRect(o.x, o.y, o.w, o.h);
        }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(tmp, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }

    if (flood && flood.r > 0) {
      ctx.globalCompositeOperation = 'lighter';
      const edge = Math.min(260, flood.r);
      const g = ctx.createRadialGradient(flood.x, flood.y, Math.max(0, flood.r - edge), flood.x, flood.y, flood.r);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(flood.x, flood.y, flood.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Unshadowed light intensity at a point. Used for the key light and contrast. */
  static at(p: Vec, light: PointLight): number {
    return light.intensity * falloff(Math.hypot(p.x - light.x, p.y - light.y), light.radius);
  }

  private gradient(light: PointLight): CanvasGradient {
    const g = this.tctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, light.radius);
    for (let i = 0; i <= FALLOFF_STOPS; i++) {
      const t = i / FALLOFF_STOPS;
      const f = Math.min(1, light.intensity * falloff(t * light.radius, light.radius));
      g.addColorStop(t, rgbCss(light.rgb, f));
    }
    return g;
  }
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function rgbCss(c: [number, number, number], a: number): string {
  const k = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgba(${k(c[0])},${k(c[1])},${k(c[2])},${a})`;
}
