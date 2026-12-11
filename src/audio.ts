/**
 * Round 9 — the WebAudio feel layer (PLAN §5 item 9): a wind bed, footsteps,
 * worm rumble/roar and a storm howl. Everything is synthesised from one noise
 * buffer and a couple of oscillators — zero samples, zero dependencies — and
 * the context wakes on the first user gesture (house rule: no audio before a
 * gesture).
 *
 * The beds are continuous sources whose gains are driven per frame from the
 * game state (`setLevels`): the wind breathes in both modes (louder inside),
 * the howl rides the storm intensity, the rumble rides the worm's proximity.
 * Footsteps and roars are one-shot events.
 */

export interface AudioLevels {
  /** 0..1 storm intensity. */
  storm: number;
  /** true in the inside view (the wind bites harder at ground level). */
  inside: boolean;
  /** 0..1 worm closeness (1 = at the player); 0 while idle/submerged. */
  worm: number;
}

/** One noise source + filter + gain chain, used for wind, howl and steps. */
interface NoiseBed {
  readonly gain: GainNode;
  readonly filter: BiquadFilterNode;
}

class Synth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private wind: NoiseBed | null = null;
  private howl: NoiseBed | null = null;
  private rumble: GainNode | null = null;
  private gustLfo: OscillatorNode | null = null;
  private howlLfo: OscillatorNode | null = null;
  private woken = false;

  /** Create/resume the context; safe to call on every gesture. */
  wake(): void {
    if (this.ctx !== null) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor === undefined) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    // One 2 s noise buffer, shared by every bed.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // Pink-ish: leaky integrator of white noise.
      const w = Math.random() * 2 - 1;
      last = 0.97 * last + 0.03 * w;
      data[i] = last * 3.5;
    }
    this.noise = buf;

    this.wind = this.bed(240, 'lowpass', 0.6);
    this.howl = this.bed(700, 'bandpass', 1.1);

    // Worm rumble: two detuned lows under a slow tremolo.
    const rg = ctx.createGain();
    rg.gain.value = 0;
    rg.connect(this.master);
    const o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.value = 27;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = 41.3;
    const trem = ctx.createOscillator();
    trem.type = 'sine';
    trem.frequency.value = 6.3;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0.35;
    trem.connect(tremDepth);
    tremDepth.connect(rg.gain);
    o1.connect(rg);
    o2.connect(rg);
    o1.start();
    o2.start();
    trem.start();
    this.rumble = rg;

    // Gusts: slow LFOs on the wind and howl filter frequencies.
    this.gustLfo = ctx.createOscillator();
    this.gustLfo.frequency.value = 0.11;
    const gustDepth = ctx.createGain();
    gustDepth.gain.value = 90;
    this.gustLfo.connect(gustDepth);
    gustDepth.connect(this.wind.filter.frequency);
    this.gustLfo.start();
    this.howlLfo = ctx.createOscillator();
    this.howlLfo.frequency.value = 0.23;
    const howlDepth = ctx.createGain();
    howlDepth.gain.value = 260;
    this.howlLfo.connect(howlDepth);
    howlDepth.connect(this.howl.filter.frequency);
    this.howlLfo.start();
    this.woken = true;
  }

  private bed(freq: number, type: BiquadFilterType, q: number): NoiseBed {
    const ctx = this.ctx;
    const master = this.master;
    const noise = this.noise;
    if (ctx === null || master === null || noise === null) throw new Error('audio not woken');
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start();
    return { gain, filter };
  }

  /** Per-frame levels; gains ramp so nothing clicks. */
  setLevels(l: AudioLevels): void {
    const ctx = this.ctx;
    if (ctx === null || this.wind === null || this.howl === null || this.rumble === null) return;
    const t = ctx.currentTime;
    const ramp = (p: AudioParam, v: number): void => {
      p.setTargetAtTime(v, t, 0.25);
    };
    ramp(this.wind.gain.gain, l.inside ? 0.16 : 0.05 + 0.06 * l.storm);
    ramp(this.howl.gain.gain, 0.3 * l.storm);
    ramp(this.rumble.gain, 0.5 * l.worm);
  }

  /** A footstep: short low-passed noise tick with a fast decay. */
  step(): void {
    const ctx = this.ctx;
    const master = this.master;
    const noise = this.noise;
    if (ctx === null || master === null || noise === null) return;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 750 + Math.random() * 350;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.11, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t, Math.random());
    src.stop(t + 0.16);
  }

  /** The worm's roar: a detuned saw swell + noise crackle, ~1.4 s. */
  roar(): void {
    const ctx = this.ctx;
    const master = this.master;
    const noise = this.noise;
    if (ctx === null || master === null || noise === null) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.4, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    g.connect(master);
    for (const f of [52, 78.5]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.6, t + 1.4);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      o.connect(lp);
      lp.connect(g);
      o.start(t);
      o.stop(t + 1.5);
    }
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.8;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.12, t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    src.connect(bp);
    bp.connect(cg);
    cg.connect(g);
    src.start(t, Math.random());
    src.stop(t + 1);
  }

  get wokenOk(): boolean {
    return this.woken;
  }
}

/** The single synth instance the app drives. */
export const audio = new Synth();