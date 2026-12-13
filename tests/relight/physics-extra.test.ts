import { describe, expect, it } from 'vitest';
import { falloff, projection, shadowPolygon, stretchFor } from '../../src/scripts/relight/physics';

describe('relight lighting math', () => {
  it('stretchFor keeps area (sx·sy = 1) and aligns with velocity', () => {
    const s = stretchFor({ x: 1000, y: 0 });
    expect(s.sx * s.sy).toBeCloseTo(1, 5);
    expect(s.sx).toBeGreaterThan(1);
    expect(s.sy).toBeLessThan(1);
    expect(s.angle).toBeCloseTo(0, 5);
    expect(stretchFor({ x: 0, y: 0 }).sx).toBeCloseTo(1, 5);
  });

  it('falloff is 1 at the centre, 0 at the radius, and monotonic', () => {
    expect(falloff(0, 100)).toBeCloseTo(1, 5);
    expect(falloff(100, 100)).toBe(0);
    expect(falloff(200, 100)).toBe(0);
    let prev = 1;
    for (let d = 0; d <= 100; d += 5) {
      const v = falloff(d, 100);
      expect(v).toBeLessThanOrEqual(prev + 1e-9);
      prev = v;
    }
  });

  it('projection grows with occluder height and shrinks with light height', () => {
    expect(projection(40, 160)).toBeCloseTo(40 / 120, 5);
    expect(projection(6, 160)).toBeLessThan(projection(40, 160));
    expect(projection(40, 80)).toBeGreaterThan(projection(40, 160));
  });

  it('shadowPolygon is null when the light is inside the rect', () => {
    const r = { x: 100, y: 100, w: 200, h: 120 };
    expect(shadowPolygon({ x: 150, y: 140 }, r, 1)).toBeNull();
  });

  it('shadowPolygon extrudes away from the light and covers the rect', () => {
    const r = { x: 200, y: 100, w: 100, h: 80 };
    // Light to the left: every extruded vertex should sit at or right of the rect.
    const left = shadowPolygon({ x: 50, y: 140 }, r, 1.5);
    expect(left).not.toBeNull();
    for (const p of left!) expect(p.x).toBeGreaterThanOrEqual(r.x - 0.01);
    // Light above: extruded vertices sit at or below the rect top.
    const above = shadowPolygon({ x: 250, y: 20 }, r, 1);
    expect(above).not.toBeNull();
    for (const p of above!) expect(p.y).toBeGreaterThanOrEqual(r.y - 0.01);
  });
});
