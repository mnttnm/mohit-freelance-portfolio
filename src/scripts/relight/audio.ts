// Synthesized sound for /lab/relight. No files, nothing loads until the
// visitor turns sound on (that click is also the gesture browsers require).

// C major, one note per discipline; ship plays the full chord an octave up.
const NOTES = [523.25, 659.25, 783.99];

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private tension: { osc: OscillatorNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  enabled = false;

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (on && !this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.32;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (on) void this.ctx?.resume();
    if (!on) this.stopTension();
  }

  private ready(): { ctx: AudioContext; out: GainNode } | null {
    if (!this.enabled || !this.ctx || !this.master) return null;
    return { ctx: this.ctx, out: this.master };
  }

  /** Airy whoosh; brighter for faster throws. */
  whoosh(speed: number): void {
    const a = this.ready();
    if (!a || !this.noise) return;
    const { ctx, out } = a;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.2;
    const top = 600 + Math.min(1, speed / 3000) * 2200;
    bp.frequency.setValueAtTime(top * 0.4, t);
    bp.frequency.exponentialRampToValueAtTime(top, t + 0.12);
    bp.frequency.exponentialRampToValueAtTime(top * 0.3, t + 0.45);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.35, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    src.connect(bp).connect(g).connect(out);
    src.start(t);
    src.stop(t + 0.55);
  }

  /** A soft bell for each discipline: together the three make a chord. */
  impact(index: number): void {
    const a = this.ready();
    if (!a) return;
    this.bell(NOTES[index] ?? NOTES[0], 0, 0.5, 1.6);
    this.thump(0.25);
  }

  ship(): void {
    const a = this.ready();
    if (!a) return;
    NOTES.forEach((f, i) => this.bell(f * 2, i * 0.07, 0.32, 2.6));
    this.bell(NOTES[0] * 4, 0.24, 0.16, 3);
    this.thump(0.45);
  }

  snap(): void {
    const a = this.ready();
    if (!a || !this.noise) return;
    const { ctx, out } = a;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    src.connect(hp).connect(g).connect(out);
    src.start(t);
    src.stop(t + 0.08);
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(320, t);
    osc.frequency.exponentialRampToValueAtTime(55, t + 0.25);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.4, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(og).connect(out);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  /** A held, rising tone while the cord is under tension (0 = slack). */
  setTension(stretch: number): void {
    const a = this.ready();
    if (!a) return;
    const { ctx, out } = a;
    if (!this.tension) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 900;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(filter).connect(gain).connect(out);
      osc.start();
      this.tension = { osc, gain, filter };
    }
    const t = ctx.currentTime;
    const s = Math.max(0, Math.min(1, stretch));
    this.tension.osc.frequency.setTargetAtTime(110 + s * 330, t, 0.03);
    this.tension.gain.gain.setTargetAtTime(s * 0.12, t, 0.04);
  }

  stopTension(): void {
    if (!this.tension || !this.ctx) return;
    const { osc, gain } = this.tension;
    gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    osc.stop(this.ctx.currentTime + 0.2);
    this.tension = null;
  }

  private bell(freq: number, delay: number, level: number, decay: number): void {
    const a = this.ready();
    if (!a) return;
    const { ctx, out } = a;
    const t = ctx.currentTime + delay;
    for (const [mult, amp] of [
      [1, 1],
      [2.01, 0.35],
      [3.02, 0.12],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(level * amp * 0.3, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0005, t + decay / mult);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + decay);
    }
  }

  private thump(level: number): void {
    const a = this.ready();
    if (!a) return;
    const { ctx, out } = a;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.25);
  }
}
