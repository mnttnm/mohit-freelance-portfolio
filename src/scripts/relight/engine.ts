import { Sfx } from './audio';
import { Lightmap, rgbCss, type Occluder, type PointLight } from './lighting';
import {
  Rope,
  Spring,
  Spring2D,
  STEP,
  clampMagnitude,
  releaseVelocity,
  solveLaunch,
  stretchFor,
  type Rect,
  type Vec,
} from './physics';
import {
  DISCIPLINES,
  SHIPPED,
  ambientFor,
  announcement,
  canThrow,
  mixedLight,
  nextAutoAction,
  nextOrb,
  type Stage,
} from './story';

const BASE_GRAVITY = 2600;
const SNAP_TENSION = 2.4;
const ROPE_POINTS = 12;
const ROPE_SEGMENT = 7;
const SHIP_BUILDUP = 0.8;
const SHIP_BOOM = 2.2;
const STORAGE_KEY = 'relight:shipped';
const SOUND_KEY = 'relight:sound';

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Scene: the DOM half, shared by the motion and reduced-motion modes.
// ---------------------------------------------------------------------------

class Scene {
  readonly hero: HTMLElement;
  readonly orbBtns: HTMLButtonElement[];
  readonly slot: HTMLElement;
  readonly rig: HTMLElement;
  readonly product: HTMLElement;
  readonly cordBtn: HTMLButtonElement;
  readonly lightCanvas: HTMLCanvasElement;
  readonly fxCanvas: HTMLCanvasElement;
  readonly headline: HTMLElement;
  readonly occluders: HTMLElement[];
  readonly hintThrow: HTMLElement | null;
  readonly hintText: HTMLElement | null;
  readonly hintPull: HTMLElement | null;
  readonly ghost: HTMLElement | null;
  readonly soundBtn: HTMLButtonElement | null;
  readonly steps: HTMLButtonElement[];
  readonly after: HTMLElement | null;
  private readonly live: HTMLElement | null;

  stage: Stage;

  constructor(hero: HTMLElement) {
    const q = <T extends Element>(sel: string) => {
      const el = hero.querySelector<T>(sel);
      if (!el) throw new Error(`relight: missing ${sel}`);
      return el;
    };
    this.hero = hero;
    this.orbBtns = [...hero.querySelectorAll<HTMLButtonElement>('[data-rl-orb]')];
    this.slot = q('[data-rl-slot]');
    this.rig = q('[data-rl-rig]');
    this.product = q('[data-rl-product]');
    this.cordBtn = q('[data-rl-cord]');
    this.lightCanvas = q('[data-rl-lightmap]');
    this.fxCanvas = q('[data-rl-fx]');
    this.headline = q('[data-rl-headline]');
    this.occluders = [...hero.querySelectorAll<HTMLElement>('[data-rl-occluder]')];
    this.hintThrow = hero.querySelector('[data-rl-hint="throw"]');
    this.hintText = hero.querySelector('[data-rl-hint-text]');
    this.hintPull = hero.querySelector('[data-rl-hint="pull"]');
    this.ghost = hero.querySelector('[data-rl-ghost]');
    this.soundBtn = hero.querySelector('[data-rl-sound]');
    this.steps = [...hero.querySelectorAll<HTMLButtonElement>('[data-rl-step]')];
    this.after = document.querySelector('[data-rl-after]');
    this.live = hero.querySelector('[data-rl-live]');
    this.stage = Math.max(0, Math.min(4, Number(hero.dataset.stage) || 0)) as Stage;
    this.setStage(this.stage, null, true);
  }

  heroRect(): DOMRect {
    return this.hero.getBoundingClientRect();
  }

  box(el: Element, hero = this.heroRect()): Rect {
    const r = el.getBoundingClientRect();
    return { x: r.left - hero.left, y: r.top - hero.top, w: r.width, h: r.height };
  }

  /** Headline line boxes, so each line of type casts its own shadow. */
  textLines(el: Element, hero = this.heroRect()): Rect[] {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()]
      .filter((r) => r.width > 4 && r.height > 4)
      .map((r) => ({ x: r.left - hero.left, y: r.top - hero.top + r.height * 0.18, w: r.width, h: r.height * 0.64 }));
  }

  setStage(stage: Stage, hit: Vec | null, silent = false): void {
    this.stage = stage;
    const { hero } = this;
    hero.dataset.stage = String(stage);
    for (let k = 1; k <= 4; k++) hero.classList.toggle(`is-s${k}`, stage >= k);

    if (hit) {
      const card = this.box(this.product);
      this.product.style.setProperty('--hit-x', `${(((hit.x - card.x) / card.w) * 100).toFixed(1)}%`);
      this.product.style.setProperty('--hit-y', `${(((hit.y - card.y) / card.h) * 100).toFixed(1)}%`);
    }
    hero.style.setProperty('--rl-glow', rgbCss(mixedLight(stage), 1));

    const next = nextOrb(stage);
    this.orbBtns.forEach((btn, i) => {
      const d = DISCIPLINES[i];
      const isNext = next === i;
      btn.tabIndex = isNext ? 0 : -1;
      btn.setAttribute('aria-disabled', String(!isNext));
      btn.setAttribute(
        'aria-label',
        i < stage ? `${d.label} light is in` : isNext ? `Throw the ${d.label} light` : `${d.label} light. Throw ${DISCIPLINES[next ?? 0].label} first`,
      );
      btn.closest('[data-rl-socket]')?.classList.toggle('is-next', isNext);
      btn.closest('[data-rl-socket]')?.classList.toggle('is-spent', i < stage);
    });
    this.cordBtn.tabIndex = stage >= 1 ? 0 : -1;
    this.steps.forEach((s, k) => {
      if (k === stage) s.setAttribute('aria-current', 'step');
      else s.removeAttribute('aria-current');
    });
    if (this.hintText && next !== null) {
      this.hintText.textContent = stage === 0 ? 'Throw the light' : `Now ${DISCIPLINES[next].label}`;
    }
    this.after?.classList.toggle('is-lit', stage >= SHIPPED);
    if (!silent) this.announce(announcement(stage));
  }

  setAmbient(a: number): void {
    const v = Math.round(clamp01(a) * 255);
    this.after?.style.setProperty('--rl-amb', `rgb(${v} ${v} ${Math.min(255, v + 4)})`);
  }

  announce(text: string): void {
    if (this.live) this.live.textContent = text;
  }
}

interface Mode {
  destroy(): void;
}

// ---------------------------------------------------------------------------
// Reduced motion: every stage is one tap away on a stepper. No canvas, no
// darkness, no travel. Starts shipped so nothing is ever hidden.
// ---------------------------------------------------------------------------

class StaticMode implements Mode {
  private ac = new AbortController();

  constructor(private scene: Scene) {
    const signal = this.ac.signal;
    scene.hero.classList.add('is-static');
    scene.steps.forEach((s, k) => {
      s.tabIndex = 0;
      s.addEventListener('click', () => scene.setStage(k as Stage, null), { signal });
    });
    scene.orbBtns.forEach((b, i) =>
      b.addEventListener('click', () => scene.setStage(Math.max(scene.stage, i + 1) as Stage, null), { signal }),
    );
    scene.cordBtn.addEventListener('click', () => scene.setStage(0, null), { signal });
    scene.setAmbient(1);
  }

  destroy(): void {
    this.ac.abort();
    this.scene.hero.classList.remove('is-static');
    this.scene.steps.forEach((s) => (s.tabIndex = -1));
  }
}

// ---------------------------------------------------------------------------
// Motion mode.
// ---------------------------------------------------------------------------

type OrbState = 'rack' | 'held' | 'flying' | 'fizzle' | 'in' | 'returning';

interface Orb {
  i: number;
  state: OrbState;
  pos: Vec;
  vel: Vec;
  spring: Spring2D;
  scale: Spring;
  hover: Spring;
  alpha: number;
  home: Vec;
  trail: { x: number; y: number; t: number }[];
  flightT: number;
  bounces: number;
  windup: { t: number; to: Vec } | null;
}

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
  kind: 'ring';
  x: number;
  y: number;
  age: number;
  dur: number;
  size: number;
  color: number;
}

interface Flash {
  x: number;
  y: number;
  age: number;
  dur: number;
  radius: number;
  rgb: [number, number, number];
  peak: number;
}

interface Demo {
  t: number;
  from: Vec;
  to: Vec;
  released: boolean;
}

const WHITE: [number, number, number] = [1, 1, 1];

class MotionMode implements Mode {
  private ac = new AbortController();
  private fx: CanvasRenderingContext2D;
  private lightmap: Lightmap;
  private sfx = new Sfx();
  private dpr = 1;
  private w = 0;
  private h = 0;
  private gravity = BASE_GRAVITY;
  private orbR = 13;
  private orbLightR = 340;
  private productLightR = 900;
  private quality: 'high' | 'low' = 'high';

  private orbs: Orb[];
  private clock = 0;
  private idle = 0;
  private sinceStage = 0;
  private interacted = false;
  private chaining = false;
  private demoDone = false;
  private demo: Demo | null = null;
  private shipping: { t: number } | null = null;

  private stageLight = [0, 1, 2].map(() => new Spring(0, 120, 16));
  private stageLitAt = [-10, -10, -10];
  private ambient: Spring;
  private flood = new Spring(0, 34, 11);
  private floodCenter: Vec = { x: 0, y: 0 };
  private pullDim = new Spring(1, 200, 24);
  private flashes: Flash[] = [];
  private lightmapOn = true;

  private rig = {
    x: new Spring(0, 240, 14),
    y: new Spring(0, 240, 14),
    r: new Spring(0, 240, 12),
    sx: new Spring(1, 380, 12),
    sy: new Spring(1, 380, 12),
  };
  private lastRig = '';
  private lastShadow = '';
  private lastAmb = -1;

  private rope: Rope | null = null;
  private ropeAlpha = new Spring(0, 120, 20);
  private ropeBits: { rope: Rope; life: number }[] = [];
  private pulling: { autoFrom: Vec | null; t: number; ticks: number; offset: Vec } | null = null;

  private particles: Particle[] = [];
  private effects: Effect[] = [];
  private orbit: Vec[][] = [[], [], []];

  private product: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private cord: Vec = { x: 0, y: 0 };
  private occluders: Occluder[] = [];
  private headlineC: Vec = { x: 0, y: 0 };
  private topC: Vec = { x: 0, y: 0 };
  private topLit = [false, false];

  private heroRect: DOMRect;
  private pointer: Vec = { x: 0, y: 0 };
  private pointerType = 'mouse';
  private samples: { x: number; y: number; t: number }[] = [];
  private down: { x: number; y: number; t: number; orb: number | null; pull: boolean } | null = null;
  private moved = false;
  private suppressClick = false;

  private sprites: { halo: HTMLCanvasElement; core: HTMLCanvasElement; dot: HTMLCanvasElement; rim: HTMLCanvasElement | null }[];
  private whiteDot: HTMLCanvasElement;
  private rimWhite: HTMLCanvasElement | null = null;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private onScreen = true;
  private frameTimes: number[] = [];

  constructor(private scene: Scene) {
    const fx = scene.fxCanvas.getContext('2d');
    if (!fx) throw new Error('relight: no 2d context');
    this.fx = fx;
    this.lightmap = new Lightmap(scene.lightCanvas);
    this.heroRect = scene.heroRect();
    if (import.meta.env.DEV) (window as unknown as { __relight: unknown }).__relight = this;
    this.sprites = DISCIPLINES.map((d) => ({
      halo: makeGlow(d.hex, 128, 0.08, 0.5),
      core: makeGlow(d.hex, 64, 0.28, 0.9),
      dot: makeGlow(d.hex, 32, 0.15, 0.6),
      rim: null,
    }));
    this.whiteDot = makeGlow('#fff6e6', 32, 0.2, 0.6);

    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const cores = navigator.hardwareConcurrency || 8;
    if (coarse && cores <= 4) this.quality = 'low';

    const s = scene.stage;
    this.ambient = new Spring(ambientFor(s), 60, 14);
    this.orbs = DISCIPLINES.map((_, i) => ({
      i,
      state: i < s ? 'in' : 'rack',
      pos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 },
      spring: new Spring2D({ x: 0, y: 0 }, 90, 12),
      scale: new Spring(i < s ? 1 : 0, 260, 13),
      hover: new Spring(0, 300, 22),
      alpha: 1,
      home: { x: 0, y: 0 },
      trail: [],
      flightT: 0,
      bounces: 0,
      windup: null,
    }));
    this.stageLight.forEach((l, i) => l.set(i < s ? 1 : 0));
    this.demoDone = s > 0;
    this.interacted = s > 0;

    scene.hero.classList.add('is-engine');
    this.measure();
    for (const o of this.orbs) {
      o.pos = { ...o.home };
      o.spring.set(o.home);
      if (o.state === 'rack') o.scale.target = 1;
    }
    if (s >= 1) this.makeRope(true);
    if (s >= SHIPPED) {
      this.flood.set(this.coverRadius(this.productCenter()));
      this.floodCenter = this.productCenter();
    }

    const soundOn = read(SOUND_KEY) === '1';
    this.setSound(soundOn, false);
    this.bind();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.ac.abort();
    cancelAnimationFrame(this.raf);
    this.sfx.setEnabled(false);
    const { hero } = this.scene;
    hero.classList.remove('is-engine', 'is-booting', 'is-dragging', 'is-pulling', 'is-shipping', 'hint-throw', 'hint-pull', 'is-lightmap-off', 'is-top-lit-l', 'is-top-lit-r');
    this.scene.rig.style.transform = '';
    this.fx.clearRect(0, 0, this.scene.fxCanvas.width, this.scene.fxCanvas.height);
    this.scene.lightCanvas.getContext('2d')?.clearRect(0, 0, this.scene.lightCanvas.width, this.scene.lightCanvas.height);
  }

  // ---- setup --------------------------------------------------------------

  private bind(): void {
    const { hero, orbBtns, cordBtn, product, soundBtn } = this.scene;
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

    const touched = (e: Event) => {
      if (e instanceof PointerEvent) this.pointerType = e.pointerType;
      this.markInteract();
    };
    hero.addEventListener('pointerdown', touched, { signal, capture: true });
    hero.addEventListener('keydown', touched, { signal, capture: true });

    orbBtns.forEach((btn, i) => {
      btn.addEventListener('pointerdown', (e) => this.onOrbDown(e, i), { signal });
      btn.addEventListener('click', () => this.onOrbClick(i), { signal });
      btn.addEventListener('pointerenter', () => canThrow(i, this.scene.stage) && (this.orbs[i].hover.target = 1), { signal });
      btn.addEventListener('pointerleave', () => (this.orbs[i].hover.target = 0), { signal });
    });
    cordBtn.addEventListener('pointerdown', (e) => this.onPullDown(e, cordBtn), { signal });
    cordBtn.addEventListener('click', () => this.onCordClick(), { signal });
    product.addEventListener('pointerdown', (e) => this.onPullDown(e, product), { signal });

    for (const el of [...orbBtns, cordBtn, product]) {
      el.addEventListener('pointermove', (e) => this.onMove(e), { signal });
      el.addEventListener('pointerup', (e) => this.onUp(e), { signal });
      el.addEventListener('pointercancel', (e) => this.onUp(e), { signal });
    }
    // Window listeners cover the case where capture is lost mid-gesture.
    window.addEventListener('pointermove', (e) => this.onMove(e), { signal });
    window.addEventListener('pointerup', (e) => this.onUp(e), { signal });
    window.addEventListener('pointercancel', (e) => this.onUp(e), { signal });

    soundBtn?.addEventListener('click', () => this.setSound(!this.sfx.enabled, true), { signal });
  }

  private setSound(on: boolean, persist: boolean): void {
    this.sfx.setEnabled(on);
    const btn = this.scene.soundBtn;
    if (btn) {
      btn.setAttribute('aria-pressed', String(on));
      btn.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
    }
    if (persist) store(SOUND_KEY, on ? '1' : null);
  }

  private measure(): void {
    const { hero, fxCanvas, orbBtns, slot } = this.scene;
    this.heroRect = this.scene.heroRect();
    this.w = hero.clientWidth;
    this.h = hero.clientHeight;
    const small = this.w < 700;
    this.dpr = Math.min(window.devicePixelRatio || 1, this.quality === 'high' ? 2 : 1.25);
    fxCanvas.width = Math.round(this.w * this.dpr);
    fxCanvas.height = Math.round(this.h * this.dpr);
    this.lightmap.resize(this.w, this.h, this.quality === 'high' ? (small ? 0.2 : 0.25) : 0.15);
    this.lightmap.shadows = this.quality === 'high';
    this.gravity = BASE_GRAVITY * Math.min(1.2, Math.max(0.75, this.h / 800));
    this.orbR = small ? 11 : 13;
    this.orbLightR = Math.max(240, Math.min(440, Math.min(this.w, 1200) * 0.33));
    this.productLightR = Math.max(this.w, this.h) * 0.85;

    orbBtns.forEach((b, i) => {
      const r = this.scene.box(b, this.heroRect);
      this.orbs[i].home = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
      if (this.orbs[i].state === 'in') this.orbs[i].pos = this.productCenter();
    });
    this.product = this.scene.box(slot, this.heroRect);
    this.cord = { x: this.product.x + this.product.w * 0.86, y: this.product.y + this.product.h - 2 };
    if (this.rope) this.rope.pinStart = { ...this.cord };

    const hb = this.scene.box(this.scene.headline, this.heroRect);
    this.headlineC = { x: hb.x + hb.w / 2, y: hb.y + hb.h / 2 };
    this.topC = { x: this.w * 0.12, y: 28 };
    this.occluders = [
      { ...this.product, z: 40, opacity: 1 },
      ...this.scene.occluders.map((el) => ({ ...this.scene.box(el, this.heroRect), z: 6, opacity: 0.85 })),
    ];
    this.sprites.forEach((s, i) => (s.rim = makeRim(this.product.w, this.product.h, DISCIPLINES[i].hex)));
    this.rimWhite = makeRim(this.product.w, this.product.h, '#fff3df');
    if (this.scene.stage >= SHIPPED) this.flood.target = this.coverRadius(this.floodCenter);
  }

  private wake(): void {
    if (this.raf) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private productCenter(): Vec {
    return { x: this.product.x + this.product.w / 2, y: this.product.y + this.product.h / 2 };
  }

  private coverRadius(c: Vec): number {
    const dx = Math.max(c.x, this.w - c.x);
    const dy = Math.max(c.y, this.h - c.y);
    return Math.hypot(dx, dy) + 280;
  }

  private local(e: PointerEvent): Vec {
    return { x: e.clientX - this.heroRect.left, y: e.clientY - this.heroRect.top };
  }

  private buzz(pattern: number | number[]): void {
    if (this.pointerType === 'touch' && 'vibrate' in navigator) navigator.vibrate(pattern);
  }

  private markInteract(): void {
    this.idle = 0;
    this.interacted = true;
    this.chaining = false;
    // Drop any in-flight demo (including the post-release fade) so the user's
    // grab or tap isn't blocked by a ghost that already let go.
    if (this.demo) this.cancelDemo();
    this.scene.hero.classList.remove('hint-throw');
  }

  private get busy(): boolean {
    return (
      !!this.shipping ||
      !!this.pulling ||
      !!this.demo ||
      this.orbs.some((o) => o.state === 'held' || o.state === 'flying' || o.state === 'fizzle' || o.state === 'returning' || !!o.windup)
    );
  }

  // ---- input --------------------------------------------------------------

  private onOrbDown(e: PointerEvent, i: number): void {
    const o = this.orbs[i];
    if (e.button !== 0 || !canThrow(i, this.scene.stage) || !(o.state === 'rack' || o.state === 'returning') || o.windup) return;
    e.preventDefault();
    this.heroRect = this.scene.heroRect();
    this.pointer = this.local(e);
    this.down = { ...this.pointer, t: performance.now(), orb: i, pull: false };
    this.samples = [{ ...this.down }];
    this.moved = false;
    o.state = 'held';
    o.spring.tune(1100, 62);
    o.scale.target = 1.22;
    this.scene.hero.classList.add('is-dragging');
    // Capture on the button, and also listen on the window — some mobile
    // browsers drop move events off the capture target mid-gesture.
    try {
      this.scene.orbBtns[i].setPointerCapture(e.pointerId);
    } catch {
      /* capture can fail if the pointer already ended */
    }
  }

  private onPullDown(e: PointerEvent, el: HTMLElement): void {
    if (e.button !== 0 || !this.rope || this.scene.stage < 1 || this.shipping || this.pulling || this.busy) return;
    e.preventDefault();
    this.heroRect = this.scene.heroRect();
    el.setPointerCapture(e.pointerId);
    this.pointer = this.local(e);
    this.down = { ...this.pointer, t: performance.now(), orb: null, pull: true };
    this.moved = false;
    this.beginPull(null);
  }

  private onMove(e: PointerEvent): void {
    if (!this.down) return;
    this.pointer = this.local(e);
    this.samples.push({ ...this.pointer, t: performance.now() });
    if (this.samples.length > 12) this.samples.shift();
    if (Math.hypot(this.pointer.x - this.down.x, this.pointer.y - this.down.y) > 6) this.moved = true;
  }

  private onUp(e: PointerEvent): void {
    if (!this.down) return;
    this.onMove(e);
    const { orb, pull } = this.down;
    const wasDrag = this.moved;
    this.down = null;
    this.suppressClick = wasDrag;
    setTimeout(() => (this.suppressClick = false), 0);
    this.scene.hero.classList.remove('is-dragging');

    if (orb !== null) {
      const o = this.orbs[orb];
      o.scale.target = 1;
      o.spring.tune(90, 12);
      // A tap (or a flick too soft to read) gets the same wind-up throw as a
      // click — touch often fires pointerup with no moves, and we can't rely
      // on a synthetic click after we already claimed the pointer.
      if (!wasDrag) {
        this.windup(o);
        return;
      }
      const v = clampMagnitude(releaseVelocity(this.samples), 4200);
      if (this.insideProduct(o.pos, 0)) return this.impact(o);
      if (Math.hypot(v.x, v.y) < 280) {
        this.windup(o);
        return;
      }
      this.launch(o, v);
    } else if (pull) {
      if (!wasDrag) {
        this.endPull();
        this.rig.r.velocity += 30;
        return;
      }
      this.endPull();
    }
  }

  private onOrbClick(i: number): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    const o = this.orbs[i];
    if (!canThrow(i, this.scene.stage) || !(o.state === 'rack' || o.state === 'returning') || o.windup) return;
    this.windup(o);
  }

  private onCordClick(): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (!this.rope || this.scene.stage < 1 || this.busy) return;
    this.beginPull({ x: this.rope.end.x, y: this.rope.end.y });
  }

  // ---- throws -------------------------------------------------------------

  private aim(): Vec {
    return { x: this.product.x + this.product.w * 0.5, y: this.product.y + this.product.h * 0.42 };
  }

  /** Anticipation: the orb draws back and squashes before a click/auto throw. */
  private windup(o: Orb): void {
    o.state = 'rack';
    o.windup = { t: 0, to: this.aim() };
    o.scale.target = 0.86;
  }

  private launch(o: Orb, v: Vec): void {
    o.vel = { ...v };
    o.flightT = 0;
    o.bounces = 0;
    o.state = 'flying';
    o.scale.target = 1;
    this.sfx.whoosh(Math.hypot(v.x, v.y));
  }

  private solvedThrow(o: Orb): Vec {
    const to = this.aim();
    const d = Math.hypot(to.x - o.pos.x, to.y - o.pos.y);
    return solveLaunch(o.pos, to, this.gravity, Math.min(0.75, Math.max(0.4, d / 1400)));
  }

  private insideProduct(p: Vec, pad: number): boolean {
    const b = this.product;
    return p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > b.y - pad && p.y < b.y + b.h + pad;
  }

  private impact(o: Orb): void {
    const at = { ...o.pos };
    const i = o.i;
    const stage = (i + 1) as Stage;
    const d = DISCIPLINES[i];
    o.state = 'in';
    o.trail = [];
    this.sinceStage = 0;
    this.stageLight[i].set(0);
    this.stageLight[i].target = 1;
    this.stageLitAt[i] = this.clock;
    this.flashes.push({ x: at.x, y: at.y, age: 0, dur: 0.55, radius: this.productLightR * 1.2, rgb: d.rgb, peak: 1.4 });
    this.effects.push({ kind: 'ring', x: at.x, y: at.y, age: 0, dur: 0.7, size: Math.max(260, this.product.w * 0.8), color: i });
    this.burst(at, this.quality === 'high' ? 60 : 30, 900, i);

    // Momentum into the card, then squash on the axis of travel.
    const v = o.vel;
    this.rig.x.velocity += v.x * 0.05;
    this.rig.y.velocity += v.y * 0.05;
    this.rig.r.velocity += v.x * 0.003;
    const horizontal = Math.abs(v.x) > Math.abs(v.y);
    this.rig.sx.value = horizontal ? 0.955 : 1.03;
    this.rig.sy.value = horizontal ? 1.03 : 0.955;

    this.sfx.impact(i);
    this.buzz(14);

    const focused = document.activeElement === this.scene.orbBtns[i];
    this.scene.setStage(stage, at);
    if (!this.rope) this.makeRope(false);
    if (stage === 3) {
      this.shipping = { t: 0 };
      this.scene.hero.classList.add('is-shipping');
    }
    if (focused) {
      const next = nextOrb(stage);
      (next !== null ? this.scene.orbBtns[next] : this.scene.cordBtn).focus({ preventScroll: true });
    }
  }

  private ship(): void {
    const c = this.productCenter();
    this.shipping = null;
    this.scene.hero.classList.remove('is-shipping');
    this.floodCenter = c;
    this.flood.set(0);
    this.flood.target = this.coverRadius(c);
    this.ambient.target = 1;
    this.flashes.push({ x: c.x, y: c.y, age: 0, dur: 0.8, radius: this.productLightR * 1.6, rgb: WHITE, peak: 1.8 });
    for (let k = 0; k < 3; k++) {
      this.effects.push({ kind: 'ring', x: c.x, y: c.y, age: -k * 0.08, dur: 0.9, size: this.productLightR * (0.6 + k * 0.15), color: k });
      this.burst(c, this.quality === 'high' ? 36 : 16, 1300, k);
    }
    this.rig.sx.value = 1.04;
    this.rig.sy.value = 1.04;
    this.sfx.ship();
    this.buzz([10, 40, 10, 40, 24]);
    this.sinceStage = 0;
    this.scene.setStage(SHIPPED, null);
    store(STORAGE_KEY, '1');
  }

  // ---- cord ---------------------------------------------------------------

  private makeRope(settled: boolean): void {
    this.rope = new Rope(this.cord, ROPE_POINTS, ROPE_SEGMENT);
    if (settled) {
      for (let k = 0; k < 120; k++) this.rope.step(STEP, 1600);
      this.ropeAlpha.set(1);
    } else {
      this.ropeAlpha.set(0);
      this.ropeAlpha.target = 1;
    }
  }

  private beginPull(autoFrom: Vec | null): void {
    if (!this.rope) return;
    const end = { x: this.rope.end.x, y: this.rope.end.y };
    // Grabbing the card body pulls by the drag delta, not by teleporting the cord end to the pointer.
    this.pulling = { autoFrom, t: 0, ticks: 0, offset: { x: end.x - this.pointer.x, y: end.y - this.pointer.y } };
    this.rope.pinEnd = end;
    this.scene.hero.classList.add('is-pulling');
    this.scene.hero.classList.remove('hint-pull');
  }

  private endPull(): void {
    if (this.rope) this.rope.pinEnd = null;
    this.pulling = null;
    this.rig.x.target = this.rig.y.target = this.rig.r.target = 0;
    this.pullDim.target = 1;
    this.sfx.stopTension();
    this.scene.hero.classList.remove('is-pulling');
  }

  private snap(): void {
    if (!this.rope) return;
    const end = { x: this.rope.end.x, y: this.rope.end.y };
    const mid = this.rope.points[Math.floor(this.rope.points.length / 2)];
    const [head, tail] = this.rope.split();
    tail.pinEnd = null;
    this.ropeBits.push({ rope: head, life: 1 }, { rope: tail, life: 1 });
    this.rope = null;
    this.pulling = null;
    this.sfx.stopTension();
    this.scene.hero.classList.remove('is-pulling');

    this.burst({ x: mid.x, y: mid.y }, 24, 520, 0);
    this.effects.push({ kind: 'ring', x: end.x, y: end.y, age: 0, dur: 0.45, size: 120, color: 0 });

    // Every light that went in comes back out of the break, fans apart and
    // springs home to its socket.
    const spent = this.orbs.filter((o) => o.state === 'in');
    spent.forEach((o, k) => {
      const a = -Math.PI / 2 + (k - (spent.length - 1) / 2) * 0.9;
      o.pos = { ...end };
      o.spring.set(end, { x: Math.cos(a) * 900 + (end.x - this.cord.x) * 2, y: Math.sin(a) * 900 });
      o.spring.tune(60 + k * 12, 10 + k);
      o.scale.set(0.4);
      o.scale.target = 1;
      o.alpha = 1;
      o.trail = [];
      o.state = 'returning';
    });

    // The light collapses back into the cord.
    this.stageLight.forEach((l) => (l.target = 0));
    this.ambient.target = ambientFor(0);
    this.floodCenter = { ...this.cord };
    if (this.flood.value > 0) this.flood.set(this.coverRadius(this.cord));
    this.flood.target = 0;
    this.pullDim.target = 1;
    this.shipping = null;
    this.rig.x.target = this.rig.y.target = this.rig.r.target = 0;
    this.rig.y.velocity -= 160;

    this.sfx.snap();
    this.buzz([8, 30, 18]);
    this.sinceStage = 0;
    const focused = document.activeElement === this.scene.cordBtn;
    this.scene.setStage(0, null);
    if (focused) this.scene.orbBtns[0].focus({ preventScroll: true });
  }

  // ---- demo ---------------------------------------------------------------

  private startDemo(): void {
    const o = this.orbs[0];
    this.demo = { t: 0, from: { ...o.home }, to: this.aim(), released: false };
    this.scene.hero.classList.add('hint-throw', 'is-demo');
  }

  private cancelDemo(): void {
    const o = this.orbs[0];
    // Only unwind a demo-held orb. If the user already claimed it on the same
    // pointerdown (capture → bubble), leave their hold alone.
    if (o.state === 'held' && !this.down) {
      o.state = 'returning';
      o.scale.target = 1;
      o.spring.tune(90, 12);
    }
    this.demo = null;
    this.demoDone = true;
    this.scene.hero.classList.remove('is-demo');
    if (this.scene.ghost) this.scene.ghost.style.opacity = '0';
  }

  private stepDemo(h: number): void {
    const d = this.demo;
    if (!d) return;
    d.t += h;
    const o = this.orbs[0];
    const t = d.t;
    const dir = { x: d.to.x - d.from.x, y: d.to.y - d.from.y };
    const len = Math.hypot(dir.x, dir.y) || 1;
    const fwd = { x: dir.x / len, y: dir.y / len };
    const start = { x: d.from.x + 70, y: d.from.y + 80 };
    const back = { x: d.from.x - fwd.x * 46, y: d.from.y - fwd.y * 46 + 10 };
    const flick = { x: d.from.x + fwd.x * 80, y: d.from.y + fwd.y * 80 - 20 };

    let hand: Vec;
    let alpha = 1;
    let press = 1;
    if (t < 0.3) {
      hand = start;
      alpha = t / 0.3;
    } else if (t < 0.75) {
      hand = vlerp(start, d.from, easeInOut((t - 0.3) / 0.45));
    } else if (t < 0.9) {
      hand = d.from;
      press = 1 - 0.12 * ((t - 0.75) / 0.15);
      if (o.state === 'rack') {
        o.state = 'held';
        o.spring.tune(700, 48);
        o.scale.target = 1.22;
      }
    } else if (t < 1.3) {
      hand = vlerp(d.from, back, easeOutCubic((t - 0.9) / 0.4));
      press = 0.88;
    } else if (t < 1.42) {
      hand = vlerp(back, flick, (t - 1.3) / 0.12);
      press = 0.88;
    } else {
      if (!d.released) {
        d.released = true;
        o.spring.tune(90, 12);
        this.launch(o, this.solvedThrow(o));
      }
      const k = Math.min(1, (t - 1.42) / 0.45);
      hand = { x: flick.x + fwd.x * 30 * k, y: flick.y + fwd.y * 30 * k };
      alpha = 1 - k;
      press = 1;
      if (k >= 1) {
        this.demo = null;
        this.demoDone = true;
        this.scene.hero.classList.remove('is-demo');
      }
    }
    if (o.state === 'held') this.pointer = hand;
    const g = this.scene.ghost;
    if (g) {
      g.style.opacity = alpha.toFixed(3);
      g.style.transform = `translate3d(${hand.x.toFixed(1)}px, ${hand.y.toFixed(1)}px, 0) scale(${press.toFixed(3)})`;
    }
  }

  // ---- effects ------------------------------------------------------------

  private burst(at: Vec, n: number, speed: number, color: number): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.25 + Math.random() * 0.75);
      this.spawn(at.x, at.y, Math.cos(a) * s, Math.sin(a) * s, 0.5 + Math.random() * 0.6, 1.5 + Math.random() * 3, color, 3.2);
    }
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, drag: number): void {
    const cap = this.quality === 'high' ? 360 : 140;
    if (this.particles.length > cap) this.particles.shift();
    this.particles.push({ x, y, vx, vy, life, max: life, size, color, drag });
  }

  // ---- simulation ---------------------------------------------------------

  private frame = (now: number): void => {
    if (!this.onScreen || document.hidden) {
      this.raf = 0;
      return;
    }
    const dt = this.last ? Math.min((now - this.last) / 1000, 1 / 20) : 1 / 60;
    if (this.last) this.watchPerformance(now - this.last);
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

  /** Drop to the low tier if frames run long for a sustained stretch. */
  private watchPerformance(ms: number): void {
    if (this.quality === 'low') return;
    this.frameTimes.push(ms);
    if (this.frameTimes.length < 120) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes = [];
    if (avg > 24) {
      this.quality = 'low';
      this.scene.hero.dataset.quality = 'low';
      this.measure();
    }
  }

  private step(h: number): void {
    this.clock += h;
    this.idle += h;
    this.sinceStage += h;
    const stage = this.scene.stage;

    if (this.demo) this.stepDemo(h);

    for (const o of this.orbs) this.stepOrb(o, h);

    if (this.shipping) {
      this.shipping.t += h;
      if (this.shipping.t >= SHIP_BOOM) this.ship();
    }

    if (this.pulling && this.rope?.pinEnd) {
      const p = this.pulling;
      p.t += h;
      const pin = this.rope.pinEnd;
      let target = { x: this.pointer.x + p.offset.x, y: this.pointer.y + p.offset.y };
      if (p.autoFrom) {
        const k = p.t / 0.6;
        const e = k * k * k;
        target = { x: p.autoFrom.x + 20 * e, y: p.autoFrom.y + 260 * e };
      }
      const f = Math.min(1, h * 40);
      pin.x += (target.x - pin.x) * f;
      pin.y += (target.y - pin.y) * f;
      const dx = pin.x - this.cord.x;
      const dy = pin.y - this.cord.y;
      const d = Math.hypot(dx, dy) || 1;
      const stretch = Math.max(0, Math.min(1.6, d / this.rope.restLength - 1));
      const s01 = clamp01(stretch / (SNAP_TENSION - 1));
      this.rig.x.target = (dx / d) * stretch * 10;
      this.rig.y.target = (dy / d) * stretch * 10;
      this.rig.r.target = Math.max(-4, Math.min(4, (dx / d) * stretch * -2.5));
      // The light is being drawn out: the room dims with tension.
      this.pullDim.target = 1 - 0.6 * s01;
      const tick = Math.floor(s01 * 3);
      if (tick > p.ticks) {
        p.ticks = tick;
        this.buzz(5);
      }
      this.sfx.setTension(s01);
    }

    this.stageLight.forEach((l) => l.step(h));
    this.ambient.step(h);
    this.flood.step(h);
    this.pullDim.step(h);
    this.ropeAlpha.step(h);
    this.rig.x.step(h);
    this.rig.y.step(h);
    this.rig.r.step(h);
    this.rig.sx.step(h);
    this.rig.sy.step(h);

    if (this.rope) {
      this.rope.pinStart = { x: this.cord.x + this.rig.x.value, y: this.cord.y + this.rig.y.value };
      this.rope.step(h, 1600, 0.992);
      if (this.pulling && this.rope.tension() > SNAP_TENSION) this.snap();
    }
    for (const bit of this.ropeBits) bit.rope.step(h, 1600, 0.99);

    if (!this.busy) {
      const action = nextAutoAction({
        stage,
        busy: false,
        demoDone: this.demoDone,
        interacted: this.interacted,
        chaining: this.chaining,
        idle: this.idle,
        sinceStage: this.sinceStage,
      });
      if (action === 'demo') this.startDemo();
      else if (action === 'throw') {
        const next = nextOrb(stage);
        if (next !== null) {
          this.chaining = true;
          this.windup(this.orbs[next]);
        }
      }
    }
  }

  private stepOrb(o: Orb, h: number): void {
    switch (o.state) {
      case 'rack': {
        const isNext = canThrow(o.i, this.scene.stage);
        const amp = isNext ? 5 : 1.5;
        let target = {
          x: o.home.x + Math.sin(this.clock * 1.3 + o.i * 2.1) * amp * 0.6,
          y: o.home.y + Math.sin(this.clock * 1.9 + o.i * 1.3) * amp,
        };
        if (o.windup) {
          o.windup.t += h;
          const dx = o.windup.to.x - o.home.x;
          const dy = o.windup.to.y - o.home.y;
          const d = Math.hypot(dx, dy) || 1;
          target = { x: o.home.x - (dx / d) * 26, y: o.home.y - (dy / d) * 26 + 8 };
          o.spring.tune(320, 26);
          if (o.windup.t > 0.24) {
            o.windup = null;
            o.spring.tune(90, 12);
            this.launch(o, this.solvedThrow(o));
            break;
          }
        }
        o.spring.setTarget(target);
        o.spring.step(h);
        o.pos = { x: o.spring.x.value, y: o.spring.y.value };
        break;
      }
      case 'held':
        o.spring.setTarget(this.pointer);
        o.spring.step(h);
        o.pos = { x: o.spring.x.value, y: o.spring.y.value };
        break;
      case 'returning': {
        o.spring.setTarget(o.home);
        o.spring.step(h);
        o.pos = { x: o.spring.x.value, y: o.spring.y.value };
        const speed = Math.hypot(o.spring.x.velocity, o.spring.y.velocity);
        if (Math.hypot(o.pos.x - o.home.x, o.pos.y - o.home.y) < 3 && speed < 40) {
          o.state = 'rack';
          o.spring.tune(90, 12);
        }
        break;
      }
      case 'flying':
        this.fly(o, h);
        break;
      case 'fizzle':
        o.alpha -= h / 0.35;
        o.vel.y += this.gravity * 0.3 * h;
        o.pos.x += o.vel.x * h * 0.3;
        o.pos.y += o.vel.y * h * 0.3;
        if (o.alpha <= 0) {
          o.pos = { ...o.home };
          o.spring.set(o.home);
          o.alpha = 1;
          o.trail = [];
          o.scale.set(0);
          o.scale.target = 1;
          o.state = 'rack';
          this.burst(o.home, 12, 200, o.i);
        }
        break;
      case 'in':
        break;
    }
    o.scale.step(h);
    o.hover.step(h);
  }

  private fly(o: Orb, h: number): void {
    const v = o.vel;
    v.y += this.gravity * h;
    const drag = 1 - 0.15 * h;
    v.x *= drag;
    v.y *= drag;

    const b = this.product;
    const dx = b.x + b.w / 2 - o.pos.x;
    const dy = b.y + b.h / 2 - o.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const reach = Math.max(b.w, b.h) * 1.05;
    if (d < reach && dx * v.x + dy * v.y > 0) {
      const f = (1 - d / reach) * 5200 * h;
      v.x += (dx / d) * f;
      v.y += (dy / d) * f;
    }

    o.pos.x += v.x * h;
    o.pos.y += v.y * h;
    o.flightT += h;

    if (this.insideProduct(o.pos, this.orbR * 0.8)) return this.impact(o);

    const r = this.orbR;
    if (o.pos.x < r || o.pos.x > this.w - r) {
      o.pos.x = Math.max(r, Math.min(this.w - r, o.pos.x));
      v.x = -v.x * 0.55;
      o.bounces++;
      this.burst(o.pos, 8, 260, o.i);
    }
    if (o.pos.y > this.h - r) {
      o.pos.y = this.h - r;
      v.y = -v.y * 0.5;
      v.x *= 0.85;
      o.bounces++;
      this.burst(o.pos, 8, 260, o.i);
    }
    const speed = Math.hypot(v.x, v.y);
    if (o.flightT > 2.2 || o.bounces >= 4 || (o.bounces > 0 && speed < 260)) o.state = 'fizzle';
  }

  private perFrame(dt: number): void {
    const now = this.clock;
    const stage = this.scene.stage;

    for (const o of this.orbs) {
      const moving = o.state === 'flying' || o.state === 'returning' || o.state === 'held' || o.state === 'fizzle';
      if (moving) o.trail.push({ x: o.pos.x, y: o.pos.y, t: now });
      const maxAge = o.state === 'held' ? 0.1 : 0.2;
      while (o.trail.length && now - o.trail[0].t > maxAge) o.trail.shift();
      if (o.state === 'rack' || moving) {
        const rate = o.state === 'rack' ? (canThrow(o.i, stage) ? 7 : 1.5) : 60;
        if (Math.random() < rate * dt) {
          const a = Math.random() * Math.PI * 2;
          const rr = this.orbR * (0.4 + Math.random() * 0.9);
          const still = o.state === 'rack';
          const vx = still ? (Math.random() - 0.5) * 20 : -o.vel.x * 0.05 + (Math.random() - 0.5) * 60;
          const vy = still ? -20 - Math.random() * 30 : -o.vel.y * 0.05 + (Math.random() - 0.5) * 60;
          this.spawn(o.pos.x + Math.cos(a) * rr, o.pos.y + Math.sin(a) * rr, vx, vy, 0.5 + Math.random() * 0.7, 0.8 + Math.random() * 1.6, o.i, 1.2);
        }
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
    for (let i = this.effects.length - 1; i >= 0; i--) {
      this.effects[i].age += dt;
      if (this.effects[i].age >= this.effects[i].dur) this.effects.splice(i, 1);
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      this.flashes[i].age += dt;
      if (this.flashes[i].age >= this.flashes[i].dur) this.flashes.splice(i, 1);
    }
    for (let i = this.ropeBits.length - 1; i >= 0; i--) {
      this.ropeBits[i].life -= dt / 0.6;
      if (this.ropeBits[i].life <= 0) this.ropeBits.splice(i, 1);
    }

    const { hero } = this.scene;
    const next = nextOrb(stage);
    if (next !== null && !this.busy && (this.interacted || this.demoDone) && Math.min(this.idle, this.sinceStage) > 1.4) {
      hero.classList.add('hint-throw');
    } else if (next === null || this.busy) {
      hero.classList.remove('hint-throw');
    }
    if (stage >= 1 && !this.busy && this.idle > (stage >= SHIPPED ? 3 : 6) && this.sinceStage > 2.5) hero.classList.add('hint-pull');
    if (this.busy) hero.classList.remove('hint-pull');
    if (this.scene.hintThrow && next !== null) {
      const home = this.orbs[next].home;
      this.scene.hintThrow.style.setProperty('--hx', `${home.x.toFixed(0)}px`);
      this.scene.hintThrow.style.setProperty('--hy', `${home.y.toFixed(0)}px`);
    }

    const rig = `translate3d(${this.rig.x.value.toFixed(2)}px, ${this.rig.y.value.toFixed(2)}px, 0) rotate(${this.rig.r.value.toFixed(3)}deg) scale(${this.rig.sx.value.toFixed(4)}, ${this.rig.sy.value.toFixed(4)})`;
    if (rig !== this.lastRig) {
      this.lastRig = rig;
      this.scene.rig.style.transform = rig;
    }
  }

  // ---- lighting -----------------------------------------------------------

  private lights(): PointLight[] {
    const lights: PointLight[] = [];
    const dim = this.pullDim.value;
    for (const o of this.orbs) {
      if (o.state === 'in') continue;
      const inRack = o.state === 'rack' && !o.windup;
      const base = inRack ? (canThrow(o.i, this.scene.stage) ? 0.9 : 0.55) : 1.05;
      lights.push({
        x: o.pos.x,
        y: o.pos.y,
        z: inRack ? 90 : 130,
        radius: this.orbLightR * (inRack ? 1 : 0.85) * Math.max(0, o.scale.value),
        rgb: DISCIPLINES[o.i].rgb,
        intensity: (base + o.hover.value * 0.25) * o.alpha * dim,
      });
    }
    const c = this.productCenter();
    const offsets = [
      { x: -0.22, y: -0.18 },
      { x: 0.24, y: -0.08 },
      { x: 0, y: 0.26 },
    ];
    this.stageLight.forEach((l, k) => {
      let v = l.value;
      if (v <= 0.01) return;
      // A bulb warming up: brief irregular flicker after the hit.
      const age = this.clock - this.stageLitAt[k];
      if (age < 0.4) v *= 0.75 + 0.25 * Math.abs(Math.sin(age * 90 + k));
      if (this.shipping && this.shipping.t > SHIP_BUILDUP) v *= 1 + 0.5 * ((this.shipping.t - SHIP_BUILDUP) / (SHIP_BOOM - SHIP_BUILDUP));
      lights.push({
        x: c.x + offsets[k].x * this.product.w,
        y: c.y + offsets[k].y * this.product.h,
        z: 160,
        radius: this.productLightR,
        rgb: DISCIPLINES[k].rgb,
        intensity: 0.85 * v * dim,
        inside: this.product,
      });
    });
    for (const f of this.flashes) {
      const t = f.age / f.dur;
      lights.push({ x: f.x, y: f.y, z: 140, radius: f.radius, rgb: f.rgb, intensity: f.peak * (1 - t) * (1 - t) * dim, inside: this.product });
    }
    return lights;
  }

  private renderLighting(): void {
    const stage = this.scene.stage;
    const settled =
      stage >= SHIPPED &&
      !this.pulling &&
      this.flashes.length === 0 &&
      this.ambient.value > 0.995 &&
      this.pullDim.value > 0.995 &&
      this.flood.value >= this.flood.target * 0.98;
    if (settled !== !this.lightmapOn) {
      this.lightmapOn = !settled;
      this.scene.hero.classList.toggle('is-lightmap-off', settled);
    }

    const lights = this.lights();
    // Key light for the headline's CSS shadow: the brightest source at the type.
    let key: PointLight | null = null;
    let keyI = 0;
    for (const l of lights) {
      const v = Lightmap.at(this.headlineC, l);
      if (v > keyI) {
        keyI = v;
        key = l;
      }
    }
    if (key) {
      const dx = this.headlineC.x - key.x;
      const dy = this.headlineC.y - key.y;
      const d = Math.hypot(dx, dy) || 1;
      const len = Math.min(14, 4 + keyI * 10);
      const shadow = `${((dx / d) * len).toFixed(1)}px ${((dy / d) * len).toFixed(1)}px ${(6 + d / 80).toFixed(0)}px`;
      if (shadow !== this.lastShadow) {
        this.lastShadow = shadow;
        const [sx, sy, sb] = shadow.split(' ');
        this.scene.hero.style.setProperty('--rl-tsx', sx);
        this.scene.hero.style.setProperty('--rl-tsy', sy);
        this.scene.hero.style.setProperty('--rl-tsb', sb);
      }
    }

    const amb = this.ambient.value * this.pullDim.value;
    if (Math.abs(amb - this.lastAmb) > 0.004) {
      this.lastAmb = amb;
      this.scene.setAmbient(amb);
    }
    if (this.scene.hero.classList.contains('is-booting')) this.scene.hero.classList.remove('is-booting');
    // Pulling the cord draws the flood back toward the product.
    const r = this.flood.value * this.pullDim.value * this.pullDim.value;
    const flood = r > 1 ? { x: this.floodCenter.x, y: this.floodCenter.y, r } : null;

    // The top bar floats above the light map; flip its ink when the light behind it gets bright.
    const sides: Vec[] = [this.topC, { x: this.w - this.topC.x, y: this.topC.y }];
    sides.forEach((p, i) => {
      let v = amb;
      for (const l of lights) v += Lightmap.at(p, l);
      if (flood && Math.hypot(p.x - flood.x, p.y - flood.y) < flood.r - 160) v = 1;
      const lit = !this.lightmapOn || v > 0.5;
      if (lit !== this.topLit[i]) {
        this.topLit[i] = lit;
        this.scene.hero.classList.toggle(i ? 'is-top-lit-r' : 'is-top-lit-l', lit);
      }
    });
    if (!this.lightmapOn) return;
    this.lightmap.render([amb * 0.96, amb * 0.97, amb * 1.04], lights, this.occluders, flood);
  }

  // ---- rendering ----------------------------------------------------------

  private render(): void {
    this.renderLighting();

    const ctx = this.fx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.globalCompositeOperation = 'lighter';

    // Bloom around the lit product: the card is the lamp.
    const stage = this.scene.stage;
    const p = this.product;
    const pad = 60;
    this.stageLight.forEach((l, k) => {
      const rim = this.sprites[k].rim;
      if (!rim || l.value < 0.02 || stage >= SHIPPED) return;
      ctx.globalAlpha = 0.32 * l.value * this.pullDim.value;
      ctx.drawImage(rim, p.x - pad + this.rig.x.value, p.y - pad + this.rig.y.value, p.w + pad * 2, p.h + pad * 2);
    });
    if (stage >= SHIPPED && this.rimWhite) {
      ctx.globalAlpha = 0.22 * this.pullDim.value;
      ctx.drawImage(this.rimWhite, p.x - pad + this.rig.x.value, p.y - pad + this.rig.y.value, p.w + pad * 2, p.h + pad * 2);
    }
    ctx.globalAlpha = 1;

    for (const o of this.orbs) this.drawTrail(o);

    for (const pt of this.particles) {
      const k = pt.life / pt.max;
      const size = pt.size * 6 * (0.4 + 0.6 * k);
      ctx.globalAlpha = Math.min(1, k * 1.4);
      ctx.drawImage(this.sprites[pt.color]?.dot ?? this.whiteDot, pt.x - size / 2, pt.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;

    for (const o of this.orbs) this.drawOrb(o);
    if (this.shipping && this.shipping.t > SHIP_BUILDUP) this.drawOrbit();

    for (const e of this.effects) {
      if (e.age < 0) continue;
      const t = e.age / e.dur;
      ctx.strokeStyle = rgbCss(DISCIPLINES[e.color].rgb, (1 - t) * 0.8);
      ctx.lineWidth = 3 * (1 - t) + 0.5;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.size * easeOutCubic(t), 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = 'source-over';
    if (this.rope) this.drawRope(this.rope, this.ropeAlpha.value, true);
    for (const bit of this.ropeBits) this.drawRope(bit.rope, bit.life, false);
  }

  private drawTrail(o: Orb): void {
    if (o.trail.length < 2) return;
    const ctx = this.fx;
    const n = o.trail.length;
    const rgb = DISCIPLINES[o.i].rgb;
    ctx.lineCap = 'round';
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < n; i++) {
        const k = i / (n - 1);
        const a = o.trail[i - 1];
        const b = o.trail[i];
        ctx.strokeStyle = pass === 0 ? rgbCss(rgb, 0.22 * k * o.alpha) : `rgba(255,250,240,${0.75 * k * k * o.alpha})`;
        ctx.lineWidth = (pass === 0 ? this.orbR * 2.2 : this.orbR * 0.9) * k * o.scale.value;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  private drawOrb(o: Orb): void {
    if (o.state === 'in') return;
    const ctx = this.fx;
    const sp = this.sprites[o.i];
    const isNext = canThrow(o.i, this.scene.stage) || o.state !== 'rack';
    const s = Math.max(0, o.scale.value) * (1 + o.hover.value * 0.12);
    const pulse = 1 + Math.sin(this.clock * 3.2 + o.i) * 0.04;
    const vel = o.state === 'flying' || o.state === 'fizzle' ? o.vel : { x: o.spring.x.velocity, y: o.spring.y.velocity };
    const st = stretchFor(vel);

    const halo = this.orbR * (isNext ? 7 : 5) * s * pulse;
    ctx.globalAlpha = Math.max(0, o.alpha) * (isNext ? 1 : 0.6);
    ctx.drawImage(sp.halo, o.pos.x - halo / 2, o.pos.y - halo / 2, halo, halo);

    const core = this.orbR * 2.8 * s;
    ctx.save();
    ctx.translate(o.pos.x, o.pos.y);
    ctx.rotate(st.angle);
    // Windup squashes against the draw-back; flight stretches along travel.
    const squash = o.windup ? 0.82 : 1;
    ctx.scale(st.sx / squash, st.sy * squash);
    ctx.drawImage(sp.core, -core / 2, -core / 2, core, core);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** Ship build-up: the three lights orbit inside the card, then fuse. */
  private drawOrbit(): void {
    if (!this.shipping) return;
    const ctx = this.fx;
    const t = (this.shipping.t - SHIP_BUILDUP) / (SHIP_BOOM - SHIP_BUILDUP);
    const c = this.productCenter();
    const r = lerp(Math.min(this.product.w, this.product.h) * 0.36, 0, easeInOut(t));
    const spin = this.shipping.t * (4 + t * 16);
    for (let k = 0; k < 3; k++) {
      const a = spin + (k * Math.PI * 2) / 3;
      const p = { x: c.x + Math.cos(a) * r + this.rig.x.value, y: c.y + Math.sin(a) * r * 0.7 + this.rig.y.value };
      const trail = this.orbit[k];
      trail.push(p);
      if (trail.length > 10) trail.shift();
      trail.forEach((q, i) => {
        const size = this.orbR * (1.2 + (i / trail.length) * 2.2) * (1 + t);
        ctx.globalAlpha = (i / trail.length) * 0.9;
        ctx.drawImage(this.sprites[k].core, q.x - size / 2, q.y - size / 2, size, size);
      });
    }
    ctx.globalAlpha = 1;
    if (t > 0.85) {
      const g = (t - 0.85) / 0.15;
      const size = this.orbR * 10 * g;
      ctx.drawImage(this.whiteDot, c.x - size / 2, c.y - size / 2, size, size);
    }
    if (t >= 0.999) this.orbit = [[], [], []];
  }

  private drawRope(rope: Rope, alpha: number, bead: boolean): void {
    const ctx = this.fx;
    const pts = rope.points;
    if (alpha <= 0.01 || pts.length < 2) return;
    const rgb = mixedLight(Math.max(1, this.scene.stage) as Stage);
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
    ctx.save();
    ctx.translate(1, 2);
    path();
    ctx.strokeStyle = 'rgba(0,0,0,0.16)';
    ctx.lineWidth = width + 1;
    ctx.stroke();
    ctx.restore();
    path();
    ctx.strokeStyle = rgbCss(rgb, 0.35 + hot * 0.4);
    ctx.lineWidth = width * 3.5 + hot * 4;
    ctx.stroke();
    path();
    ctx.strokeStyle = rgbCss(rgb, 1);
    ctx.lineWidth = width;
    ctx.stroke();
    path();
    ctx.strokeStyle = `rgba(255,255,255,${0.5 + hot * 0.5})`;
    ctx.lineWidth = Math.max(0.6, width * 0.4);
    ctx.stroke();

    if (bead) {
      const e = rope.end;
      const r = 6 + hot * 2.5;
      ctx.globalCompositeOperation = 'lighter';
      const size = r * 7;
      ctx.drawImage(this.whiteDot, e.x - size / 2, e.y - size / 2, size, size);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = rgbCss(rgb, 1);
      ctx.beginPath();
      ctx.arc(e.x, e.y, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.2)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

function vlerp(a: Vec, b: Vec, t: number): Vec {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function makeGlow(hex: string, size: number, core: number, mid: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const rgb = hexRgb(hex);
  const r = size / 2;
  const g = ctx.createRadialGradient(r, r, 0, r, r, r);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(core * 0.6, 'rgba(255,253,245,1)');
  g.addColorStop(core, rgbCss(rgb, 0.95));
  g.addColorStop(mid * 0.7, rgbCss(rgb, 0.3));
  g.addColorStop(1, rgbCss(rgb, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

/** A soft glow ring around a card-sized rect (bloom), hollow so it never washes the UI. */
function makeRim(w: number, h: number, hex: string): HTMLCanvasElement | null {
  if (!hex || w < 2 || h < 2) return null;
  const pad = 60;
  const scale = 0.5;
  const c = document.createElement('canvas');
  c.width = Math.round((w + pad * 2) * scale);
  c.height = Math.round((h + pad * 2) * scale);
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.shadowColor = hex;
  ctx.shadowBlur = 50 * scale * 2;
  ctx.fillStyle = hex;
  ctx.fillRect(pad, pad, w, h);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.shadowBlur = 0;
  ctx.fillRect(pad + 2, pad + 2, w - 4, h - 4);
  return c;
}

/** Mount the hero; swaps between motion and static modes with the OS setting. */
export function initRelight(hero: HTMLElement): () => void {
  const scene = new Scene(hero);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let mode: Mode | null = null;

  const apply = () => {
    mode?.destroy();
    if (reduce.matches) {
      scene.setStage(SHIPPED, null, true);
      mode = new StaticMode(scene);
    } else {
      mode = new MotionMode(scene);
    }
  };
  apply();
  reduce.addEventListener('change', apply);
  hero.classList.add('is-ready');

  return () => {
    reduce.removeEventListener('change', apply);
    mode?.destroy();
  };
}
