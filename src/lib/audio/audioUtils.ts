/**
 * Core Web Audio utility functions for resampling, slicing,
 * waveform peak computation, WAV encoding, and demo song synthesis.
 */

export function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  // Detect iPadOS requesting desktop site
  if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) return true;
  return false;
}

export async function decodeAudioArrayBuffer(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    // Pass arrayBuffer directly (zero-copy) to avoid doubling 50-150MB iPhone screen recordings in RAM
    return await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close().catch(() => {});
  }
}

export function sliceAudioBuffer(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number
): AudioBuffer {
  const sr = buffer.sampleRate;
  const safeStart = Math.max(0, Math.min(startSec, buffer.duration));
  const safeEnd =
    endSec > safeStart ? Math.min(endSec, buffer.duration) : buffer.duration;
  const startSample = Math.floor(safeStart * sr);
  const endSample = Math.max(startSample + 1, Math.floor(safeEnd * sr));
  const frameCount = endSample - startSample;

  const ctx = new OfflineAudioContext(buffer.numberOfChannels, frameCount, sr);
  const sliced = ctx.createBuffer(buffer.numberOfChannels, frameCount, sr);

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = sliced.getChannelData(ch);
    dst.set(src.subarray(startSample, endSample));
  }
  return sliced;
}

export async function resampleAudioBuffer(
  buffer: AudioBuffer,
  targetSampleRate: number,
  targetChannels: 1 | 2
): Promise<AudioBuffer> {
  if (
    buffer.sampleRate === targetSampleRate &&
    buffer.numberOfChannels === targetChannels
  ) {
    return buffer;
  }

  const length = Math.max(1, Math.ceil(buffer.duration * targetSampleRate));
  const offline = new OfflineAudioContext(targetChannels, length, targetSampleRate);
  const source = offline.createBufferSource();

  if (targetChannels === 2 && buffer.numberOfChannels === 1) {
    const stereo = offline.createBuffer(2, buffer.length, buffer.sampleRate);
    const mono = buffer.getChannelData(0);
    stereo.getChannelData(0).set(mono);
    stereo.getChannelData(1).set(mono);
    source.buffer = stereo;
  } else {
    source.buffer = buffer;
  }

  source.connect(offline.destination);
  source.start(0);
  return await offline.startRendering();
}

export function computeWaveformPeaks(buffer: AudioBuffer, bars = 180): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const total = ch0.length;
  const step = Math.max(1, Math.floor(total / bars));
  const peaks: number[] = new Array(bars).fill(0);
  let maxPeak = 0.001;

  for (let i = 0; i < bars; i++) {
    const start = i * step;
    const end = Math.min(total, start + step);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 128));
    for (let j = start; j < end; j += stride) {
      const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
      if (v > peak) peak = v;
    }
    peaks[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  return peaks.map((p) => Number(Math.min(1, p / maxPeak).toFixed(3)));
}

export function createAudioBufferFromChannels(
  channels: Float32Array[],
  sampleRate: number
): AudioBuffer {
  const length = channels[0]?.length ?? 1;
  const offline = new OfflineAudioContext(channels.length, length, sampleRate);
  const out = offline.createBuffer(channels.length, length, sampleRate);
  for (let c = 0; c < channels.length; c++) {
    out.getChannelData(c).set(channels[c]);
  }
  return out;
}

/**
 * Encodes an AudioBuffer to a 16-bit PCM WAV Blob.
 * Downsampling to 22050Hz mono keeps saved stems compact (~2.6 MB per minute) for Supabase Storage.
 */
export async function encodeWavBlob(
  buffer: AudioBuffer,
  options?: { sampleRate?: number; mono?: boolean }
): Promise<Blob> {
  const targetRate = options?.sampleRate ?? buffer.sampleRate;
  const targetCh: 1 | 2 = options?.mono ? 1 : buffer.numberOfChannels > 1 ? 2 : 1;
  const prepared = await resampleAudioBuffer(buffer, targetRate, targetCh);

  const numChannels = prepared.numberOfChannels;
  const length = prepared.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const channelData: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channelData.push(prepared.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channelData[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

/**
 * Generates a realistic 18-second stereo multi-instrument demo track
 * (Drums + Bass + Clean/Crunch Electric Guitar Riff in E Minor @ 112 BPM)
 * so users can test the full Separation -> Basic Pitch -> Synced TAB pipeline in 1 click.
 */
export async function generateDemoTrackAudioBuffer(): Promise<{
  buffer: AudioBuffer;
  title: string;
  artist: string;
  bpm: number;
}> {
  const sr = 44100;
  const bpm = 112;
  const beatDur = 60 / bpm;
  const totalBeats = 32; // 8 bars of 4/4 (~17.14 seconds)
  const duration = totalBeats * beatDur + 0.8;
  const length = Math.ceil(duration * sr);

  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

  // Karplus-Strong plucked electric guitar synthesis
  const addGuitarNote = (
    midi: number,
    startBeat: number,
    durBeats: number,
    gain = 0.34,
    pan = 0.28
  ) => {
    const startIdx = Math.floor(startBeat * beatDur * sr);
    const noteSamples = Math.floor((durBeats * beatDur + 0.12) * sr);
    const freq = midiToFreq(midi);
    const period = Math.max(8, Math.round(sr / freq));
    const ring = new Float32Array(period);

    // Seed pluck burst with warm low-passed noise
    let seed = (midi * 9301 + startIdx * 49297) % 233280;
    const nextRand = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return (seed / 233280) * 2 - 1;
    };
    for (let i = 0; i < period; i++) {
      ring[i] = nextRand() * 0.65 + Math.sin((2 * Math.PI * i) / period) * 0.35;
    }

    const panL = Math.cos(((pan + 1) * Math.PI) / 4);
    const panR = Math.sin(((pan + 1) * Math.PI) / 4);

    let ptr = 0;
    const decay = 0.9965;
    for (let i = 0; i < noteSamples; i++) {
      const idx = startIdx + i;
      if (idx >= length) break;
      const cur = ring[ptr];
      const nxt = ring[(ptr + 1) % period];
      const filtered = 0.5 * (cur + nxt) * decay;
      ring[ptr] = filtered;
      ptr = (ptr + 1) % period;

      // Envelope + subtle warm amp saturation
      const attack = Math.min(1, i / 120);
      const release = i > noteSamples - 1200 ? Math.max(0, (noteSamples - i) / 1200) : 1;
      const shaped = Math.tanh(filtered * 1.65) * gain * attack * release;

      left[idx] += shaped * panL;
      right[idx] += shaped * panR;
    }
  };

  // Warm bassline (centered)
  const addBassNote = (midi: number, startBeat: number, durBeats: number) => {
    const startIdx = Math.floor(startBeat * beatDur * sr);
    const noteSamples = Math.floor(durBeats * beatDur * sr);
    const freq = midiToFreq(midi);
    for (let i = 0; i < noteSamples; i++) {
      const idx = startIdx + i;
      if (idx >= length) break;
      const t = i / sr;
      const env = Math.min(1, i / 220) * Math.exp(-t * 2.2);
      const val = (Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(4 * Math.PI * freq * t) * 0.25) * 0.22 * env;
      left[idx] += val;
      right[idx] += val;
    }
  };

  // Simple tight drums (kick + snare + hi-hat centered)
  const addKick = (beat: number) => {
    const startIdx = Math.floor(beat * beatDur * sr);
    const n = Math.floor(0.18 * sr);
    for (let i = 0; i < n; i++) {
      const idx = startIdx + i;
      if (idx >= length) break;
      const t = i / sr;
      const f = 135 * Math.exp(-t * 28) + 46;
      const val = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 18) * 0.34;
      left[idx] += val;
      right[idx] += val;
    }
  };

  const addSnare = (beat: number) => {
    const startIdx = Math.floor(beat * beatDur * sr);
    const n = Math.floor(0.14 * sr);
    let s = 12345 + startIdx;
    for (let i = 0; i < n; i++) {
      const idx = startIdx + i;
      if (idx >= length) break;
      const t = i / sr;
      s = (s * 16807) % 2147483647;
      const noise = (s / 2147483647) * 2 - 1;
      const tone = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 28);
      const val = (noise * 0.45 + tone * 0.55) * Math.exp(-t * 20) * 0.18;
      left[idx] += val;
      right[idx] += val;
    }
  };

  // 8-bar E minor guitar riff (iconic rock/blues pentatonic phrasing + power chords)
  const guitarEvents: Array<[number, number, number]> = [
    // Bar 1 (Em)
    [40, 0.0, 0.75], [47, 0.0, 0.75],
    [52, 1.0, 0.5], [55, 1.5, 0.5], [57, 2.0, 0.75], [55, 2.75, 0.5], [52, 3.25, 0.75],
    // Bar 2 (Em -> G)
    [40, 4.0, 0.75], [52, 4.5, 0.5], [55, 5.0, 0.5], [59, 5.5, 0.75], [57, 6.5, 0.5], [55, 7.0, 1.0],
    // Bar 3 (C -> D)
    [48, 8.0, 1.0], [55, 8.0, 1.0], [60, 8.0, 1.0],
    [59, 9.5, 0.5], [57, 10.0, 1.0], [55, 11.0, 0.5], [54, 11.5, 0.5],
    // Bar 4 (D -> Em turnaround)
    [50, 12.0, 1.0], [57, 12.0, 1.0], [62, 12.0, 1.0],
    [59, 13.5, 0.5], [57, 14.0, 0.5], [55, 14.5, 0.5], [52, 15.0, 1.0],
    // Bar 5 (Higher melodic riff - 12th fret box!)
    [64, 16.0, 0.75], [67, 16.75, 0.5], [69, 17.25, 0.75],
    [67, 18.0, 0.5], [64, 18.5, 0.5], [62, 19.0, 1.0],
    // Bar 6
    [64, 20.0, 0.5], [62, 20.5, 0.5], [59, 21.0, 1.0],
    [57, 22.0, 0.5], [59, 22.5, 0.5], [62, 23.0, 1.0],
    // Bar 7 (Arpeggio Em9 -> D)
    [52, 24.0, 0.5], [59, 24.5, 0.5], [64, 25.0, 0.5], [67, 25.5, 0.5],
    [50, 26.0, 0.5], [57, 26.5, 0.5], [62, 27.0, 0.5], [66, 27.5, 0.5],
    // Bar 8 (Resolve Em chord)
    [40, 28.0, 2.0], [47, 28.0, 2.0], [52, 28.0, 2.0], [55, 28.0, 2.0], [59, 28.0, 2.0], [64, 28.0, 2.0],
    [52, 30.5, 0.5], [55, 31.0, 0.5], [64, 31.5, 0.5],
  ];

  for (const [midi, startBeat, dur] of guitarEvents) {
    addGuitarNote(midi, startBeat, dur, 0.36, 0.32);
  }

  const bassProgression = [
    [28, 0, 2], [28, 2, 2],
    [28, 4, 2], [31, 6, 2],
    [36, 8, 2], [36, 10, 2],
    [38, 12, 2], [38, 14, 2],
    [28, 16, 2], [28, 18, 2],
    [31, 20, 2], [33, 22, 2],
    [28, 24, 2], [38, 26, 2],
    [28, 28, 4],
  ];
  for (const [m, b, d] of bassProgression) {
    addBassNote(m, b, d);
  }

  for (let bar = 0; bar < 8; bar++) {
    const base = bar * 4;
    addKick(base + 0);
    addSnare(base + 1);
    addKick(base + 2);
    addKick(base + 2.5);
    addSnare(base + 3);
  }

  // Soft limiter to prevent clipping
  for (let i = 0; i < length; i++) {
    left[i] = Math.tanh(left[i]);
    right[i] = Math.tanh(right[i]);
  }

  const buffer = createAudioBufferFromChannels([left, right], sr);
  return {
    buffer,
    title: "Midnight Studio Blues Riff (Demo)",
    artist: "FretFlow Session Band",
    bpm,
  };
}
