// Tiny hand-rolled physics for the /lab/relight hero: damped springs, a
// ballistic launch solver, and an elastic verlet rope. No dependencies, no
// allocation in the hot path.

export interface Vec {
  x: number;
  y: number;
}

/** Fixed-step integration keeps springs stable when a frame stalls. */
export const STEP = 1 / 240;

export class Spring {
  value: number;
  target: number;
  velocity = 0;

  constructor(value: number, public stiffness = 170, public damping = 18) {
    this.value = value;
    this.target = value;
  }

  step(dt: number): void {
    const a = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
    this.velocity += a * dt;
    this.value += this.velocity * dt;
  }

  set(value: number): void {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  get settled(): boolean {
    return Math.abs(this.velocity) < 0.01 && Math.abs(this.value - this.target) < 0.01;
  }
}

/** Two springs that share tuning, for points on screen. */
export class Spring2D {
  x: Spring;
  y: Spring;

  constructor(p: Vec, stiffness = 170, damping = 18) {
    this.x = new Spring(p.x, stiffness, damping);
    this.y = new Spring(p.y, stiffness, damping);
  }

  tune(stiffness: number, damping: number): void {
    this.x.stiffness = this.y.stiffness = stiffness;
    this.x.damping = this.y.damping = damping;
  }

  setTarget(p: Vec): void {
    this.x.target = p.x;
    this.y.target = p.y;
  }

  set(p: Vec, velocity: Vec = { x: 0, y: 0 }): void {
    this.x.set(p.x);
    this.y.set(p.y);
    this.x.velocity = velocity.x;
    this.y.velocity = velocity.y;
  }

  step(dt: number): void {
    this.x.step(dt);
    this.y.step(dt);
  }
}

/**
 * Initial velocity that carries a projectile from `from` to `to` in `time`
 * seconds under downward gravity `g` (px/s²).
 */
export function solveLaunch(from: Vec, to: Vec, g: number, time: number): Vec {
  return {
    x: (to.x - from.x) / time,
    y: (to.y - from.y - 0.5 * g * time * time) / time,
  };
}

/** Velocity estimate from recent pointer samples (px/s). */
export function releaseVelocity(samples: { x: number; y: number; t: number }[], windowMs = 80): Vec {
  if (samples.length < 2) return { x: 0, y: 0 };
  const last = samples[samples.length - 1];
  let first = samples[samples.length - 2];
  for (let i = samples.length - 2; i >= 0; i--) {
    if (last.t - samples[i].t > windowMs) break;
    first = samples[i];
  }
  const dt = (last.t - first.t) / 1000;
  if (dt <= 0) return { x: 0, y: 0 };
  return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
}

export function clampMagnitude(v: Vec, max: number): Vec {
  const m = Math.hypot(v.x, v.y);
  if (m <= max || m === 0) return v;
  return { x: (v.x / m) * max, y: (v.y / m) * max };
}

/**
 * Squash & stretch along the direction of travel. Area is preserved
 * (sx * sy = 1) so a fast orb reads as stretched, not inflated.
 */
export function stretchFor(v: Vec, speedForMax = 3200, max = 0.55): { angle: number; sx: number; sy: number } {
  const speed = Math.hypot(v.x, v.y);
  const s = 1 + Math.min(max, (speed / speedForMax) * max);
  return { angle: Math.atan2(v.y, v.x), sx: s, sy: 1 / s };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How far a shadow reaches, as a multiple of the light-to-edge distance, for
 * an element floating `z` px above the page under a light `lightZ` px above it
 * (similar triangles). Flat UI casts short offsets; a raised card casts long ones.
 */
export function projection(z: number, lightZ: number): number {
  return z / Math.max(8, lightZ - z);
}

/**
 * Shadow of an axis-aligned rect lit by a point light: the rect's back-facing
 * edge chain plus that chain's two ends projected away from the light by
 * factor `k` (see `projection`). The polygon covers the rect itself, so the
 * renderer re-lights the occluder's own face afterwards. Null when the light
 * is inside the rect.
 */
export function shadowPolygon(light: Vec, r: Rect, k: number): Vec[] | null {
  if (light.x >= r.x && light.x <= r.x + r.w && light.y >= r.y && light.y <= r.y + r.h) return null;
  const c: Vec[] = [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  const n: Vec[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];
  const back = c.map((a, i) => {
    const b = c[(i + 1) % 4];
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    return n[i].x * (light.x - mx) + n[i].y * (light.y - my) < 0;
  });
  let start = back.findIndex((isBack, i) => isBack && !back[(i + 3) % 4]);
  if (start < 0) return null;
  const chain: Vec[] = [c[start]];
  let i = start;
  while (back[i]) {
    i = (i + 1) % 4;
    chain.push(c[i]);
    if (i === start) break;
  }
  const extrude = (p: Vec): Vec => ({ x: p.x + (p.x - light.x) * k, y: p.y + (p.y - light.y) * k });
  return [...chain, extrude(chain[chain.length - 1]), extrude(chain[0])];
}

/**
 * Light falloff: inverse-square-ish near the source, forced to zero at the
 * radius so overlapping lights never show a hard edge.
 */
export function falloff(d: number, radius: number): number {
  if (d >= radius) return 0;
  const t = d / radius;
  return (1 - t * t) / (1 + 8 * t * t);
}

interface RopePoint {
  x: number;
  y: number;
  px: number;
  py: number;
}

/**
 * Verlet rope. A soft constraint (stiffness < 1, few iterations) is what makes
 * it read as rubber rather than chain: it stretches under load and whips back.
 */
export class Rope {
  points: RopePoint[];
  pinStart: Vec | null;
  pinEnd: Vec | null = null;

  constructor(
    start: Vec,
    count: number,
    public segment: number,
    public stiffness = 0.55,
    public iterations = 6,
  ) {
    this.points = Array.from({ length: count }, (_, i) => ({
      x: start.x,
      y: start.y + i * segment,
      px: start.x,
      py: start.y + i * segment,
    }));
    this.pinStart = { ...start };
  }

  get restLength(): number {
    return this.segment * (this.points.length - 1);
  }

  get end(): RopePoint {
    return this.points[this.points.length - 1];
  }

  length(): number {
    let sum = 0;
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i - 1];
      const b = this.points[i];
      sum += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return sum;
  }

  /** Straight-line stretch from the first to the last point, over rest length. */
  tension(): number {
    const a = this.points[0];
    const b = this.end;
    return Math.hypot(b.x - a.x, b.y - a.y) / this.restLength;
  }

  step(dt: number, gravity: number, friction = 0.985): void {
    const g = gravity * dt * dt;
    for (const p of this.points) {
      const vx = (p.x - p.px) * friction;
      const vy = (p.y - p.py) * friction;
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + g;
    }
    for (let k = 0; k < this.iterations; k++) {
      this.pin();
      for (let i = 1; i < this.points.length; i++) {
        const a = this.points[i - 1];
        const b = this.points[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.0001;
        if (d <= this.segment) continue;
        const diff = ((d - this.segment) / d) * 0.5 * this.stiffness;
        a.x += dx * diff;
        a.y += dy * diff;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }
    }
    this.pin();
  }

  /** Split in two at the middle; each half keeps its points' momentum. */
  split(): [Rope, Rope] {
    const mid = Math.floor(this.points.length / 2);
    const head = Object.create(Rope.prototype) as Rope;
    const tail = Object.create(Rope.prototype) as Rope;
    Object.assign(head, this, { points: this.points.slice(0, mid + 1).map((p) => ({ ...p })), pinEnd: null });
    Object.assign(tail, this, {
      points: this.points.slice(mid).map((p) => ({ ...p })),
      pinStart: null,
      pinEnd: this.pinEnd ? { ...this.pinEnd } : null,
    });
    return [head, tail];
  }

  private pin(): void {
    if (this.pinStart) {
      const p = this.points[0];
      p.x = this.pinStart.x;
      p.y = this.pinStart.y;
    }
    if (this.pinEnd) {
      const p = this.end;
      p.x = this.pinEnd.x;
      p.y = this.pinEnd.y;
    }
  }
}
