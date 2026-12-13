// The narrative half of /lab/relight, kept free of DOM and canvas so it can be
// unit-tested: which stage the product is in, which light comes next, and when
// the hero should demonstrate or finish the build on its own.

export const STAGES = ['sketch', 'design', 'code', 'qa', 'shipped'] as const;
export type Stage = 0 | 1 | 2 | 3 | 4;
export const SHIPPED: Stage = 4;

export interface Discipline {
  key: 'design' | 'code' | 'qa';
  label: string;
  /** Light colour, 0–1 linear-ish RGB, used by the light map. */
  rgb: [number, number, number];
  /** Same colour as hex for sprites and CSS. Decorative, not brand palette. */
  hex: string;
}

// Mohit's offer is literally "design, engineering, and QA/automation by one
// person": one light per discipline, thrown in the order he works.
export const DISCIPLINES: Discipline[] = [
  { key: 'design', label: 'Design', rgb: [1, 0.76, 0.42], hex: '#ffc26b' },
  { key: 'code', label: 'Code', rgb: [0.45, 0.72, 1], hex: '#73b8ff' },
  { key: 'qa', label: 'QA', rgb: [0.46, 0.95, 0.66], hex: '#76f2a8' },
];

/** The next light to throw, or null once all three are in. */
export function nextOrb(stage: Stage): number | null {
  return stage < 3 ? stage : null;
}

export function canThrow(orb: number, stage: Stage): boolean {
  return nextOrb(stage) === orb;
}

/** Base room light before any orb or product light is added. */
export function ambientFor(stage: Stage): number {
  return [0.07, 0.15, 0.22, 0.3, 1][stage];
}

/** Average of the lit disciplines' colours; tints the product's glow. */
export function mixedLight(stage: Stage): [number, number, number] {
  const lit = DISCIPLINES.slice(0, Math.min(stage, 3));
  if (!lit.length) return [1, 1, 1];
  if (stage >= SHIPPED) return [1, 0.97, 0.92];
  const sum = lit.reduce<[number, number, number]>((a, d) => [a[0] + d.rgb[0], a[1] + d.rgb[1], a[2] + d.rgb[2]], [0, 0, 0]);
  return [sum[0] / lit.length, sum[1] / lit.length, sum[2] / lit.length];
}

export function announcement(stage: Stage): string {
  return [
    'Lights off. The product is a pencil sketch.',
    'Design light in: the sketch becomes a designed screen with real type, colour and spacing.',
    'Code light in: the design is now working software with live data.',
    'QA light in: automated checks run across the product.',
    'Shipped: Slicely is live at slicely-ai.vercel.app and the page lights up.',
  ][stage];
}

// ---- Autoplay -------------------------------------------------------------

export const TIMING = {
  /** First-time visitors see a ghost hand throw the first light. */
  demoAt: 2,
  /** After the demo, how long the visitor gets to try before it finishes itself. */
  yourTurn: 3.5,
  /** Gap between self-throws once autoplay is finishing the build. */
  autoGap: 1.25,
  /** After any interaction, idle time before autoplay resumes. */
  idleResume: 8,
};

export interface AutoInput {
  stage: Stage;
  /** Something is already moving: a throw, pull, reset or the ship sequence. */
  busy: boolean;
  demoDone: boolean;
  /** The visitor has touched, clicked or keyed at the hero. */
  interacted: boolean;
  /** Autoplay threw the last light, so the next one follows on autoGap. */
  chaining: boolean;
  /** Seconds since the last interaction. */
  idle: number;
  /** Seconds since the stage last changed. */
  sinceStage: number;
}

export type AutoAction = 'demo' | 'throw' | null;

/**
 * The page must never stay dark: whatever the visitor does, an idle hero
 * finishes the build so the real palette and the CTA come back.
 */
export function nextAutoAction(s: AutoInput): AutoAction {
  if (s.stage >= 3 || s.busy) return null;
  if (s.stage === 0 && !s.interacted && !s.demoDone) {
    return s.idle >= TIMING.demoAt ? 'demo' : null;
  }
  if (s.chaining) return s.sinceStage >= TIMING.autoGap ? 'throw' : null;
  if (!s.interacted) return s.sinceStage >= TIMING.yourTurn ? 'throw' : null;
  return s.idle >= TIMING.idleResume && s.sinceStage >= TIMING.idleResume ? 'throw' : null;
}
