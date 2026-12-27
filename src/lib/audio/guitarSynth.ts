/**
 * Lightweight Web Audio Plucked Guitar Synthesizer + Metronome Click
 * Plays TAB notes cleanly in sync with the audio clock or on fretboard click.
 */

export class GuitarSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.55;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setVolume(v: number) {
    if (this.masterGain) {
      this.masterGain.gain.value = Math.max(0, Math.min(1, v));
    }
  }

  public playGuitarNote(
    midi: number,
    durationSec = 0.45,
    velocity = 0.75,
    bendSemitones = 0
  ) {
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const dur = Math.min(2.4, Math.max(0.12, durationSec));

    // Dual-oscillator warm plucked guitar voice (triangle body + filtered sawtooth string)
    const oscBody = ctx.createOscillator();
    const oscBright = ctx.createOscillator();
    oscBody.type = "triangle";
    oscBright.type = "sawtooth";
    oscBody.frequency.setValueAtTime(freq, now);
    oscBright.frequency.setValueAtTime(freq, now);

    if (bendSemitones > 0) {
      const targetFreq = freq * Math.pow(2, bendSemitones / 12);
      oscBody.frequency.exponentialRampToValueAtTime(targetFreq, now + Math.min(0.18, dur * 0.5));
      oscBright.frequency.exponentialRampToValueAtTime(targetFreq, now + Math.min(0.18, dur * 0.5));
    }

    // Low-pass filter envelope simulates string pick attack decaying to warm sustain
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(5200, freq * 7), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 2.1), now + dur);
    filter.Q.value = 1.1;

    const env = ctx.createGain();
    const peak = Math.min(0.42, Math.max(0.08, velocity * 0.34));
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.008);
    env.gain.exponentialRampToValueAtTime(peak * 0.45, now + Math.min(0.14, dur * 0.35));
    env.gain.exponentialRampToValueAtTime(0.0008, now + dur + 0.08);

    const brightMix = ctx.createGain();
    brightMix.gain.value = 0.38;

    oscBody.connect(filter);
    oscBright.connect(brightMix);
    brightMix.connect(filter);
    filter.connect(env);
    env.connect(this.masterGain);

    oscBody.start(now);
    oscBright.start(now);
    oscBody.stop(now + dur + 0.1);
    oscBright.stop(now + dur + 0.1);
  }

  public playMetronomeClick(accent: boolean) {
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    env.gain.setValueAtTime(accent ? 0.22 : 0.12, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public dispose() {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
    }
  }
}
