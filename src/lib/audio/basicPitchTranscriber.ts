/**
 * Spotify Basic Pitch Polyphonic Audio-to-MIDI Guitar Transcriber
 *
 * Uses the official `@spotify/basic-pitch` TensorFlow.js neural network
 * bundled locally at `/models/basic-pitch/model.json` (~920 KB).
 * Also estimates BPM via onset-strength autocorrelation and Musical Key
 * via Krumhansl-Schmuckler pitch-class profile correlation.
 */

import type { NoteEventTime } from "@spotify/basic-pitch";
import { TUNING_PRESETS, type TuningId } from "@/types/tab";
import { resampleAudioBuffer } from "./audioUtils";

const BASIC_PITCH_SAMPLE_RATE = 22050;
const BASIC_PITCH_MODEL_URL = "/models/basic-pitch/model.json";

export interface TranscriptionResult {
  notes: NoteEventTime[];
  bpm: number;
  musicalKey: string;
}

export interface TranscribeOptions {
  tuning: TuningId;
  capo: number;
  onsetThreshold?: number;
  frameThreshold?: number;
  minNoteLengthFrames?: number;
  manualBpm?: number;
  onProgress?: (percent: number, detail: string) => void;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Estimates song BPM (62 - 178 BPM) from note onset timestamps + audio energy envelope.
 */
function estimateBpm(
  mono22k: Float32Array,
  notes: NoteEventTime[],
  sampleRate: number
): number {
  // Build onset strength curve at 100 Hz (10 ms bins)
  const durationSec = mono22k.length / sampleRate;
  const binRate = 100;
  const numBins = Math.max(100, Math.ceil(durationSec * binRate));
  const onsetEnv = new Float32Array(numBins);

  // Mix audio spectral-flux-like energy differences + detected note onsets
  const samplesPerBin = Math.floor(sampleRate / binRate);
  let prevEnergy = 0;
  for (let b = 0; b < numBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(mono22k.length, start + samplesPerBin);
    let e = 0;
    for (let i = start; i < end; i++) {
      e += mono22k[i] * mono22k[i];
    }
    const rms = Math.sqrt(e / Math.max(1, end - start));
    const diff = Math.max(0, rms - prevEnergy);
    onsetEnv[b] = diff;
    prevEnergy = rms;
  }

  for (const n of notes) {
    const idx = Math.round(n.startTimeSeconds * binRate);
    if (idx >= 0 && idx < numBins) {
      onsetEnv[idx] += 0.35 * (0.5 + n.amplitude);
    }
  }

  // Autocorrelation over BPM range 64..176
  let bestBpm = 120;
  let bestScore = -1;

  for (let bpm = 64; bpm <= 176; bpm++) {
    const lag = Math.round((60 / bpm) * binRate);
    if (lag >= numBins / 2) continue;

    let corr = 0;
    const maxI = numBins - lag;
    for (let i = 0; i < maxI; i++) {
      corr += onsetEnv[i] * onsetEnv[i + lag];
    }
    // Slight perceptual prior toward typical guitar tempos (85..145 BPM)
    const prior = Math.exp(-Math.pow((bpm - 116) / 48, 2));
    const score = (corr / Math.max(1, maxI)) * (0.75 + 0.25 * prior);
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  // Fold extreme tempos into comfortable guitar range
  if (bestBpm < 70) bestBpm *= 2;
  if (bestBpm > 175) bestBpm = Math.round(bestBpm / 2);
  return Math.round(bestBpm);
}

/**
 * Estimates Musical Key via Krumhansl-Schmuckler pitch-class profiles.
 */
function estimateMusicalKey(notes: NoteEventTime[]): string {
  if (notes.length === 0) return "E Minor";

  const pitchNames = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  const hist = new Array<number>(12).fill(0);
  for (const n of notes) {
    const pc = ((Math.round(n.pitchMidi) % 12) + 12) % 12;
    hist[pc] += Math.max(0.05, n.durationSeconds) * (0.5 + n.amplitude);
  }

  const correlate = (a: number[], b: number[], shift: number) => {
    let meanA = 0;
    let meanB = 0;
    for (let i = 0; i < 12; i++) {
      meanA += a[i];
      meanB += b[i];
    }
    meanA /= 12;
    meanB /= 12;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < 12; i++) {
      const da = a[(i + shift) % 12] - meanA;
      const db = b[i] - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    return num / Math.sqrt(Math.max(1e-9, denA * denB));
  };

  let bestKey = "E Minor";
  let bestCorr = -Infinity;

  for (let root = 0; root < 12; root++) {
    const maj = correlate(hist, majorProfile, root);
    if (maj > bestCorr) {
      bestCorr = maj;
      bestKey = `${pitchNames[root]} Major`;
    }
    const min = correlate(hist, minorProfile, root);
    if (min > bestCorr) {
      bestCorr = min;
      bestKey = `${pitchNames[root]} Minor`;
    }
  }

  return bestKey;
}

export async function transcribeGuitarAudio(
  guitarBuffer: AudioBuffer,
  options: TranscribeOptions
): Promise<TranscriptionResult> {
  const {
    tuning,
    capo,
    onsetThreshold = 0.45,
    frameThreshold = 0.28,
    minNoteLengthFrames = 5,
    manualBpm,
    onProgress,
  } = options;

  onProgress?.(5, "ギター音声を 22.05kHz モノラルへ変換中...");
  const mono22kBuffer = await resampleAudioBuffer(
    guitarBuffer,
    BASIC_PITCH_SAMPLE_RATE,
    1
  );
  const rawSamples = mono22kBuffer.getChannelData(0);

  // Peak-normalize input so quiet guitar stems still transcribe cleanly
  let peak = 0;
  for (let i = 0; i < rawSamples.length; i++) {
    const a = Math.abs(rawSamples[i]);
    if (a > peak) peak = a;
  }
  const mono22k = new Float32Array(rawSamples.length);
  const gain = peak > 1e-4 ? 0.9 / peak : 1;
  for (let i = 0; i < rawSamples.length; i++) {
    mono22k[i] = rawSamples[i] * gain;
  }

  onProgress?.(12, "Spotify Basic Pitch ニューラル採譜モデルを読み込み中...");
  const {
    BasicPitch,
    outputToNotesPoly,
    addPitchBendsToNoteEvents,
    noteFramesToTime,
  } = await import("@spotify/basic-pitch");

  const basicPitch = new BasicPitch(BASIC_PITCH_MODEL_URL);

  const frames: number[][] = [];
  const onsets: number[][] = [];
  const contours: number[][] = [];

  await basicPitch.evaluateModel(
    mono22k,
    (f: number[][], o: number[][], c: number[][]) => {
      frames.push(...f);
      onsets.push(...o);
      contours.push(...c);
    },
    (pct: number) => {
      const mapped = 15 + Math.round(pct * 75);
      onProgress?.(
        Math.min(90, mapped),
        `ポリフォニック音高・オンセットを解析中... (${Math.round(pct * 100)}%)`
      );
    }
  );

  onProgress?.(93, "検出ノートにピッチベンドとギター音域フィルタを適用中...");

  const preset = TUNING_PRESETS[tuning];
  const minMidi = Math.min(...preset.midi) + capo - 1;
  const maxMidi = Math.max(...preset.midi) + capo + 22;
  const minFreq = midiToHz(minMidi);
  const maxFreq = midiToHz(maxMidi);

  let polyNotes = outputToNotesPoly(
    frames,
    onsets,
    onsetThreshold,
    frameThreshold,
    minNoteLengthFrames,
    true,
    maxFreq,
    minFreq,
    true,
    11
  );

  // If thresholds were too strict for a very soft track, retry once with more sensitive thresholds
  if (polyNotes.length < 4 && frames.length > 20) {
    polyNotes = outputToNotesPoly(
      frames,
      onsets,
      0.32,
      0.2,
      4,
      true,
      maxFreq,
      minFreq,
      true,
      11
    );
  }

  const withBends = addPitchBendsToNoteEvents(contours, polyNotes);
  const timedNotes = noteFramesToTime(withBends)
    .filter((n) => n.durationSeconds >= 0.045 && n.pitchMidi >= minMidi && n.pitchMidi <= maxMidi)
    .sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);

  const bpm = manualBpm && manualBpm >= 40 && manualBpm <= 260
    ? Math.round(manualBpm)
    : estimateBpm(mono22k, timedNotes, BASIC_PITCH_SAMPLE_RATE);
  const musicalKey = estimateMusicalKey(timedNotes);

  onProgress?.(100, `${timedNotes.length} 音を検出 (BPM ${bpm} / ${musicalKey})`);

  return {
    notes: timedNotes,
    bpm,
    musicalKey,
  };
}
