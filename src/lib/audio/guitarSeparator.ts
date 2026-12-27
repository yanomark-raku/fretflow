/**
 * Browser-based Guitar Source Separation Engine
 *
 * 1. AI Mode (`ai_htdemucs_6s`):
 *    Runs Meta's Hybrid Transformer Demucs 6-Stem model (drums, bass, other, vocals, guitar, piano)
 *    directly in the browser via ONNX Runtime Web (WebGPU accelerated, with WASM fallback).
 *    Models are MIT-licensed public ONNX exports cached in the browser Cache API.
 *
 * 2. Fast DSP Mode (`fast_dsp`):
 *    Instant (< 2s) frequency & stereo-field guitar isolation using cascaded Web Audio
 *    biquad filters + Mid/Side center-vocal attenuation.
 */

import type { SeparationMode } from "@/types/tab";
import { createAudioBufferFromChannels, resampleAudioBuffer } from "./audioUtils";

const HTDEMUCS_SR = 44100;
const SEGMENT_SAMPLES = 343980; // 7.8s @ 44.1 kHz
const OVERLAP_SAMPLES = Math.floor(SEGMENT_SAMPLES / 4); // 85,995 samples (25%)
const STRIDE_SAMPLES = SEGMENT_SAMPLES - OVERLAP_SAMPLES; // 257,985 samples
const GUITAR_STEM_INDEX = 4; // ("drums", "bass", "other", "vocals", "guitar", "piano")

const WEBGPU_MODEL_URL =
  "https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/main/htdemucs_6s.onnx";
const WASM_MODEL_URL =
  "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s_fp16weights.onnx";
const MODEL_CACHE_NAME = "fretflow-onnx-models-v1";
const ORT_WASM_CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";

export interface SeparationProgress {
  phase: "loading_model" | "separating_guitar";
  percent: number;
  message: string;
  detail?: string;
}

export interface SeparationResult {
  guitarBuffer: AudioBuffer;
  backingBuffer: AudioBuffer;
  actualMode: SeparationMode;
  backendUsed: "webgpu" | "wasm" | "dsp" | "passthrough";
}

export async function detectWebGpuSupport(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("gpu" in navigator)) return false;
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<unknown | null> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function fetchModelWithCache(
  url: string,
  onProgress: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  // Check browser Cache API first so repeat visits are instant
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        onProgress({
          phase: "loading_model",
          percent: 100,
          message: "キャッシュ済み HTDemucs 6-Stem モデルを読み込み中...",
          detail: "ローカルキャッシュから即座にロードしています",
        });
        const buf = await cached.arrayBuffer();
        return new Uint8Array(buf);
      }
    } catch {
      // Ignore cache read failure and fall back to network
    }
  }

  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`AIモデルのダウンロードに失敗しました (HTTP ${res.status})`);
  }

  const contentLength = Number(res.headers.get("content-length") || "0");
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    if (signal?.aborted) {
      await reader.cancel();
      throw new DOMException("Aborted", "AbortError");
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      const pct = contentLength > 0 ? Math.min(99, Math.round((received / contentLength) * 100)) : 50;
      const mbDone = (received / (1024 * 1024)).toFixed(1);
      const mbTotal = contentLength > 0 ? (contentLength / (1024 * 1024)).toFixed(0) : "?";
      onProgress({
        phase: "loading_model",
        percent: pct,
        message: "HTDemucs 6-Stem AIモデルをダウンロード中（初回のみ）...",
        detail: `${mbDone} MB / ${mbTotal} MB (${pct}%) — 完了後はブラウザに自動キャッシュされます`,
      });
    }
  }

  const combined = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  // Persist into browser Cache API for future songs
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        url,
        new Response(combined.buffer, {
          headers: { "Content-Type": "application/octet-stream" },
        })
      );
    } catch {
      // Quota exceeded or private mode — non-fatal
    }
  }

  return combined;
}

function createCrossfadeWindow(length: number, overlap: number): Float32Array {
  const w = new Float32Array(length);
  w.fill(1);
  for (let i = 0; i < overlap; i++) {
    const ramp = i / Math.max(1, overlap - 1);
    w[i] = ramp;
    w[length - 1 - i] = ramp;
  }
  return w;
}

let cachedOrtSession: {
  session: import("onnxruntime-web").InferenceSession;
  backend: "webgpu" | "wasm";
} | null = null;

async function getDemucsSession(
  onProgress: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<{
  ort: typeof import("onnxruntime-web");
  session: import("onnxruntime-web").InferenceSession;
  backend: "webgpu" | "wasm";
}> {
  const ort = await import("onnxruntime-web");
  ort.env.wasm.wasmPaths = ORT_WASM_CDN;
  ort.env.wasm.numThreads = 1; // Safe without COOP/COEP headers

  if (cachedOrtSession) {
    return { ort, ...cachedOrtSession };
  }

  const hasWebGpu = await detectWebGpuSupport();

  if (hasWebGpu) {
    try {
      const modelBytes = await fetchModelWithCache(WEBGPU_MODEL_URL, onProgress, signal);
      onProgress({
        phase: "loading_model",
        percent: 98,
        message: "WebGPU 推論セッションを初期化中...",
        detail: "GPUシェーダーをコンパイルしています（初回のみ数秒かかります）",
      });
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ["webgpu"],
      });
      cachedOrtSession = { session, backend: "webgpu" };
      return { ort, session, backend: "webgpu" };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      console.warn("[FretFlow] WebGPU HTDemucs init failed, falling back to WASM:", err);
    }
  }

  // WASM fallback (136 MB fp16 weights model — lighter memory footprint)
  const wasmBytes = await fetchModelWithCache(WASM_MODEL_URL, onProgress, signal);
  onProgress({
    phase: "loading_model",
    percent: 98,
    message: "WASM 推論セッションを初期化中...",
    detail: "CPU(WASM) モードで HTDemucs 6-Stem を準備しています",
  });
  const session = await ort.InferenceSession.create(wasmBytes, {
    executionProviders: ["wasm"],
  });
  cachedOrtSession = { session, backend: "wasm" };
  return { ort, session, backend: "wasm" };
}

async function runHtDemucs6s(
  sourceBuffer: AudioBuffer,
  onProgress: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<SeparationResult> {
  const { ort, session, backend } = await getDemucsSession(onProgress, signal);

  const stereo44 = await resampleAudioBuffer(sourceBuffer, HTDEMUCS_SR, 2);
  const srcL = stereo44.getChannelData(0);
  const srcR = stereo44.getChannelData(1);
  const totalSamples = stereo44.length;

  const numChunks = Math.max(1, Math.ceil((totalSamples - OVERLAP_SAMPLES) / STRIDE_SAMPLES));
  const fadeWindow = createCrossfadeWindow(SEGMENT_SAMPLES, OVERLAP_SAMPLES);

  const guitarL = new Float32Array(totalSamples);
  const guitarR = new Float32Array(totalSamples);
  const weightSum = new Float32Array(totalSamples);
  const chunkInput = new Float32Array(2 * SEGMENT_SAMPLES);

  const inputName = session.inputNames[0] || "mix";
  const outputName = session.outputNames[0] || "stems";

  for (let i = 0; i < numChunks; i++) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const start = i * STRIDE_SAMPLES;
    const end = Math.min(start + SEGMENT_SAMPLES, totalSamples);
    const len = end - start;

    chunkInput.fill(0);
    chunkInput.set(srcL.subarray(start, end), 0);
    chunkInput.set(srcR.subarray(start, end), SEGMENT_SAMPLES);

    const pct = Math.round((i / numChunks) * 100);
    onProgress({
      phase: "separating_guitar",
      percent: pct,
      message: `HTDemucs 6-Stem でギター音源を抽出中... (${i + 1}/${numChunks})`,
      detail: `${backend.toUpperCase()} 推論 — セグメント ${i + 1} / ${numChunks}`,
    });

    // Yield to browser UI thread so progress bar & cancel button stay responsive
    await new Promise((r) => setTimeout(r, 0));

    const tensor = new ort.Tensor("float32", chunkInput, [1, 2, SEGMENT_SAMPLES]);
    const results = await session.run({ [inputName]: tensor });
    const stemsOut = results[outputName];
    const data = stemsOut.data as Float32Array;

    // Output shape is [1, 6, 2, SEGMENT_SAMPLES]
    // Guitar stem is index 4: left channel at [4, 0, :], right channel at [4, 1, :]
    const guitarLeftOffset = (GUITAR_STEM_INDEX * 2 + 0) * SEGMENT_SAMPLES;
    const guitarRightOffset = (GUITAR_STEM_INDEX * 2 + 1) * SEGMENT_SAMPLES;

    for (let s = 0; s < len; s++) {
      const w = numChunks === 1 ? 1 : fadeWindow[s];
      guitarL[start + s] += data[guitarLeftOffset + s] * w;
      guitarR[start + s] += data[guitarRightOffset + s] * w;
      weightSum[start + s] += w;
    }
  }

  // Normalize overlap-add weights & build Guitar-Minus-One backing track
  const backingL = new Float32Array(totalSamples);
  const backingR = new Float32Array(totalSamples);

  for (let s = 0; s < totalSamples; s++) {
    const w = weightSum[s] > 1e-6 ? weightSum[s] : 1;
    guitarL[s] /= w;
    guitarR[s] /= w;
    backingL[s] = Math.max(-1, Math.min(1, srcL[s] - guitarL[s]));
    backingR[s] = Math.max(-1, Math.min(1, srcR[s] - guitarR[s]));
  }

  onProgress({
    phase: "separating_guitar",
    percent: 100,
    message: "ギター音源のAI抽出が完了しました",
    detail: `HTDemucs 6-Stem (${backend.toUpperCase()})`,
  });

  return {
    guitarBuffer: createAudioBufferFromChannels([guitarL, guitarR], HTDEMUCS_SR),
    backingBuffer: createAudioBufferFromChannels([backingL, backingR], HTDEMUCS_SR),
    actualMode: "ai_htdemucs_6s",
    backendUsed: backend,
  };
}

/**
 * Fast DSP Guitar Isolator:
 * Isolates guitar frequency range (85Hz - 4.2kHz) with Mid/Side stereo widening
 * and center-vocal suppression, running in ~1 second with zero model downloads.
 */
async function runFastDspIsolation(
  sourceBuffer: AudioBuffer,
  onProgress: (p: SeparationProgress) => void,
  mobileOptimized = false
): Promise<SeparationResult> {
  const targetSr = mobileOptimized ? 22050 : 44100;
  onProgress({
    phase: "separating_guitar",
    percent: 25,
    message: "高速DSPフィルタでギター帯域を抽出中...",
    detail: mobileOptimized
      ? "iPhone省メモリモード (22.05kHz バンドパス + ステレオ処理)"
      : "85Hz-4.2kHz バンドパス + ミッド/サイド処理",
  });

  const stereo = await resampleAudioBuffer(sourceBuffer, targetSr, 2);
  const length = stereo.length;
  const sr = stereo.sampleRate;

  // Step 1: Bandpass filter (guitar fundamental + primary harmonics) via OfflineAudioContext
  const offline = new OfflineAudioContext(2, length, sr);
  const src = offline.createBufferSource();
  src.buffer = stereo;

  const highpass = offline.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 82;
  highpass.Q.value = 0.8;

  const lowpass = offline.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = 4200;
  lowpass.Q.value = 0.7;

  const guitarPresence = offline.createBiquadFilter();
  guitarPresence.type = "peaking";
  guitarPresence.frequency.value = 950;
  guitarPresence.Q.value = 0.9;
  guitarPresence.gain.value = 3.5;

  const bassCut = offline.createBiquadFilter();
  bassCut.type = "lowshelf";
  bassCut.frequency.value = 140;
  bassCut.gain.value = -5.5;

  src.connect(highpass);
  highpass.connect(bassCut);
  bassCut.connect(guitarPresence);
  guitarPresence.connect(lowpass);
  lowpass.connect(offline.destination);
  src.start(0);

  const filtered = await offline.startRendering();

  onProgress({
    phase: "separating_guitar",
    percent: 72,
    message: "ステレオ定位からギター成分を強調中...",
    detail: "センター帯域バランス調整とマイナスワン生成",
  });

  const srcL = stereo.getChannelData(0);
  const srcR = stereo.getChannelData(1);
  const fL = filtered.getChannelData(0);
  const fR = filtered.getChannelData(1);

  // Check if the track has meaningful stereo side energy
  let sideEnergy = 0;
  let midEnergy = 0;
  const stride = Math.max(1, Math.floor(length / 4000));
  for (let i = 0; i < length; i += stride) {
    const mid = 0.5 * (fL[i] + fR[i]);
    const side = 0.5 * (fL[i] - fR[i]);
    midEnergy += mid * mid;
    sideEnergy += side * side;
  }
  const stereoRatio = sideEnergy / (midEnergy + 1e-8);
  // If track is stereo-rich, gently attenuate center (vocals/kick/snare/bass) and boost side (guitars)
  const midKeep = stereoRatio > 0.06 ? 0.55 : 0.95;
  const sideBoost = stereoRatio > 0.06 ? 1.45 : 1.0;

  const guitarL = new Float32Array(length);
  const guitarR = new Float32Array(length);
  const backingL = new Float32Array(length);
  const backingR = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    const mid = 0.5 * (fL[i] + fR[i]) * midKeep;
    const side = 0.5 * (fL[i] - fR[i]) * sideBoost;
    const gL = Math.max(-1, Math.min(1, mid + side));
    const gR = Math.max(-1, Math.min(1, mid - side));
    guitarL[i] = gL;
    guitarR[i] = gR;
    backingL[i] = Math.max(-1, Math.min(1, srcL[i] - gL * 0.72));
    backingR[i] = Math.max(-1, Math.min(1, srcR[i] - gR * 0.72));
  }

  onProgress({
    phase: "separating_guitar",
    percent: 100,
    message: "高速DSPによるギター抽出が完了しました",
    detail: mobileOptimized ? "Fast DSP (Mobile 22.05kHz)" : "Fast DSP (Bandpass + Mid/Side)",
  });

  return {
    guitarBuffer: createAudioBufferFromChannels([guitarL, guitarR], sr),
    backingBuffer: createAudioBufferFromChannels([backingL, backingR], sr),
    actualMode: "fast_dsp",
    backendUsed: "dsp",
  };
}

export async function separateGuitarStem(
  sourceBuffer: AudioBuffer,
  mode: SeparationMode,
  onProgress: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<SeparationResult> {
  if (mode === "none") {
    return {
      guitarBuffer: sourceBuffer,
      backingBuffer: sourceBuffer,
      actualMode: "none",
      backendUsed: "passthrough",
    };
  }

  const mobile =
    typeof navigator !== "undefined" &&
    (/iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || "") ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

  if (mode === "fast_dsp") {
    return await runFastDspIsolation(sourceBuffer, onProgress, mobile);
  }

  // Mobile Safari/Chrome tabs have strict RAM limits (~300-600MB) where loading the 284MB HTDemucs ONNX
  // model causes immediate OS Jetsam tab crash (white screen). Automatically route to mobile Fast DSP.
  if (mobile) {
    onProgress({
      phase: "separating_guitar",
      percent: 15,
      message: "スマホのメモリ保護のため高速DSPギター抽出を使用します...",
      detail: "HTDemucs 6-Stem (284MB) はPCブラウザ専用です",
    });
    return await runFastDspIsolation(sourceBuffer, onProgress, true);
  }

  try {
    return await runHtDemucs6s(sourceBuffer, onProgress, signal);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    console.warn("[FretFlow] AI HTDemucs 6-Stem failed, falling back to Fast DSP:", err);
    onProgress({
      phase: "separating_guitar",
      percent: 10,
      message: "AIモデル実行環境のため高速DSP抽出へ自動切替しました...",
      detail: err instanceof Error ? err.message : "Fallback to Fast DSP",
    });
    return await runFastDspIsolation(sourceBuffer, onProgress, mobile);
  }
}
