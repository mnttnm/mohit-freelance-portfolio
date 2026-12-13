import {
  Rope,
  Spring,
  Spring2D,
  STEP,
  clampMagnitude,
  releaseVelocity,
  solveLaunch,
  type Vec,
} from './physics';

export interface Light {
  name: string;
  /** Orb + room glow (canvas and CSS). */
  glow: string;
  /** Accent the relit product UI takes on. */
  ui: string;
}

// Orb colours are decorative art, not brand palette. Warm is the default and
// relights the product in the site's own accent.
export const LIGHTS: Light[] = [
  { name: 'Warm', glow: '#ffd08a', ui: 'var(--color-accent)' },
  { name: 'Mint', glow: '#8af0c0', ui: '#1f7a52' },
  { name: 'Coral', glow: '#ffa184', ui: '#bf4a2a' },
  { name: 'Sky', glow: '#98c8ff', ui: '#2b66c4' },
];

const DIM_CONVERSION = 0.8;
const LIT_CONVERSION = 4.6;

const ORB_R = 15;
const BASE_GRAVITY = 2600;
const SNAP_TENSION = 2.4;
const ROPE_POINTS = 12;
const ROPE_SEGMENT = 7;

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---------------------------------------------------------------------------
// Scene: the DOM half. Owns the lit/dim state of the page (classes, delays,
// tint, metric, announcements). Shared by the physics and reduced-motion modes.
// ---------------------------------------------------------------------------

class Scene {
  readonly hero: HTMLElement;
  readonly orbBtn: HTMLButtonElement;
  readonly cordBtn: HTMLButtonElement;
  readonly slot: HTMLElement;
  readonly rig: HTMLElement;
  readonly product: HTMLElement;
  readonly litRoom: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  private readonly conv: HTMLElement | null;
  private readonly live: HTMLElement | null;
  private readonly lights: HTMLElement[];
  readonly swatches: HTMLButtonElement[];

  lit = false;
  color = 0;
  private countRaf = 0;

  constructor(hero: HTMLElement) {
    const q = <T extends Element>(sel: string) => {
      const el = hero.querySelector<T>(sel);
      if (!el) throw new Error(`relight: missing ${sel}`);
      return el;
    };
    this.hero = hero;
    this.orbBtn = q('[data-rl-orb]');
    this.cordBtn = q('[data-rl-cord]');
    this.slot = q('[data-rl-slot]');
    this.rig = q('[data-rl-rig]');
    this.product = q('[data-rl-product]');
    this.litRoom = q('[data-rl-room-lit]');
    this.canvas = q('[data-rl-canvas]');
    this.conv = hero.querySelector('[data-rl-conv]');
    this.live = hero.querySelector('[data-rl-live]');
    this.lights = [...hero.querySelectorAll<HTMLElement>('[data-rl-light]')];
    this.swatches = [...hero.querySelectorAll<HTMLButtonElement>('[data-rl-swatch]')];
    this.applyColor(0);
  }

  heroRect(): DOMRect {
    return this.hero.getBoundingClientRect();
  }

  /** Element box in hero coordinates. */
  box(el: Element, hero = this.heroRect()): Box {
    const r = el.getBoundingClientRect();
    return { x: r.left - hero.left, y: r.top - hero.top, w: r.width, h: r.height };
  }

  applyColor(i: number): void {
    this.color = i;
    const light = LIGHTS[i];
    this.hero.style.setProperty('--rl-tint', light.glow);
    this.hero.style.setProperty('--rl-ui', light.ui);
    this.swatches.forEach((s, k) => s.setAttribute('aria-pressed', String(k === i)));
  }

  /**
   * Flip the page between dim and lit. `origin` (hero coords) staggers each
   * text element by its distance from the light so the wave reads as light
   * travelling, not a global fade.
   */
  setLit(on: boolean, origin: Vec | null, instant = false): void {
    this.lit = on;
    const hero = this.heroRect();
    const product = this.box(this.slot, hero);
    const pc = { x: product.x + product.w / 2, y: product.y + product.h / 2 };

    if (origin && !instant) {
      const centers = this.lights.map((el) => {
        const b = this.box(el, hero);
        return Math.hypot(b.x + b.w / 2 - origin.x, b.y + b.h / 2 - origin.y);
      });
      const far = Math.max(1, ...centers);
      this.lights.forEach((el, i) => {
        const delay = on ? centers[i] / 1.5 : ((far - centers[i]) / far) * 260;
        el.style.setProperty('--rl-delay', `${Math.min(delay, 700).toFixed(0)}ms`);
      });
    } else {
      this.lights.forEach((el) => el.style.setProperty('--rl-delay', '0ms'));
    }

    // Lit text casts a faint shadow away from the product (the light source).
    const copy = this.lights[0] ? this.box(this.lights[0], hero) : product;
    const dx = copy.x + copy.w / 2 - pc.x;
    const dy = copy.y + copy.h / 2 - pc.y;
    const d = Math.hypot(dx, dy) || 1;
    this.hero.style.setProperty('--rl-sx', `${((dx / d) * 6).toFixed(1)}px`);
    this.hero.style.setProperty('--rl-sy', `${((dy / d) * 6 + 2).toFixed(1)}px`);
    this.hero.style.setProperty('--rl-px', `${pc.x.toFixed(0)}px`);
    this.hero.style.setProperty('--rl-py', `${pc.y.toFixed(0)}px`);

    this.hero.classList.toggle('is-lit', on);
    this.hero.classList.toggle('is-instant', instant);
    this.countTo(on ? LIT_CONVERSION : DIM_CONVERSION, instant ? 0 : on ? 1100 : 450);
    this.announce(
      on
        ? `Light on. The product is polished: aligned, fast, conversion up to ${LIT_CONVERSION}%.`
        : `Light off. The product is dim again: conversion ${DIM_CONVERSION}%.`,
    );
  }

  private countTo(target: number, ms: number): void {
    if (!this.conv) return;
    cancelAnimationFrame(this.countRaf);
    const el = this.conv;
    const from = parseFloat(el.textContent || '0') || DIM_CONVERSION;
    if (ms === 0) {
      el.textContent = `${target.toFixed(1)}%`;
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      el.textContent = `${(from + (target - from) * easeOutCubic(t)).toFixed(1)}%`;
      if (t < 1) this.countRaf = requestAnimationFrame(tick);
    };
    this.countRaf = requestAnimationFrame(tick);
  }

  announce(text: string): void {
    if (this.live) this.live.textContent = text;
  }
}

interface Mode {
  destroy(): void;
}

// ---------------------------------------------------------------------------
// Reduced motion: a static before/after with tap-to-toggle. No canvas, no
// travel, no springs — the CSS crossfades are cut to near-instant.
// ---------------------------------------------------------------------------

class StaticMode implements Mode {
  private ac = new AbortController();

  constructor(private scene: Scene) {
    const { hero, orbBtn, cordBtn, product } = scene;
    const signal = this.ac.signal;
    hero.classList.add('is-static');
    this.sync();

    const toggle = () => {
      scene.setLit(!scene.lit, null, true);
      this.sync();
    };
    orbBtn.addEventListener('click', toggle, { signal });
    cordBtn.addEventListener('click', toggle, { signal });
    product.addEventListener('click', toggle, { signal });
    scene.swatches.forEach((s, i) => s.addEventListener('click', () => scene.applyColor(i), { signal }));
  }

  private sync(): void {
    const { orbBtn, cordBtn, lit } = this.scene;
    orbBtn.setAttribute('aria-label', lit ? 'Turn the light off' : 'Turn the light on');
    orbBtn.setAttribute('aria-pressed', String(lit));
    cordBtn.tabIndex = -1;
  }

  destroy(): void {
    this.ac.abort();
    this.scene.hero.classList.remove('is-static');
    this.scene.orbBtn.removeAttribute('aria-pressed');
  }
}

// ---------------------------------------------------------------------------
// Motion mode: the toy. Canvas draws the orb, trail, sparks and the cord;
// springs drive the product rig and the light reveal.
// ---------------------------------------------------------------------------

type State = 'idle' | 'dragging' | 'flying' | 'fizzle' | 'returning' | 'lit' | 'pulling';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: number;
  drag: number;
}

interface Effect {
  kind: 'flash' | 'ring';
  x: number;
  y: number;
  age: number;
  dur: number;
  size: number;
  color: number;
}

interface Sample {
  x: number;
  y: number;
  t: number;
}

class MotionMode implements Mode {
  private ac = new AbortController();
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private w = 0;
  private h = 0;
  private gravity = BASE_GRAVITY;

  private state: State = 'idle';
  private orb = new Spring2D({ x: 0, y: 0 }, 90, 12);
  private pos: Vec = { x: 0, y: 0 };
  private vel: Vec = { x: 0, y: 0 };
  private scale = new Spring(0, 260, 13);
  private alpha = 1;
  private clock = 0;
  private flightT = 0;
  private bounces = 0;

  private trail: Sample[] = [];
  private particles: Particle[] = [];
  private fx: Effect[] = [];
  private sparkleAcc = 0;

  private reveal = new Spring(0, 55, 13);
  private revealCenter: Vec = { x: 0, y: 0 };
  private lastReveal = -1;
  private rig = {
    x: new Spring(0, 240, 14),
    y: new Spring(0, 240, 14),
    r: new Spring(0, 240, 12),
    s: new Spring(1, 340, 13),
  };
  private lastRig = '';

  private rope: Rope | null = null;
  private ropeAlpha = new Spring(0, 120, 20);
  private ropeBits: { rope: Rope; life: number }[] = [];

  private anchor: Vec = { x: 0, y: 0 };
  private product: Box = { x: 0, y: 0, w: 0, h: 0 };
  private cord: Vec = { x: 0, y: 0 };

  private heroRect: DOMRect;
  private pointer: Vec = { x: 0, y: 0 };
  private samples: Sample[] = [];
  private down: Sample | null = null;
  private moved = false;
  private suppressClick = false;
  private autoPull: { from: Vec; t: number } | null = null;

  private hasLit = false;
  private hasPulled = false;
  private stateSince = 0;

  private sprites: { orb: HTMLCanvasElement; dot: HTMLCanvasElement }[];
  private raf = 0;
  private last = 0;
  private acc = 0;
  private onScreen = true;

  constructor(private scene: Scene) {
    const ctx = scene.canvas.getContext('2d');
    if (!ctx) throw new Error('relight: no 2d context');
    this.ctx = ctx;
    this.heroRect = scene.heroRect();
    this.sprites = LIGHTS.map((l) => ({ orb: makeSprite(l.glow, 128, 0.22), dot: makeSprite(l.glow, 32, 0.12) }));
    scene.hero.classList.add('is-engine');

    this.measure();
    this.orb.set(this.anchor);
    this.pos = { ...this.anchor };
    this.scale.target = 1;
    if (scene.lit) this.enterLitSilently();

    this.bind();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.ac.abort();
    cancelAnimationFrame(this.raf);
    const { hero } = this.scene;
    hero.classList.remove('is-engine', 'is-dragging', 'is-pulling', 'hint-throw', 'hint-pull');
    this.scene.rig.style.transform = '';
    this.ctx.clearRect(0, 0, this.scene.canvas.width, this.scene.canvas.height);
  }

  // ---- setup --------------------------------------------------------------

  private bind(): void {
    const { hero, orbBtn, cordBtn, product, swatches } = this.scene;
    const signal = this.ac.signal;

    const ro = new ResizeObserver(() => this.measure());
    ro.observe(hero);
    signal.addEventListener('abort', () => ro.disconnect());
    window.addEventListener('scroll', () => (this.heroRect = this.scene.heroRect()), { passive: true, signal });
    document.fonts?.ready.then(() => !signal.aborted && this.measure());

    const io = new IntersectionObserver(([entry]) => {
      this.onScreen = entry.isIntersecting;
      if (this.onScreen) this.wake();
    });
    io.observe(hero);
    signal.addEventListener('abort', () => io.disconnect());
    document.addEventListener('visibilitychange', () => !document.hidden && this.wake(), { signal });

    orbBtn.addEventListener('pointerdown', (e) => this.onOrbDown(e), { signal });
    orbBtn.addEventListener('click', () => this.onOrbClick(), { signal });
    cordBtn.addEventListener('pointerdown', (e) => this.onPullDown(e, cordBtn), { signal });
    cordBtn.addEventListener('click', () => this.onCordClick(), { signal });
    product.addEventListener('pointerdown', (e) => this.scene.lit && this.onPullDown(e, product), { signal });

    for (const el of [orbBtn, cordBtn, product]) {
      el.addEventListener('pointermove', (e) => this.onMove(e), { signal });
      el.addEventListener('pointerup', (e) => this.onUp(e), { signal });
      el.addEventListener('pointercancel', (e) => this.onUp(e), { signal });
    }

    swatches.forEach((s, i) =>
      s.addEventListener(
        'click',
        () => {
          this.scene.applyColor(i);
          const at = this.scene.lit ? { x: this.product.x + this.product.w / 2, y: this.product.y + this.product.h / 2 } : this.pos;
          this.burst(at, this.scene.lit ? 26 : 14, this.scene.lit ? 520 : 220, i);
        },
        { signal },
      ),
    );
  }

  private measure(): void {
    const { hero, canvas, orbBtn, slot } = this.scene;
    this.heroRect = this.scene.heroRect();
    this.w = hero.clientWidth;
    this.h = hero.clientHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(this.w * this.dpr);
    canvas.height = Math.round(this.h * this.dpr);
    this.gravity = BASE_GRAVITY * Math.min(1.2, Math.max(0.75, this.h / 800));

    const ob = this.scene.box(orbBtn, this.heroRect);
    this.anchor = { x: ob.x + ob.w / 2, y: ob.y + ob.h / 2 };
    this.product = this.scene.box(slot, this.heroRect);
    this.cord = { x: this.product.x + this.product.w * 0.78, y: this.product.y + this.product.h - 2 };
    if (this.rope) this.rope.pinStart = { ...this.cord };
    if (this.scene.lit) this.reveal.target = this.coverRadius(this.revealCenter);
  }

  private wake(): void {
    if (this.raf) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private local(e: PointerEvent): Vec {
    return { x: e.clientX - this.heroRect.left, y: e.clientY - this.heroRect.top };
  }

  private coverRadius(c: Vec): number {
    const dx = Math.max(c.x, this.w - c.x);
    const dy = Math.max(c.y, this.h - c.y);
    return Math.hypot(dx, dy) + 160;
  }

  private setState(s: State): void {
    this.state = s;
    this.stateSince = this.clock;
    const { hero } = this.scene;
    hero.classList.toggle('is-dragging', s === 'dragging');
    hero.classList.toggle('is-pulling', s === 'pulling');
    hero.classList.toggle('is-orb-away', s === 'flying' || s === 'fizzle' || s === 'dragging');
    if (s !== 'idle') hero.classList.remove('hint-throw');
    if (s !== 'lit') hero.classList.remove('hint-pull');
  }

  // ---- input --------------------------------------------------------------

  private onOrbDown(e: PointerEvent): void {
    if (!(this.state === 'idle' || this.state === 'returning')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    this.heroRect = this.scene.heroRect();
    this.scene.orbBtn.setPointerCapture(e.pointerId);
    this.pointer = this.local(e);
    this.down = { ...this.pointer, t: performance.now() };
    this.samples = [this.down];
    this.moved = false;
    this.orb.tune(1100, 62);
    this.setState('dragging');
    this.scale.target = 1.25;
  }

  private onPullDown(e: PointerEvent, el: HTMLElement): void {
    if (this.state !== 'lit' || e.button !== 0 || !this.rope) return;
    e.preventDefault();
    this.heroRect = this.scene.heroRect();
    el.setPointerCapture(e.pointerId);
    this.pointer = this.local(e);
    this.down = { ...this.pointer, t: performance.now() };
    this.moved = false;
    this.rope.pinEnd = { x: this.rope.end.x, y: this.rope.end.y };
    this.hasPulled = true;
    this.setState('pulling');
  }

  private onMove(e: PointerEvent): void {
    if (!this.down) return;
    this.pointer = this.local(e);
    const now = performance.now();
    this.samples.push({ ...this.pointer, t: now });
    if (this.samples.length > 12) this.samples.shift();
    if (Math.hypot(this.pointer.x - this.down.x, this.pointer.y - this.down.y) > 6) this.moved = true;
  }

  private onUp(e: PointerEvent): void {
    if (!this.down) return;
    this.onMove(e);
    const wasDrag = this.moved;
    this.down = null;
    // A drag ends in a click on the same button; a tap should fall through to
    // the click handler, which is also the keyboard path.
    this.suppressClick = wasDrag;
    // If the release lands off the button no click follows; don't eat the next one.
    setTimeout(() => (this.suppressClick = false), 0);

    if (this.state === 'dragging') {
      this.scale.target = 1;
      if (!wasDrag) {
        this.orb.tune(90, 12);
        this.setState('returning');
        return;
      }
      const v = clampMagnitude(releaseVelocity(this.samples), 4200);
      if (this.inside(this.pos, 0)) return this.impact();
      if (Math.hypot(v.x, v.y) < 300) {
        this.orb.tune(90, 12);
        this.setState('returning');
        return;
      }
      this.launch(v);
    } else if (this.state === 'pulling') {
      if (!wasDrag) {
        if (this.rope) this.rope.pinEnd = null;
        this.setState('lit');
        this.wiggle();
        return;
      }
      this.releasePull();
    }
  }

  private onOrbClick(): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (!(this.state === 'idle' || this.state === 'returning')) return;
    const to = { x: this.product.x + this.product.w * 0.5, y: this.product.y + this.product.h * 0.45 };
    const d = Math.hypot(to.x - this.pos.x, to.y - this.pos.y);
    const time = Math.min(0.8, Math.max(0.42, d / 1300));
    this.launch(solveLaunch(this.pos, to, this.gravity, time));
  }

  private onCordClick(): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (this.state !== 'lit' || !this.rope) return;
    // Keyboard / tap: play the pull for them.
    this.hasPulled = true;
    this.autoPull = { from: { x: this.rope.end.x, y: this.rope.end.y }, t: 0 };
    this.rope.pinEnd = { ...this.autoPull.from };
    this.setState('pulling');
  }

  private launch(v: Vec): void {
    this.vel = { ...v };
    this.flightT = 0;
    this.bounces = 0;
    this.setState('flying');
  }

  private inside(p: Vec, pad: number): boolean {
    const b = this.product;
    return p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > b.y - pad && p.y < b.y + b.h + pad;
  }

  // ---- events -------------------------------------------------------------

  private impact(): void {
    const at = { ...this.pos };
    const c = this.scene.color;
    this.setState('lit');
    this.hasLit = true;
    this.fx.push({ kind: 'flash', x: at.x, y: at.y, age: 0, dur: 0.55, size: Math.max(this.w, this.h) * 0.7, color: c });
    this.fx.push({ kind: 'ring', x: at.x, y: at.y, age: 0, dur: 0.7, size: 320, color: c });
    this.burst(at, 64, 900, c);

    this.revealCenter = at;
    this.reveal.set(0);
    this.reveal.target = this.coverRadius(at);
    this.reveal.stiffness = 55;
    this.reveal.damping = 13;

    // Momentum carries into the product: it gets knocked, then settles.
    this.rig.x.velocity += this.vel.x * 0.06;
    this.rig.y.velocity += this.vel.y * 0.06;
    this.rig.r.velocity += this.vel.x * 0.004;
    this.rig.s.value = 0.955;
    this.rig.s.velocity = -0.4;

    this.rope = new Rope(this.cord, ROPE_POINTS, ROPE_SEGMENT);
    this.ropeAlpha.set(0);
    this.ropeAlpha.target = 1;

    const focusOrb = document.activeElement === this.scene.orbBtn;
    this.scene.setLit(true, at);
    this.syncButtons();
    if (focusOrb) this.scene.cordBtn.focus({ preventScroll: true });
  }

  private enterLitSilently(): void {
    this.state = 'lit';
    this.revealCenter = { x: this.product.x + this.product.w / 2, y: this.product.y + this.product.h / 2 };
    this.reveal.set(this.coverRadius(this.revealCenter));
    this.rope = new Rope(this.cord, ROPE_POINTS, ROPE_SEGMENT);
    this.ropeAlpha.set(1);
    this.syncButtons();
  }

  private releasePull(): void {
    if (this.rope) this.rope.pinEnd = null;
    this.rig.x.target = this.rig.y.target = this.rig.r.target = 0;
    this.setState('lit');
  }

  private snap(): void {
    if (!this.rope) return;
    const end = { x: this.rope.end.x, y: this.rope.end.y };
    const mid = this.rope.points[Math.floor(this.rope.points.length / 2)];
    const [head, tail] = this.rope.split();
    tail.pinEnd = null;
    this.ropeBits.push({ rope: head, life: 1 }, { rope: tail, life: 1 });
    this.rope = null;
    this.autoPull = null;

    const c = this.scene.color;
    this.burst({ x: mid.x, y: mid.y }, 30, 520, c);
    this.fx.push({ kind: 'ring', x: end.x, y: end.y, age: 0, dur: 0.45, size: 120, color: c });

    // The light is pulled out: it reappears where the string broke, then
    // springs home to the hand.
    this.pos = end;
    const away = { x: end.x - this.cord.x, y: end.y - this.cord.y };
    this.orb.set(end, { x: away.x * 3, y: away.y * 3 });
    this.orb.tune(70, 10);
    this.scale.set(0.5);
    this.scale.target = 1;
    this.alpha = 1;
    this.trail = [];

    // Collapse the light back into the product's cord.
    this.revealCenter = { ...this.cord };
    this.reveal.set(this.coverRadius(this.cord));
    this.reveal.target = 0;
    this.reveal.stiffness = 70;
    this.reveal.damping = 18;

    this.rig.x.target = this.rig.y.target = this.rig.r.target = 0;
    this.rig.y.velocity -= 160;
    this.rig.s.value = 1.02;

    const focusCord = document.activeElement === this.scene.cordBtn;
    this.scene.setLit(false, this.cord);
    this.setState('returning');
    this.syncButtons();
    if (focusCord) this.scene.orbBtn.focus({ preventScroll: true });
  }

  private wiggle(): void {
    this.rig.r.velocity += 30;
    this.rig.s.value = 0.985;
  }

  private syncButtons(): void {
    const lit = this.scene.lit;
    this.scene.orbBtn.tabIndex = lit ? -1 : 0;
    this.scene.cordBtn.tabIndex = lit ? 0 : -1;
  }

  private burst(at: Vec, n: number, speed: number, color: number): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.25 + Math.random() * 0.75);
      this.spawn(at.x, at.y, Math.cos(a) * s, Math.sin(a) * s, 0.5 + Math.random() * 0.6, 1.5 + Math.random() * 3, color, 3.2);
    }
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, drag: number): void {
    if (this.particles.length > 320) this.particles.shift();
    this.particles.push({ x, y, vx, vy, life, max: life, size, color, drag });
  }

  // ---- simulation ---------------------------------------------------------

  private frame = (now: number): void => {
    if (!this.onScreen || document.hidden) {
      this.raf = 0;
      return;
    }
    const dt = this.last ? Math.min((now - this.last) / 1000, 1 / 20) : 1 / 60;
    this.last = now;
    this.acc += dt;
    while (this.acc >= STEP) {
      this.step(STEP);
      this.acc -= STEP;
    }
    this.perFrame(dt);
    this.render();
    this.raf = requestAnimationFrame(this.frame);
  };

  private step(h: number): void {
    this.clock += h;
    const s = this.state;

    if (s === 'idle') {
      const t = this.clock;
      this.orb.setTarget({ x: this.anchor.x + Math.sin(t * 1.3) * 4, y: this.anchor.y + Math.sin(t * 1.9) * 6 });
      this.orb.step(h);
      this.pos = { x: this.orb.x.value, y: this.orb.y.value };
    } else if (s === 'dragging') {
      this.orb.setTarget(this.pointer);
      this.orb.step(h);
      this.pos = { x: this.orb.x.value, y: this.orb.y.value };
    } else if (s === 'returning') {
      this.orb.setTarget(this.anchor);
      this.orb.step(h);
      this.pos = { x: this.orb.x.value, y: this.orb.y.value };
      const speed = Math.hypot(this.orb.x.velocity, this.orb.y.velocity);
      if (Math.hypot(this.pos.x - this.anchor.x, this.pos.y - this.anchor.y) < 3 && speed < 40) {
        this.orb.tune(90, 12);
        this.setState('idle');
      }
    } else if (s === 'flying') {
      this.fly(h);
    } else if (s === 'fizzle') {
      this.alpha -= h / 0.35;
      this.vel.y += this.gravity * 0.3 * h;
      this.pos.x += this.vel.x * h * 0.3;
      this.pos.y += this.vel.y * h * 0.3;
      if (this.alpha <= 0) this.respawn();
    }

    if (s === 'pulling' && this.rope?.pinEnd) {
      const pin = this.rope.pinEnd;
      let target = this.pointer;
      if (this.autoPull) {
        this.autoPull.t += h;
        const k = this.autoPull.t / 0.55;
        const e = k * k * k;
        target = { x: this.autoPull.from.x + 24 * e, y: this.autoPull.from.y + 240 * e };
      }
      const f = Math.min(1, h * 40);
      pin.x += (target.x - pin.x) * f;
      pin.y += (target.y - pin.y) * f;
      const dx = pin.x - this.cord.x;
      const dy = pin.y - this.cord.y;
      const d = Math.hypot(dx, dy) || 1;
      const stretch = Math.max(0, Math.min(1.6, d / this.rope.restLength - 1));
      this.rig.x.target = (dx / d) * stretch * 10;
      this.rig.y.target = (dy / d) * stretch * 10;
      this.rig.r.target = Math.max(-4, Math.min(4, (dx / d) * stretch * -2.5));
    }

    this.rig.x.step(h);
    this.rig.y.step(h);
    this.rig.r.step(h);
    this.rig.s.step(h);
    this.reveal.step(h);
    this.scale.step(h);
    this.ropeAlpha.step(h);

    if (this.rope) {
      this.rope.pinStart = { x: this.cord.x + this.rig.x.value, y: this.cord.y + this.rig.y.value };
      this.rope.step(h, 1600, 0.992);
      if (this.state === 'pulling' && this.rope.tension() > SNAP_TENSION) this.snap();
    }
    for (const bit of this.ropeBits) bit.rope.step(h, 1600, 0.99);
  }

  private fly(h: number): void {
    const v = this.vel;
    v.y += this.gravity * h;
    const drag = 1 - 0.15 * h;
    v.x *= drag;
    v.y *= drag;

    // Forgiving aim: a gentle pull toward the product when heading its way.
    const b = this.product;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const dx = cx - this.pos.x;
    const dy = cy - this.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const reach = Math.max(b.w, b.h) * 1.05;
    if (d < reach && dx * v.x + dy * v.y > 0) {
      const f = (1 - d / reach) * 5200 * h;
      v.x += (dx / d) * f;
      v.y += (dy / d) * f;
    }

    this.pos.x += v.x * h;
    this.pos.y += v.y * h;
    this.flightT += h;

    if (this.inside(this.pos, ORB_R * 0.8)) return this.impact();

    const r = ORB_R;
    if (this.pos.x < r || this.pos.x > this.w - r) {
      this.pos.x = Math.max(r, Math.min(this.w - r, this.pos.x));
      v.x = -v.x * 0.55;
      this.bump();
    }
    if (this.pos.y > this.h - r) {
      this.pos.y = this.h - r;
      v.y = -v.y * 0.5;
      v.x *= 0.85;
      this.bump();
    }
    const speed = Math.hypot(v.x, v.y);
    if (this.flightT > 2.2 || this.bounces >= 4 || (this.bounces > 0 && speed < 260)) {
      this.setState('fizzle');
    }
  }

  private bump(): void {
    this.bounces++;
    this.burst(this.pos, 8, 260, this.scene.color);
  }

  private respawn(): void {
    this.pos = { ...this.anchor };
    this.orb.set(this.anchor);
    this.orb.tune(90, 12);
    this.alpha = 1;
    this.trail = [];
    this.scale.set(0);
    this.scale.target = 1;
    this.burst(this.anchor, 14, 200, this.scene.color);
    this.setState('idle');
  }

  private perFrame(dt: number): void {
    const now = this.clock;
    const s = this.state;

    const moving = s === 'flying' || s === 'returning' || s === 'dragging' || s === 'fizzle';
    if (moving) this.trail.push({ x: this.pos.x, y: this.pos.y, t: now });
    const maxAge = s === 'dragging' ? 0.12 : 0.2;
    while (this.trail.length && now - this.trail[0].t > maxAge) this.trail.shift();

    // Idle sparkles drift up off the orb; flight sheds embers along the arc.
    if (s === 'idle' || moving) {
      this.sparkleAcc += dt * (s === 'idle' ? 9 : 70);
      while (this.sparkleAcc >= 1) {
        this.sparkleAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const rr = ORB_R * (0.4 + Math.random() * 0.9);
        const vx = s === 'idle' ? (Math.random() - 0.5) * 20 : -this.vel.x * 0.05 + (Math.random() - 0.5) * 60;
        const vy = s === 'idle' ? -20 - Math.random() * 30 : -this.vel.y * 0.05 + (Math.random() - 0.5) * 60;
        this.spawn(this.pos.x + Math.cos(a) * rr, this.pos.y + Math.sin(a) * rr, vx, vy, 0.5 + Math.random() * 0.7, 0.8 + Math.random() * 1.6, this.scene.color, 1.2);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      const k = Math.max(0, 1 - p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k + 60 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    for (let i = this.fx.length - 1; i >= 0; i--) {
      this.fx[i].age += dt;
      if (this.fx[i].age >= this.fx[i].dur) this.fx.splice(i, 1);
    }
    for (let i = this.ropeBits.length - 1; i >= 0; i--) {
      this.ropeBits[i].life -= dt / 0.6;
      if (this.ropeBits[i].life <= 0) this.ropeBits.splice(i, 1);
    }

    // Hints: show after a beat of inactivity, until the visitor has done it.
    const idleFor = now - this.stateSince;
    const { hero } = this.scene;
    if (s === 'idle' && !hero.classList.contains('hint-throw') && idleFor > (this.hasLit ? 6 : 1.4)) {
      hero.classList.add('hint-throw');
    }
    if (s === 'lit' && !hero.classList.contains('hint-pull') && idleFor > (this.hasPulled ? 8 : 1.6)) {
      hero.classList.add('hint-pull');
    }

    // DOM writes, only on change.
    const r = Math.max(0, this.reveal.value);
    if (Math.abs(r - this.lastReveal) > 0.5) {
      this.lastReveal = r;
      const room = this.scene.litRoom.style;
      room.setProperty('--rl-r', `${r.toFixed(1)}px`);
      room.setProperty('--rl-x', `${this.revealCenter.x.toFixed(0)}px`);
      room.setProperty('--rl-y', `${this.revealCenter.y.toFixed(0)}px`);
    }
    const rig = `translate3d(${this.rig.x.value.toFixed(2)}px, ${this.rig.y.value.toFixed(2)}px, 0) rotate(${this.rig.r.value.toFixed(3)}deg) scale(${this.rig.s.value.toFixed(4)})`;
    if (rig !== this.lastRig) {
      this.lastRig = rig;
      this.scene.rig.style.transform = rig;
    }
  }

  // ---- rendering ----------------------------------------------------------

  private render(): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const c = this.scene.color;
    const glow = LIGHTS[c].glow;
    const orbVisible = this.state !== 'lit' && this.state !== 'pulling';

    ctx.globalCompositeOperation = 'lighter';

    // The orb lights the dark room around it as it moves.
    if (orbVisible && !this.scene.lit) {
      const a = 0.14 * this.alpha * Math.min(1, this.scale.value);
      const g = ctx.createRadialGradient(this.pos.x, this.pos.y, 0, this.pos.x, this.pos.y, 280);
      g.addColorStop(0, rgba(glow, a));
      g.addColorStop(1, rgba(glow, 0));
      ctx.fillStyle = g;
      ctx.fillRect(this.pos.x - 280, this.pos.y - 280, 560, 560);
    }

    // Comet trail: tapered, brightest at the head.
    if (this.trail.length > 1) {
      ctx.lineCap = 'round';
      const n = this.trail.length;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 1; i < n; i++) {
          const k = i / (n - 1);
          const a = this.trail[i - 1];
          const b = this.trail[i];
          ctx.strokeStyle = pass === 0 ? rgba(glow, 0.22 * k * this.alpha) : `rgba(255,250,240,${0.75 * k * k * this.alpha})`;
          ctx.lineWidth = (pass === 0 ? ORB_R * 2.2 : ORB_R * 0.9) * k * this.scale.value;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }

    for (const p of this.particles) {
      const k = p.life / p.max;
      const sprite = this.sprites[p.color].dot;
      const size = p.size * 6 * (0.4 + 0.6 * k);
      ctx.globalAlpha = Math.min(1, k * 1.4);
      ctx.drawImage(sprite, p.x - size / 2, p.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;

    if (orbVisible) {
      const sprite = this.sprites[c].orb;
      const size = ORB_R * 6 * Math.max(0, this.scale.value);
      const pulse = 1 + Math.sin(this.clock * 3.2) * 0.04;
      ctx.globalAlpha = Math.max(0, this.alpha);
      ctx.drawImage(sprite, this.pos.x - (size * pulse) / 2, this.pos.y - (size * pulse) / 2, size * pulse, size * pulse);
      ctx.globalAlpha = 1;
    }

    for (const f of this.fx) {
      const t = f.age / f.dur;
      if (f.kind === 'flash') {
        const a = (1 - t) * (1 - t) * 0.9;
        const r = f.size * (0.3 + 0.7 * easeOutCubic(t));
        const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(0.25, rgba(LIGHTS[f.color].glow, a * 0.7));
        g.addColorStop(1, rgba(LIGHTS[f.color].glow, 0));
        ctx.fillStyle = g;
        ctx.fillRect(f.x - r, f.y - r, r * 2, r * 2);
      } else {
        ctx.strokeStyle = rgba(LIGHTS[f.color].glow, (1 - t) * 0.8);
        ctx.lineWidth = 3 * (1 - t) + 0.5;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.size * easeOutCubic(t), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    ctx.globalCompositeOperation = 'source-over';
    if (this.rope) this.drawRope(this.rope, this.ropeAlpha.value, true);
    for (const bit of this.ropeBits) this.drawRope(bit.rope, bit.life, false);
  }

  private drawRope(rope: Rope, alpha: number, bead: boolean): void {
    const ctx = this.ctx;
    const pts = rope.points;
    if (alpha <= 0.01 || pts.length < 2) return;
    const glow = LIGHTS[this.scene.color].glow;
    const tension = Math.max(1, rope.tension());
    const width = Math.max(1.1, 3 / Math.sqrt(tension));
    const hot = Math.min(1, (tension - 1) / (SNAP_TENSION - 1));

    const path = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const e = pts[pts.length - 1];
      ctx.lineTo(e.x, e.y);
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = alpha;
    // Contact shadow so the cord reads on the lit (light) room.
    ctx.save();
    ctx.translate(1, 2);
    path();
    ctx.strokeStyle = 'rgba(0,0,0,0.16)';
    ctx.lineWidth = width + 1;
    ctx.stroke();
    ctx.restore();

    path();
    ctx.strokeStyle = rgba(glow, 0.35 + hot * 0.4);
    ctx.lineWidth = width * 3.5 + hot * 4;
    ctx.stroke();
    path();
    ctx.strokeStyle = rgba(glow, 1);
    ctx.lineWidth = width;
    ctx.stroke();
    path();
    ctx.strokeStyle = `rgba(255,255,255,${0.5 + hot * 0.5})`;
    ctx.lineWidth = Math.max(0.6, width * 0.4);
    ctx.stroke();

    if (bead) {
      const e = rope.end;
      const r = 6 + hot * 2;
      ctx.globalCompositeOperation = 'lighter';
      const size = r * 7;
      ctx.drawImage(this.sprites[this.scene.color].orb, e.x - size / 2, e.y - size / 2, size, size);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = rgba(glow, 1);
      ctx.beginPath();
      ctx.arc(e.x, e.y, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

function makeSprite(hex: string, size: number, coreStop: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const r = size / 2;
  const g = ctx.createRadialGradient(r, r, 0, r, r, r);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(coreStop * 0.6, 'rgba(255,253,245,1)');
  g.addColorStop(coreStop, rgba(hex, 0.95));
  g.addColorStop(0.45, rgba(hex, 0.32));
  g.addColorStop(1, rgba(hex, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

/** Mount the hero; swaps between motion and static modes as the OS setting changes. */
export function initRelight(hero: HTMLElement): () => void {
  const scene = new Scene(hero);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let mode: Mode | null = null;

  const apply = () => {
    mode?.destroy();
    mode = reduce.matches ? new StaticMode(scene) : new MotionMode(scene);
  };
  apply();
  reduce.addEventListener('change', apply);
  hero.classList.add('is-ready');

  return () => {
    reduce.removeEventListener('change', apply);
    mode?.destroy();
  };
}
