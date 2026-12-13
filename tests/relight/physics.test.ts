import { describe, expect, it } from 'vitest';
import { Rope, STEP, Spring, clampMagnitude, releaseVelocity, solveLaunch } from '../../src/scripts/relight/physics';

describe('relight physics', () => {
  it('solveLaunch lands the projectile on target', () => {
    const from = { x: 100, y: 400 };
    const to = { x: 700, y: 300 };
    const g = 2600;
    const T = 0.6;
    const v = solveLaunch(from, to, g, T);
    const p = { ...from };
    const vel = { ...v };
    for (let t = 0; t < T - 1e-9; t += STEP) {
      vel.y += g * STEP;
      p.x += vel.x * STEP;
      p.y += vel.y * STEP;
    }
    expect(Math.abs(p.x - to.x)).toBeLessThan(2);
    expect(Math.abs(p.y - to.y)).toBeLessThan(8);
  });

  it('spring overshoots slightly, then settles on target', () => {
    const s = new Spring(0, 170, 17);
    s.target = 1;
    let peak = 0;
    for (let i = 0; i < 240 * 2; i++) {
      s.step(STEP);
      peak = Math.max(peak, s.value);
    }
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.1);
    expect(s.settled).toBe(true);
  });

  it('release velocity reads the recent flick, not the whole drag', () => {
    const samples = [
      { x: 0, y: 0, t: 0 },
      { x: 1, y: 0, t: 200 },
      { x: 21, y: 0, t: 220 },
      { x: 41, y: 0, t: 240 },
    ];
    expect(releaseVelocity(samples).x).toBeCloseTo(1000, -1);
    expect(clampMagnitude({ x: 3000, y: 4000 }, 1000)).toEqual({ x: 600, y: 800 });
  });

  it('rope stretches under a pull and splits in two', () => {
    const rope = new Rope({ x: 0, y: 0 }, 12, 7);
    for (let i = 0; i < 240; i++) rope.step(STEP, 1600);
    expect(rope.tension()).toBeLessThanOrEqual(1.05);

    rope.pinEnd = { x: 0, y: rope.restLength * 2.5 };
    for (let i = 0; i < 60; i++) rope.step(STEP, 1600);
    expect(rope.tension()).toBeGreaterThan(2.4);

    const [head, tail] = rope.split();
    expect(head.pinStart).not.toBeNull();
    expect(head.pinEnd).toBeNull();
    expect(tail.pinStart).toBeNull();
    expect(head.points.length + tail.points.length).toBe(rope.points.length + 1);
  });
});
