import { describe, expect, it } from 'vitest';
import {
  TIMING,
  ambientFor,
  canThrow,
  mixedLight,
  nextAutoAction,
  nextOrb,
  type AutoInput,
} from '../../src/scripts/relight/story';

const base = (over: Partial<AutoInput> = {}): AutoInput => ({
  stage: 0,
  busy: false,
  demoDone: false,
  interacted: false,
  chaining: false,
  idle: 0,
  sinceStage: 0,
  ...over,
});

describe('relight story', () => {
  it('only the next discipline can be thrown', () => {
    expect(nextOrb(0)).toBe(0);
    expect(nextOrb(1)).toBe(1);
    expect(nextOrb(2)).toBe(2);
    expect(nextOrb(3)).toBeNull();
    expect(nextOrb(4)).toBeNull();
    expect(canThrow(0, 0)).toBe(true);
    expect(canThrow(1, 0)).toBe(false);
    expect(canThrow(1, 1)).toBe(true);
    expect(canThrow(2, 3)).toBe(false);
  });

  it('ambient climbs with each stage and saturates on ship', () => {
    expect(ambientFor(0)).toBeLessThan(ambientFor(1));
    expect(ambientFor(3)).toBeLessThan(ambientFor(4));
    expect(ambientFor(4)).toBe(1);
  });

  it('mixedLight averages lit disciplines, then warms on ship', () => {
    expect(mixedLight(0)).toEqual([1, 1, 1]);
    const design = mixedLight(1);
    expect(design[0]).toBeGreaterThan(design[2]);
    const shipped = mixedLight(4);
    expect(shipped[0]).toBe(1);
    expect(shipped[2]).toBeLessThan(1);
  });

  it('shows the ghost demo once, then waits for the visitor', () => {
    expect(nextAutoAction(base({ idle: TIMING.demoAt - 0.1 }))).toBeNull();
    expect(nextAutoAction(base({ idle: TIMING.demoAt }))).toBe('demo');
    expect(nextAutoAction(base({ demoDone: true, sinceStage: TIMING.yourTurn }))).toBe('throw');
  });

  it('never autoplays while busy or after QA is lit', () => {
    expect(nextAutoAction(base({ idle: 99, busy: true }))).toBeNull();
    expect(nextAutoAction(base({ stage: 3, idle: 99, sinceStage: 99 }))).toBeNull();
    expect(nextAutoAction(base({ stage: 4, idle: 99, sinceStage: 99 }))).toBeNull();
  });

  it('chains self-throws on autoGap once it has started finishing', () => {
    expect(
      nextAutoAction(
        base({ stage: 1, demoDone: true, chaining: true, sinceStage: TIMING.autoGap - 0.05 }),
      ),
    ).toBeNull();
    expect(
      nextAutoAction(base({ stage: 1, demoDone: true, chaining: true, sinceStage: TIMING.autoGap })),
    ).toBe('throw');
  });

  it('resumes after the visitor goes idle', () => {
    expect(
      nextAutoAction(
        base({
          stage: 1,
          demoDone: true,
          interacted: true,
          idle: TIMING.idleResume - 0.1,
          sinceStage: TIMING.idleResume,
        }),
      ),
    ).toBeNull();
    expect(
      nextAutoAction(
        base({
          stage: 1,
          demoDone: true,
          interacted: true,
          idle: TIMING.idleResume,
          sinceStage: TIMING.idleResume,
        }),
      ),
    ).toBe('throw');
  });
});
