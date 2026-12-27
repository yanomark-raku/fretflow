"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Disc3,
  ExternalLink,
  Guitar,
  Library,
  Loader2,
  Mic,
  Music,
  Play,
  Radio,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
  Link2,
} from "lucide-react";
import type { NoteEventTime } from "@spotify/basic-pitch";
import {
  TUNING_PRESETS,
  type PipelineProgress,
  type SeparationMode,
  type TabScore,
  type TabSongRecord,
  type TuningId,
  type YouTubeTrackMeta,
} from "@/types/tab";
import { getPublicAudioUrl } from "@/lib/supabase";
import {
  computeWaveformPeaks,
  decodeAudioArrayBuffer,
  encodeWavBlob,
  generateDemoTrackAudioBuffer,
  isMobileDevice,
  sliceAudioBuffer,
} from "@/lib/audio/audioUtils";
import { detectWebGpuSupport, separateGuitarStem } from "@/lib/audio/guitarSeparator";
import { transcribeGuitarAudio } from "@/lib/audio/basicPitchTranscriber";
import { exportToAlphaTex, generateGuitarTabScore } from "@/lib/audio/tabGenerator";
import { SyncedTabPlayer } from "./SyncedTabPlayer";

interface FretFlowAppProps {
  initialSongs: Omit<TabSongRecord, "tab_data" | "alphatex">[];
  initialActiveSong?: TabSongRecord | null;
}

function formatSecShort(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function parseTimeInput(str: string, fallback: number): number {
  const clean = str.trim();
  if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
    return Math.max(0, parts[0] * 60 + parts[1]);
  }
  return fallback;
}

export function FretFlowApp({
  initialSongs,
  initialActiveSong = null,
}: FretFlowAppProps) {
  const [view, setView] = useState<"studio" | "library">("studio");
  const [hasWebGpu, setHasWebGpu] = useState<boolean | null>(null);

  // Intake Form state
  const [urlInput, setUrlInput] = useState(initialActiveSong?.youtube_url || "");
  const [isInspectingUrl, setIsInspectingUrl] = useState(false);
  const [ytMeta, setYtMeta] = useState<YouTubeTrackMeta | null>(null);
  const [clipStartStr, setClipStartStr] = useState("0:00");
  const [clipEndStr, setClipEndStr] = useState("0:45");
  const [separationMode, setSeparationMode] = useState<SeparationMode>("fast_dsp");
  const [tuning, setTuning] = useState<TuningId>(initialActiveSong?.tuning || "standard");
  const [capo, setCapo] = useState<number>(initialActiveSong?.capo || 0);
  const [manualBpmStr, setManualBpmStr] = useState("");
  const [intakeError, setIntakeError] = useState<string | null>(null);

  // Tab Audio Capture & Microphone Recording state
  const [supportsTabCapture, setSupportsTabCapture] = useState(false);
  const [isCapturingAudio, setIsCapturingAudio] = useState(false);
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const captureRecorderRef = useRef<MediaRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const captureTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [isRecordingMic, setIsRecordingMic] = useState(false);
  const [micSeconds, setMicSeconds] = useState(0);
  const micRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Processing Pipeline state
  const [progress, setProgress] = useState<PipelineProgress>({
    stage: "idle",
    percent: 0,
    message: "",
  });
  const abortRef = useRef<AbortController | null>(null);

  // Active Loaded Song / TAB Studio state
  const [activeScore, setActiveScore] = useState<TabScore | null>(
    initialActiveSong?.tab_data ?? null
  );
  const [activeYoutubeId, setActiveYoutubeId] = useState<string | null>(
    initialActiveSong?.youtube_id ?? null
  );
  const [activeYoutubeUrl, setActiveYoutubeUrl] = useState<string | null>(
    initialActiveSong?.youtube_url ?? null
  );
  const [activeSourceType, setActiveSourceType] = useState<
    "youtube" | "upload" | "demo" | "capture"
  >(initialActiveSong?.source_type ?? "youtube");
  const [activeThumbUrl, setActiveThumbUrl] = useState<string>(
    initialActiveSong?.thumbnail_url ?? ""
  );
  const [activeSeparationMode, setActiveSeparationMode] = useState<SeparationMode>(
    initialActiveSong?.separation_mode ?? "fast_dsp"
  );
  const [savedSongId, setSavedSongId] = useState<string | null>(
    initialActiveSong?.id ?? null
  );
  const [isSaving, setIsSaving] = useState(false);

  // Raw transcribed notes kept in memory so user can switch Tuning / Capo instantaneously
  const [rawMidiNotes, setRawMidiNotes] = useState<NoteEventTime[] | null>(null);

  // Audio Blobs & Object URLs for Original, Extracted Guitar Stem, and Backing Track
  const [originalAudioUrl, setOriginalAudioUrl] = useState<string | null>(
    getPublicAudioUrl(initialActiveSong?.audio_path)
  );
  const [guitarAudioUrl, setGuitarAudioUrl] = useState<string | null>(
    getPublicAudioUrl(initialActiveSong?.guitar_stem_path)
  );
  const [backingAudioUrl, setBackingAudioUrl] = useState<string | null>(
    getPublicAudioUrl(initialActiveSong?.backing_stem_path)
  );
  const audioBlobsRef = useRef<{
    original: Blob | null;
    guitar: Blob | null;
    backing: Blob | null;
  }>({ original: null, guitar: null, backing: null });

  // Library state
  const [librarySongs, setLibrarySongs] = useState(initialSongs);
  const [librarySearch, setLibrarySearch] = useState("");
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [openingSongId, setOpeningSongId] = useState<string | null>(null);

  // Toast feedback
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

  useEffect(() => {
    const mobile = isMobileDevice();
    setSupportsTabCapture(
      !mobile &&
        typeof navigator !== "undefined" &&
        Boolean(navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices)
    );
    void detectWebGpuSupport().then((ok) => {
      setHasWebGpu(ok);
      // Only default to 284MB HTDemucs 6-Stem on Desktop WebGPU; iPhone/mobile stays on fast_dsp to avoid iOS Jetsam OOM
      if (ok && !mobile) {
        setSeparationMode("ai_htdemucs_6s");
      }
    });
  }, []);

  const revokeLocalObjectUrls = () => {
    for (const u of [originalAudioUrl, guitarAudioUrl, backingAudioUrl]) {
      if (u && u.startsWith("blob:")) {
        URL.revokeObjectURL(u);
      }
    }
  };

  const refreshLibrary = useCallback(async (q = "") => {
    setLoadingLibrary(true);
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
      const res = await fetch(`/api/tabs${qs}`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          songs: Omit<TabSongRecord, "tab_data" | "alphatex">[];
        };
        setLibrarySongs(data.songs ?? []);
      }
    } finally {
      setLoadingLibrary(false);
    }
  }, []);

  /**
   * Core end-to-end audio analysis pipeline:
   * Decoded AudioBuffer -> Clip Slice -> Guitar Separation (HTDemucs 6s / DSP)
   * -> Spotify Basic Pitch Neural Transcription -> Viterbi Guitar TAB Optimization
   */
  const runFullAnalysisPipeline = useCallback(
    async (params: {
      audioBuffer: AudioBuffer;
      title: string;
      artist: string;
      sourceType: "youtube" | "upload" | "demo" | "capture";
      youtubeId: string | null;
      youtubeUrl: string | null;
      thumbnailUrl: string;
      clipStartSec: number;
      clipEndSec: number;
      preferredSeparation?: SeparationMode;
      overrideBpm?: number;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setIntakeError(null);
      setSavedSongId(null);

      // Immediately free previous song's WAV blobs to maximize available RAM on mobile Safari
      revokeLocalObjectUrls();
      audioBlobsRef.current = { original: null, guitar: null, backing: null };
      setOriginalAudioUrl(null);
      setGuitarAudioUrl(null);
      setBackingAudioUrl(null);

      try {
        const mobile = isMobileDevice();
        const modeToUse = params.preferredSeparation ?? separationMode;
        const totalDur = params.audioBuffer.duration;
        const startSec = Math.max(0, Math.min(params.clipStartSec, Math.max(0, totalDur - 1)));
        let endSec =
          params.clipEndSec > startSec
            ? Math.min(params.clipEndSec, totalDur)
            : totalDur;

        // Protect iOS Safari from Jetsam OOM on very long recordings (> 60s)
        const maxMobileClipSec = 60;
        let clippedNotice = false;
        if (mobile && endSec - startSec > maxMobileClipSec) {
          endSec = startSec + maxMobileClipSec;
          clippedNotice = true;
        }

        setProgress({
          stage: "decoding_audio",
          percent: 12,
          message: "解析区間の音声波形を準備中...",
          detail: `${formatSecShort(startSec)} 〜 ${formatSecShort(endSec)} (${(endSec - startSec).toFixed(1)}秒)${clippedNotice ? " ※スマホ安定動作のため60秒に最適化" : ""}`,
        });

        const clipped = sliceAudioBuffer(params.audioBuffer, startSec, endSec);
        const origPeaks = computeWaveformPeaks(clipped, 180);

        // Step 2: Guitar Stem Separation
        const sep = await separateGuitarStem(
          clipped,
          modeToUse,
          (sp) => {
            const overall =
              sp.phase === "loading_model"
                ? 15 + Math.round(sp.percent * 0.25)
                : 40 + Math.round(sp.percent * 0.3);
            setProgress({
              stage: sp.phase,
              percent: overall,
              message: sp.message,
              detail: sp.detail,
            });
          },
          controller.signal
        );

        const guitarPeaks = computeWaveformPeaks(sep.guitarBuffer, 180);

        // Step 3: Polyphonic Guitar Transcription (Zero-leak Spotify Basic Pitch)
        const parsedManualBpm =
          params.overrideBpm ??
          (manualBpmStr.trim() && Number.isFinite(Number(manualBpmStr))
            ? Number(manualBpmStr)
            : undefined);

        const transcribed = await transcribeGuitarAudio(sep.guitarBuffer, {
          tuning,
          capo,
          manualBpm: parsedManualBpm,
          onProgress: (pct, detail) => {
            setProgress({
              stage: "transcribing_notes",
              percent: 70 + Math.round(pct * 0.22),
              message: "抽出したギター音から音高・コードをAI採譜中...",
              detail,
            });
          },
        });

        // Step 4: Viterbi Guitar Fingering & TAB Optimization
        setProgress({
          stage: "optimizing_tab",
          percent: 94,
          message: "6弦ギターの最適な運指・フレット配置を計算中...",
          detail: `Viterbi DP 運指最適化 (${TUNING_PRESETS[tuning].name})`,
        });

        const tabScore = generateGuitarTabScore(transcribed.notes, {
          title: params.title,
          artist: params.artist,
          bpm: transcribed.bpm,
          musicalKey: transcribed.musicalKey,
          tuning,
          capo,
          durationSec: clipped.duration,
          clipStartSec: startSec,
          clipEndSec: endSec,
          originalPeaks: origPeaks,
          guitarPeaks,
        });

        // Encode playable WAV blobs SEQUENTIALLY (never parallel OfflineAudioContexts on iOS!)
        setProgress({
          stage: "optimizing_tab",
          percent: 97,
          message: "同期再生用の音源トラックを生成中...",
          detail: "原曲・抽出ギター・伴奏トラックを準備しています",
        });
        const origBlob = await encodeWavBlob(clipped, {
          sampleRate: 22050,
          mono: mobile,
        });
        const guitarBlob = await encodeWavBlob(sep.guitarBuffer, {
          sampleRate: 22050,
          mono: true,
        });
        const backingBlob = await encodeWavBlob(sep.backingBuffer, {
          sampleRate: 22050,
          mono: true,
        });

        audioBlobsRef.current = {
          original: origBlob,
          guitar: guitarBlob,
          backing: backingBlob,
        };

        setOriginalAudioUrl(URL.createObjectURL(origBlob));
        setGuitarAudioUrl(URL.createObjectURL(guitarBlob));
        setBackingAudioUrl(URL.createObjectURL(backingBlob));

        setRawMidiNotes(transcribed.notes);
        setActiveScore(tabScore);
        setActiveYoutubeId(params.youtubeId);
        setActiveYoutubeUrl(params.youtubeUrl);
        setActiveSourceType(params.sourceType);
        setActiveThumbUrl(params.thumbnailUrl);
        setActiveSeparationMode(sep.actualMode);

        setProgress({
          stage: "ready",
          percent: 100,
          message: "ギターTAB譜の生成が完了しました！",
          detail: `${tabScore.notes.length} ノート / ${tabScore.measures.length} 小節 / BPM ${tabScore.bpm}`,
        });
        showToast(
          clippedNotice
            ? `TAB譜を生成しました（${tabScore.notes.length}音・スマホ安定動作のため先頭60秒を解析）`
            : `TAB譜を生成しました（${tabScore.notes.length}ノート・BPM ${tabScore.bpm}）`
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setProgress({ stage: "idle", percent: 0, message: "" });
          showToast("解析をキャンセルしました");
          return;
        }
        const message =
          err instanceof Error ? err.message : "音声解析中にエラーが発生しました。";
        setProgress({ stage: "error", percent: 0, message });
        setIntakeError(message);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [separationMode, tuning, capo, manualBpmStr, showToast]
  );

  // Step 1A: Inspect YouTube / YouTube Music URL
  const handleInspectUrl = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!urlInput.trim()) return;
    setIsInspectingUrl(true);
    setIntakeError(null);
    try {
      const res = await fetch(
        `/api/youtube/info?url=${encodeURIComponent(urlInput.trim())}`
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "URLの読み込みに失敗しました。");
      }
      const meta = data as YouTubeTrackMeta;
      setYtMeta(meta);
      setClipStartStr("0:00");
      if (meta.durationSec > 0) {
        const defaultEnd = Math.min(meta.durationSec, 45);
        setClipEndStr(formatSecShort(defaultEnd));
      } else {
        setClipEndStr("0:45");
      }
    } catch (err) {
      setIntakeError(
        err instanceof Error ? err.message : "YouTube情報の取得に失敗しました。"
      );
      setYtMeta(null);
    } finally {
      setIsInspectingUrl(false);
    }
  };

  // Step 1B: Fetch audio from YouTube / YouTube Music and start pipeline
  const handleStartYouTubeAnalysis = async () => {
    if (!ytMeta) return;
    setIntakeError(null);
    setProgress({
      stage: "fetching_audio",
      percent: 5,
      message: "YouTube から音声ストリームを取得中...",
      detail: ytMeta.title,
    });

    try {
      const res = await fetch(
        `/api/youtube/audio?videoId=${encodeURIComponent(ytMeta.videoId)}`
      );
      if (!res.ok) {
        let msg = "YouTube からの音声取得がブロックされました。";
        try {
          const errJson = await res.json();
          if (errJson.error) msg = errJson.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      const arrayBuffer = await res.arrayBuffer();
      setProgress({
        stage: "decoding_audio",
        percent: 10,
        message: "取得した音声データをデコード中...",
        detail: `${(arrayBuffer.byteLength / (1024 * 1024)).toFixed(2)} MB`,
      });

      const audioBuffer = await decodeAudioArrayBuffer(arrayBuffer);
      const startSec = parseTimeInput(clipStartStr, 0);
      const endSec = parseTimeInput(clipEndStr, Math.min(45, audioBuffer.duration));

      await runFullAnalysisPipeline({
        audioBuffer,
        title: ytMeta.title,
        artist: ytMeta.artist,
        sourceType: "youtube",
        youtubeId: ytMeta.videoId,
        youtubeUrl: ytMeta.url,
        thumbnailUrl: ytMeta.thumbnailUrl,
        clipStartSec: startSec,
        clipEndSec: endSec > startSec ? endSec : audioBuffer.duration,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "YouTube音声の読み込みに失敗しました。";
      setProgress({ stage: "error", percent: 0, message });
      setIntakeError(message);
    }
  };

  // Alternative 1: Local Audio / Video (Screen Recording) File Upload
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    setIntakeError(null);
    const mobile = isMobileDevice();
    const sizeMb = file.size / (1024 * 1024);

    // Prevent iOS Safari Jetsam crash when a very long HD screen recording (>140MB) is selected
    if (mobile && sizeMb > 140) {
      setIntakeError(
        `選択されたファイルが大きすぎます（${sizeMb.toFixed(0)} MB）。iPhoneブラウザのメモリ上限を超えないよう、写真アプリで30〜60秒ほどにトリミングしてからアップロードしてください。`
      );
      return;
    }

    setProgress({
      stage: "decoding_audio",
      percent: 8,
      message: `${file.name} から音声トラックを抽出中...`,
      detail: `${sizeMb.toFixed(1)} MB — ブラウザ内で音声をデコードしています`,
    });

    // Yield one frame so mobile UI renders the progress deck immediately
    await new Promise((r) => setTimeout(r, 30));

    try {
      let arrayBuffer: ArrayBuffer | null = await file.arrayBuffer();
      const audioBuffer = await decodeAudioArrayBuffer(arrayBuffer);
      arrayBuffer = null; // Allow GC to reclaim raw video container bytes immediately

      const cleanName = file.name.replace(/\.[^/.]+$/, "");
      const startSec = parseTimeInput(clipStartStr, 0);
      const parsedEnd = parseTimeInput(clipEndStr, audioBuffer.duration);
      const maxDefaultDur = mobile ? 45 : 90;
      const endSec =
        audioBuffer.duration <= maxDefaultDur
          ? audioBuffer.duration
          : parsedEnd > startSec
            ? Math.min(parsedEnd, audioBuffer.duration)
            : Math.min(maxDefaultDur, audioBuffer.duration);

      await runFullAnalysisPipeline({
        audioBuffer,
        title: ytMeta?.title || cleanName,
        artist: ytMeta?.artist || "Local Audio",
        sourceType: "upload",
        youtubeId: ytMeta?.videoId ?? null,
        youtubeUrl: ytMeta?.url ?? null,
        thumbnailUrl: ytMeta?.thumbnailUrl ?? "",
        clipStartSec: startSec,
        clipEndSec: endSec,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? `ファイルの音声デコードに失敗しました: ${err.message}（動画の場合は30〜60秒程度にトリミングするか、音声ファイル・マイク録音をお試しください）`
          : "動画・音声ファイルの読み込みに失敗しました。";
      setProgress({ stage: "error", percent: 0, message: msg });
      setIntakeError(msg);
    }
  };

  // Alternative 2: Live Browser Tab Audio Capture (works for ANY YouTube / YouTube Music tab!)
  const handleToggleTabCapture = async () => {
    if (isCapturingAudio) {
      captureRecorderRef.current?.stop();
      captureStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (captureTimerRef.current) clearInterval(captureTimerRef.current);
      setIsCapturingAudio(false);
      return;
    }

    setIntakeError(null);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        } as MediaTrackConstraints,
      });
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        setIntakeError(
          "音声トラックが共有されませんでした。共有ダイアログで「タブの音声も共有」をオンにしてください。"
        );
        return;
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(audioOnlyStream);
      captureRecorderRef.current = recorder;
      captureStreamRef.current = stream;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        if (captureTimerRef.current) clearInterval(captureTimerRef.current);
        stream.getTracks().forEach((t) => t.stop());
        setIsCapturingAudio(false);

        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        try {
          setProgress({
            stage: "decoding_audio",
            percent: 10,
            message: "キャプチャしたタブ音声をデコード中...",
          });
          const ab = await blob.arrayBuffer();
          const audioBuffer = await decodeAudioArrayBuffer(ab);
          await runFullAnalysisPipeline({
            audioBuffer,
            title: ytMeta?.title || `Captured Session (${new Date().toLocaleTimeString("ja-JP")})`,
            artist: ytMeta?.artist || "Browser Tab Capture",
            sourceType: "capture",
            youtubeId: ytMeta?.videoId ?? null,
            youtubeUrl: ytMeta?.url ?? null,
            thumbnailUrl: ytMeta?.thumbnailUrl ?? "",
            clipStartSec: 0,
            clipEndSec: audioBuffer.duration,
          });
        } catch (err) {
          setIntakeError(
            err instanceof Error ? err.message : "キャプチャ音声のデコードに失敗しました。"
          );
        }
      };

      // Stop automatically if user clicks "Stop sharing" in browser bar
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (recorder.state === "recording") recorder.stop();
      });

      setCaptureSeconds(0);
      setIsCapturingAudio(true);
      recorder.start(250);
      captureTimerRef.current = setInterval(() => {
        setCaptureSeconds((s) => s + 1);
      }, 1000);
      showToast("タブ音声の録音を開始しました。解析したい部分を再生して停止を押してください");
    } catch {
      setIsCapturingAudio(false);
    }
  };

  // Alternative 2B: Microphone Recording (works on iPhone Safari, Android, and Desktop)
  const handleToggleMicRecording = async () => {
    if (isRecordingMic) {
      micRecorderRef.current?.stop();
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (micTimerRef.current) clearInterval(micTimerRef.current);
      setIsRecordingMic(false);
      return;
    }

    setIntakeError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setIntakeError("このブラウザはマイク録音に対応していません。動画/音声ファイルから読み込んでください。");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream);
      micRecorderRef.current = recorder;
      micStreamRef.current = stream;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        if (micTimerRef.current) clearInterval(micTimerRef.current);
        stream.getTracks().forEach((t) => t.stop());
        setIsRecordingMic(false);

        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/mp4" });
        try {
          setProgress({
            stage: "decoding_audio",
            percent: 10,
            message: "録音した音声をデコード中...",
          });
          const ab = await blob.arrayBuffer();
          const audioBuffer = await decodeAudioArrayBuffer(ab);
          await runFullAnalysisPipeline({
            audioBuffer,
            title: ytMeta?.title || `マイク録音 (${new Date().toLocaleTimeString("ja-JP")})`,
            artist: ytMeta?.artist || "Live Recording",
            sourceType: "capture",
            youtubeId: ytMeta?.videoId ?? null,
            youtubeUrl: ytMeta?.url ?? null,
            thumbnailUrl: ytMeta?.thumbnailUrl ?? "",
            clipStartSec: 0,
            clipEndSec: audioBuffer.duration,
          });
        } catch (err) {
          setIntakeError(
            err instanceof Error ? err.message : "録音音声のデコードに失敗しました。"
          );
        }
      };

      setMicSeconds(0);
      setIsRecordingMic(true);
      recorder.start(250);
      micTimerRef.current = setInterval(() => {
        setMicSeconds((s) => s + 1);
      }, 1000);
      showToast("マイク録音を開始しました。曲やギターを鳴らして「録音停止」を押すと自動解析します");
    } catch {
      setIsRecordingMic(false);
      setIntakeError("マイクへのアクセスが許可されませんでした。ブラウザの設定でマイクを許可してください。");
    }
  };

  // Alternative 3: 1-Click Built-in Demo Song
  const handleRunDemoSong = async () => {
    setIntakeError(null);
    setProgress({
      stage: "decoding_audio",
      percent: 8,
      message: "スタジオデモ音源（ドラム・ベース・ギター）を生成中...",
    });
    const demo = await generateDemoTrackAudioBuffer();
    await runFullAnalysisPipeline({
      audioBuffer: demo.buffer,
      title: demo.title,
      artist: demo.artist,
      sourceType: "demo",
      youtubeId: null,
      youtubeUrl: null,
      thumbnailUrl: "",
      clipStartSec: 0,
      clipEndSec: demo.buffer.duration,
      preferredSeparation: "fast_dsp",
      overrideBpm: demo.bpm,
    });
  };

  // Live Tuning / Capo re-optimization without re-running separation/transcription
  const handleReoptimizeTuning = (nextTuning: TuningId, nextCapo: number) => {
    setTuning(nextTuning);
    setCapo(nextCapo);
    if (!activeScore) return;
    if (rawMidiNotes) {
      const nextScore = generateGuitarTabScore(rawMidiNotes, {
        title: activeScore.title,
        artist: activeScore.artist,
        bpm: activeScore.bpm,
        musicalKey: activeScore.musicalKey,
        tuning: nextTuning,
        capo: nextCapo,
        timeSignature: activeScore.timeSignature,
        durationSec: activeScore.durationSec,
        clipStartSec: activeScore.clipStartSec,
        clipEndSec: activeScore.clipEndSec,
        originalPeaks: activeScore.originalPeaks,
        guitarPeaks: activeScore.guitarPeaks,
      });
      setActiveScore(nextScore);
      showToast(
        `${TUNING_PRESETS[nextTuning].name} / Capo ${nextCapo}F で指板運指を再最適化しました`
      );
    } else {
      // Re-map existing notes when loaded from Supabase
      const syntheticRaw: NoteEventTime[] = activeScore.notes.map((n) => ({
        startTimeSeconds: n.time,
        durationSeconds: n.duration,
        pitchMidi: n.midi,
        amplitude: n.velocity,
      }));
      const nextScore = generateGuitarTabScore(syntheticRaw, {
        title: activeScore.title,
        artist: activeScore.artist,
        bpm: activeScore.bpm,
        musicalKey: activeScore.musicalKey,
        tuning: nextTuning,
        capo: nextCapo,
        timeSignature: activeScore.timeSignature,
        durationSec: activeScore.durationSec,
        clipStartSec: activeScore.clipStartSec,
        clipEndSec: activeScore.clipEndSec,
        originalPeaks: activeScore.originalPeaks,
        guitarPeaks: activeScore.guitarPeaks,
      });
      setActiveScore(nextScore);
      showToast(
        `${TUNING_PRESETS[nextTuning].name} / Capo ${nextCapo}F で指板運指を再最適化しました`
      );
    }
  };

  // Upload a Blob directly to Supabase Storage using signed upload URL
  const uploadAudioBlobToSupabase = async (
    songId: string,
    kind: "original" | "guitar" | "backing",
    blob: Blob
  ): Promise<string | null> => {
    try {
      const signRes = await fetch("/api/storage/sign-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ songId, kind, extension: "wav" }),
      });
      if (!signRes.ok) return null;
      const { path, signedUrl } = (await signRes.json()) as {
        path: string;
        signedUrl: string;
      };
      const putRes = await fetch(signedUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/wav" },
        body: blob,
      });
      if (!putRes.ok) return null;
      return path;
    } catch {
      return null;
    }
  };

  // Save / Update TAB & Audio Stems in Supabase
  const handleSaveToCloud = async () => {
    if (!activeScore) return;
    setIsSaving(true);
    try {
      const alphatex = exportToAlphaTex(activeScore);
      const payload = {
        youtube_id: activeYoutubeId,
        youtube_url: activeYoutubeUrl,
        source_type: activeSourceType,
        title: activeScore.title,
        artist: activeScore.artist,
        thumbnail_url: activeThumbUrl,
        duration_sec: activeScore.durationSec,
        clip_start_sec: activeScore.clipStartSec,
        clip_end_sec: activeScore.clipEndSec,
        bpm: activeScore.bpm,
        musical_key: activeScore.musicalKey,
        time_signature: activeScore.timeSignature,
        tuning: activeScore.tuning,
        capo: activeScore.capo,
        separation_mode: activeSeparationMode,
        tab_data: activeScore as unknown as Record<string, unknown>,
        alphatex,
        notes_count: activeScore.notes.length,
      };

      let songId = savedSongId;
      if (songId) {
        const res = await fetch(`/api/tabs/${songId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Supabase の更新に失敗しました。");
      } else {
        const res = await fetch("/api/tabs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Supabase への保存に失敗しました。");
        const created = (await res.json()) as { song: TabSongRecord };
        songId = created.song.id;
        setSavedSongId(songId);
      }

      // Upload audio blobs directly to Supabase Storage (if freshly generated in browser)
      const { original, guitar, backing } = audioBlobsRef.current;
      if (songId && (original || guitar || backing)) {
        const [audioPath, guitarPath, backingPath] = await Promise.all([
          original ? uploadAudioBlobToSupabase(songId, "original", original) : Promise.resolve(null),
          guitar ? uploadAudioBlobToSupabase(songId, "guitar", guitar) : Promise.resolve(null),
          backing ? uploadAudioBlobToSupabase(songId, "backing", backing) : Promise.resolve(null),
        ]);

        if (audioPath || guitarPath || backingPath) {
          await fetch(`/api/tabs/${songId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(audioPath ? { audio_path: audioPath } : {}),
              ...(guitarPath ? { guitar_stem_path: guitarPath } : {}),
              ...(backingPath ? { backing_stem_path: backingPath } : {}),
            }),
          });
        }
      }

      await refreshLibrary(librarySearch);
      showToast("TAB譜と分離ギター音源を Supabase に保存しました！");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "保存中にエラーが発生しました。"
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Open a saved song from Supabase Library
  const handleOpenSavedSong = async (songId: string) => {
    setOpeningSongId(songId);
    try {
      const res = await fetch(`/api/tabs/${songId}`, { cache: "no-store" });
      if (!res.ok) throw new Error("TAB譜の読み込みに失敗しました。");
      const data = (await res.json()) as { song: TabSongRecord };
      const s = data.song;

      revokeLocalObjectUrls();
      audioBlobsRef.current = { original: null, guitar: null, backing: null };
      setRawMidiNotes(null);

      setActiveScore(s.tab_data);
      setActiveYoutubeId(s.youtube_id);
      setActiveYoutubeUrl(s.youtube_url);
      setActiveSourceType(s.source_type);
      setActiveThumbUrl(s.thumbnail_url || "");
      setActiveSeparationMode(s.separation_mode);
      setSavedSongId(s.id);
      setTuning(s.tuning);
      setCapo(s.capo);
      setOriginalAudioUrl(getPublicAudioUrl(s.audio_path));
      setGuitarAudioUrl(getPublicAudioUrl(s.guitar_stem_path));
      setBackingAudioUrl(getPublicAudioUrl(s.backing_stem_path));
      setProgress({ stage: "idle", percent: 0, message: "" });
      setView("studio");
      showToast(`「${s.title}」を読み込みました`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "読み込みエラー");
    } finally {
      setOpeningSongId(null);
    }
  };

  const handleDeleteSavedSong = async (songId: string, title: string) => {
    if (!window.confirm(`「${title}」をライブラリから削除しますか？`)) return;
    const res = await fetch(`/api/tabs/${songId}`, { method: "DELETE" });
    if (res.ok) {
      setLibrarySongs((prev) => prev.filter((s) => s.id !== songId));
      if (savedSongId === songId) setSavedSongId(null);
      showToast("ライブラリから削除しました");
    }
  };

  const isRunningPipeline = [
    "fetching_audio",
    "decoding_audio",
    "loading_model",
    "separating_guitar",
    "transcribing_notes",
    "optimizing_tab",
  ].includes(progress.stage);

  const stageStepIndex = (() => {
    switch (progress.stage) {
      case "fetching_audio":
      case "decoding_audio":
        return 0;
      case "loading_model":
      case "separating_guitar":
        return 1;
      case "transcribing_notes":
        return 2;
      case "optimizing_tab":
        return 3;
      case "ready":
        return 4;
      default:
        return -1;
    }
  })();

  return (
    <div className="app-shell">
      {/* Sticky Top Header */}
      <header className="site-header">
        <div className="header-inner">
          <Link href="/" className="brand-mark" onClick={() => setView("studio")}>
            <div className="brand-emblem">
              <Guitar size={20} />
            </div>
            <div className="brand-text">
              <span className="brand-name">FretFlow</span>
              <span className="brand-sub">AI Guitar Tab Studio</span>
            </div>
          </Link>

          <nav className="nav-tabs" aria-label="メインナビゲーション">
            <button
              type="button"
              className={`nav-tab ${view === "studio" ? "active" : ""}`}
              onClick={() => setView("studio")}
            >
              <Disc3 size={15} />
              スタジオ
            </button>
            <button
              type="button"
              className={`nav-tab ${view === "library" ? "active" : ""}`}
              onClick={() => {
                setView("library");
                void refreshLibrary(librarySearch);
              }}
            >
              <Library size={15} />
              ライブラリ
              <span className="nav-badge">{librarySongs.length}</span>
            </button>
          </nav>

          <div className="header-meta">
            <div
              className="hw-chip"
              title={
                hasWebGpu
                  ? "WebGPU対応ブラウザ: HTDemucs 6-Stem をGPU高速実行できます"
                  : "WebAssembly実行モード: HTDemucs 6-Stem / 高速DSPに対応"
              }
            >
              <span className={`hw-dot ${hasWebGpu === false ? "wasm" : ""}`} />
              <Cpu size={13} />
              {hasWebGpu === null
                ? "環境検出中"
                : hasWebGpu
                  ? "WebGPU 加速対応"
                  : "WASM CPU モード"}
            </div>
          </div>
        </div>
      </header>

      <main className="main-container">
        {view === "studio" ? (
          <>
            {/* Hero & YouTube / YouTube Music Intake Console */}
            <section className="hero-section">
              <h1 className="hero-title">
                好きな曲からギターだけを抽出し、<em>そのまま弾ける</em>TAB譜へ。
              </h1>
              <p className="hero-subtitle">
                YouTube / YouTube Music の URL を貼るだけで、AI 音源分離（HTDemucs 6-Stem）と
                Spotify Basic Pitch 採譜・Viterbi 指板最適化を実行。原曲・ギター単体・伴奏のみを切り替えながらリアルタイム同期再生できます。
              </p>

              <div className="intake-console">
                <form className="url-form" onSubmit={handleInspectUrl}>
                  <div className="url-input-wrap">
                    <Link2 size={19} className="url-input-icon" />
                    <input
                      id="youtube-url-input"
                      type="text"
                      className="url-input"
                      placeholder="YouTube または YouTube Music の URL を貼り付け（例: https://music.youtube.com/watch?v=...）"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      disabled={isRunningPipeline}
                    />
                  </div>
                  <button
                    id="inspect-youtube-btn"
                    type="submit"
                    className="btn btn-primary"
                    disabled={isInspectingUrl || isRunningPipeline || !urlInput.trim()}
                  >
                    {isInspectingUrl ? (
                      <Loader2 size={16} className="spin" />
                    ) : (
                      <Search size={16} />
                    )}
                    曲を読み込む
                  </button>
                </form>

                {/* Preview Card once YouTube URL is fetched */}
                {ytMeta && (
                  <>
                    <div className="track-preview-card">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={ytMeta.thumbnailUrl}
                        alt={ytMeta.title}
                        className="track-thumb"
                      />
                      <div className="track-preview-info">
                        <div className="track-preview-title">{ytMeta.title}</div>
                        <div className="track-preview-meta">
                          <span>{ytMeta.artist}</span>
                          {ytMeta.durationSec > 0 && (
                            <span style={{ fontFamily: "var(--font-code)" }}>
                              {formatSecShort(ytMeta.durationSec)}
                            </span>
                          )}
                          <span
                            className={`pill-tag ${ytMeta.isYoutubeMusic ? "yt-music" : ""}`}
                          >
                            {ytMeta.isYoutubeMusic ? "YouTube Music" : "YouTube"}
                          </span>
                          <span
                            className={`pill-tag ${ytMeta.audioAvailable ? "sage" : "amber"}`}
                          >
                            {ytMeta.audioAvailable
                              ? "自動音声取得OK"
                              : "YouTube直接取得制限あり"}
                          </span>
                        </div>
                      </div>

                      {ytMeta.audioAvailable ? (
                        <button
                          id="start-youtube-analysis-btn"
                          type="button"
                          className="btn btn-primary"
                          onClick={() => void handleStartYouTubeAnalysis()}
                          disabled={isRunningPipeline}
                        >
                          <Sparkles size={16} />
                          ギター抽出 & TAB作成
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={isRunningPipeline}
                        >
                          <Upload size={16} />
                          動画/音声ファイルで解析
                        </button>
                      )}
                    </div>

                    {!ytMeta.audioAvailable && (
                      <div
                        style={{
                          marginTop: "0.75rem",
                          padding: "0.8rem 1rem",
                          borderRadius: "var(--radius-md)",
                          background: "var(--accent-amber-soft)",
                          border: "1px solid rgba(219, 124, 38, 0.34)",
                          fontSize: "0.82rem",
                          color: "var(--text-primary)",
                          lineHeight: 1.55,
                        }}
                      >
                        <strong style={{ color: "var(--accent-amber-bright)" }}>
                          YouTube側の制限によりサーバーからの自動音声取得がブロックされています
                        </strong>
                        <p style={{ marginTop: "0.25rem", color: "var(--text-secondary)" }}>
                          この曲のタイトル・サムネイル・YouTubeリンクは保持したまま、下の方法で解析できます：
                          <br />• <strong>iPhone / スマホ</strong>: YouTubeの画面収録動画（.mov/.mp4）や音声ファイルを選択、または「マイク録音」で再生音を収録
                          <br />• <strong>PCブラウザ</strong>: 「タブ音声キャプチャ」または動画/音声ファイルを選択
                        </p>
                      </div>
                    )}

                    {/* Clip Range Selector */}
                    <div className="clip-range-bar">
                      <div className="clip-range-inputs">
                        <span style={{ color: "var(--text-secondary)" }}>解析区間:</span>
                        <input
                          type="text"
                          className="clip-time-input"
                          value={clipStartStr}
                          onChange={(e) => setClipStartStr(e.target.value)}
                          aria-label="解析開始時間"
                        />
                        <span>〜</span>
                        <input
                          type="text"
                          className="clip-time-input"
                          value={clipEndStr}
                          onChange={(e) => setClipEndStr(e.target.value)}
                          aria-label="解析終了時間"
                        />
                      </div>

                      <div className="clip-presets">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setClipStartStr("0:00");
                            setClipEndStr(
                              formatSecShort(Math.min(30, ytMeta.durationSec || 30))
                            );
                          }}
                        >
                          冒頭 30秒
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setClipStartStr("0:00");
                            setClipEndStr(
                              formatSecShort(Math.min(60, ytMeta.durationSec || 60))
                            );
                          }}
                        >
                          冒頭 60秒
                        </button>
                        {ytMeta.durationSec > 70 && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              const mid = Math.floor(ytMeta.durationSec * 0.35);
                              setClipStartStr(formatSecShort(mid));
                              setClipEndStr(
                                formatSecShort(Math.min(ytMeta.durationSec, mid + 45))
                              );
                            }}
                          >
                            サビ付近 45秒
                          </button>
                        )}
                        {ytMeta.durationSec > 0 && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setClipStartStr("0:00");
                              setClipEndStr(formatSecShort(ytMeta.durationSec));
                            }}
                          >
                            全編 ({formatSecShort(ytMeta.durationSec)})
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}

                {/* Analysis Configuration Strip */}
                <div className="config-grid">
                  <div className="config-field">
                    <label className="config-label" htmlFor="sep-mode-select">
                      <span>ギター抽出エンジン</span>
                    </label>
                    <select
                      id="sep-mode-select"
                      className="config-select"
                      value={separationMode}
                      onChange={(e) => setSeparationMode(e.target.value as SeparationMode)}
                      disabled={isRunningPipeline}
                    >
                      <option value="fast_dsp">
                        高速DSP ギター強調分離 (約2秒・iPhone/スマホ推奨)
                      </option>
                      <option value="ai_htdemucs_6s">
                        AI 6-Stem (HTDemucs 6s / PC推奨・高精度)
                      </option>
                      <option value="none">分離なし (ギター単体音源向け)</option>
                    </select>
                  </div>

                  <div className="config-field">
                    <label className="config-label" htmlFor="tuning-select">
                      <span>チューニング</span>
                    </label>
                    <select
                      id="tuning-select"
                      className="config-select"
                      value={tuning}
                      onChange={(e) => setTuning(e.target.value as TuningId)}
                      disabled={isRunningPipeline}
                    >
                      {Object.values(TUNING_PRESETS).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="config-field">
                    <label className="config-label" htmlFor="capo-select">
                      <span>カポ (Capo)</span>
                    </label>
                    <select
                      id="capo-select"
                      className="config-select"
                      value={capo}
                      onChange={(e) => setCapo(Number(e.target.value))}
                      disabled={isRunningPipeline}
                    >
                      {[0, 1, 2, 3, 4, 5, 6, 7].map((c) => (
                        <option key={c} value={c}>
                          {c === 0 ? "なし (開放)" : `${c}フレット`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="config-field">
                    <label className="config-label" htmlFor="bpm-override-input">
                      <span>BPM (空欄で自動検出)</span>
                    </label>
                    <input
                      id="bpm-override-input"
                      type="number"
                      min={40}
                      max={240}
                      placeholder="自動検出"
                      className="config-input"
                      value={manualBpmStr}
                      onChange={(e) => setManualBpmStr(e.target.value)}
                      disabled={isRunningPipeline}
                    />
                  </div>
                </div>

                {/* Secondary Actions: Video/Audio File Upload, Mic Recording, PC Tab Audio Capture, 1-Click Demo */}
                <div className="intake-secondary-row">
                  <div className="intake-alt-actions">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="audio/*,video/mp4,video/quicktime,video/webm,.mp3,.wav,.m4a,.flac,.ogg,.mp4,.mov,.webm"
                      style={{ display: "none" }}
                      onChange={(e) => void handleFileUpload(e)}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isRunningPipeline}
                      title="音声ファイル（MP3/WAV/M4A）や画面収録動画（MOV/MP4）から音声を自動抽出して解析"
                    >
                      <Upload size={14} />
                      動画/音声ファイル (MP4/MOV/MP3)
                    </button>

                    <button
                      type="button"
                      className={`btn btn-sm ${
                        isRecordingMic ? "btn-danger" : "btn-secondary"
                      }`}
                      onClick={() => void handleToggleMicRecording()}
                      disabled={isRunningPipeline || isCapturingAudio}
                      title="iPhone・PCのマイクでスピーカー再生音やギター演奏を録音して解析"
                    >
                      {isRecordingMic ? (
                        <>
                          <Radio size={14} className="spin" />
                          録音停止して解析 ({formatSecShort(micSeconds)})
                        </>
                      ) : (
                        <>
                          <Mic size={14} />
                          マイク録音
                        </>
                      )}
                    </button>

                    {supportsTabCapture && (
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          isCapturingAudio ? "btn-danger" : "btn-secondary"
                        }`}
                        onClick={() => void handleToggleTabCapture()}
                        disabled={isRunningPipeline || isRecordingMic}
                        title="PCブラウザで再生中のYouTube / YouTube Musicタブ音声を直接取り込んで解析"
                      >
                        {isCapturingAudio ? (
                          <>
                            <Radio size={14} className="spin" />
                            キャプチャ停止 ({formatSecShort(captureSeconds)})
                          </>
                        ) : (
                          <>
                            <Radio size={14} />
                            タブ音声キャプチャ (PC)
                          </>
                        )}
                      </button>
                    )}

                    <button
                      id="demo-song-btn"
                      type="button"
                      className="btn btn-sage btn-sm"
                      onClick={() => void handleRunDemoSong()}
                      disabled={isRunningPipeline}
                    >
                      <Play size={14} />
                      デモ曲で今すぐ試す
                    </button>
                  </div>

                  <span className="intake-hint">
                    ※ AI推論はすべてブラウザ内で完結します
                  </span>
                </div>

                {/* Error Banner with Actionable Fallbacks */}
                {intakeError && (
                  <div className="alert-banner" role="alert">
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 700 }}>
                        <AlertCircle size={16} />
                        音声の自動取得が制限されました
                      </div>
                      <p style={{ marginTop: "0.25rem", opacity: 0.92, lineHeight: 1.55 }}>{intakeError}</p>
                      <div className="alert-banner-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload size={13} />
                          動画/音声ファイルを開く (.mov/.mp4/.mp3)
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleToggleMicRecording()}
                        >
                          <Mic size={13} />
                          マイクで録音して解析
                        </button>
                        {supportsTabCapture && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void handleToggleTabCapture()}
                          >
                            <Radio size={13} />
                            タブ音声キャプチャ (PC)
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      onClick={() => setIntakeError(null)}
                      aria-label="エラーを閉じる"
                    >
                      <X size={16} />
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Real-time 4-Stage Pipeline Progress Deck */}
            {isRunningPipeline && (
              <section className="pipeline-deck" aria-live="polite">
                <div className="pipeline-header">
                  <div className="pipeline-title">
                    <Loader2 size={18} className="spin" style={{ color: "var(--accent-amber-bright)" }} />
                    <span>{progress.message}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                    <span className="pipeline-percent">{progress.percent}%</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => abortRef.current?.abort()}
                    >
                      中止
                    </button>
                  </div>
                </div>

                <div className="progress-track">
                  <div
                    className="progress-fill"
                    style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                  />
                </div>

                <div className="pipeline-steps-row">
                  {[
                    { num: "STEP 01", name: "音声取得 & デコード" },
                    { num: "STEP 02", name: "ギター音源を分離抽出" },
                    { num: "STEP 03", name: "Basic Pitch 音高採譜" },
                    { num: "STEP 04", name: "Viterbi TAB譜最適化" },
                  ].map((st, idx) => (
                    <div
                      key={st.num}
                      className={`pipeline-step ${
                        idx < stageStepIndex
                          ? "done"
                          : idx === stageStepIndex
                            ? "active"
                            : ""
                      }`}
                    >
                      <span className="pipeline-step-num">{st.num}</span>
                      <span className="pipeline-step-name">{st.name}</span>
                    </div>
                  ))}
                </div>

                {progress.detail && (
                  <div className="pipeline-detail">{progress.detail}</div>
                )}
              </section>
            )}

            {/* Active Synced TAB Studio Workspace */}
            {activeScore ? (
              <SyncedTabPlayer
                score={activeScore}
                youtubeId={activeYoutubeId}
                thumbnailUrl={activeThumbUrl}
                separationMode={activeSeparationMode}
                originalAudioUrl={originalAudioUrl}
                guitarAudioUrl={guitarAudioUrl}
                backingAudioUrl={backingAudioUrl}
                savedSongId={savedSongId}
                isSaving={isSaving}
                onScoreChange={setActiveScore}
                onSaveToCloud={() => void handleSaveToCloud()}
                onReoptimizeTuning={handleReoptimizeTuning}
                onShowToast={showToast}
              />
            ) : (
              !isRunningPipeline && (
                <section className="workflow-strip" aria-label="使い方ステップ">
                  <div className="workflow-step-card">
                    <span className="workflow-num">01 / URL INPUT</span>
                    <h3>YouTube・YouTube Music URLを渡す</h3>
                    <p>
                      弾きたい曲のリンクを貼り付けて、イントロ・ソロなどの区間または全編を指定。ブラウザ内キャプチャや手元のMP3/WAVにも対応します。
                    </p>
                  </div>
                  <div className="workflow-step-card">
                    <span className="workflow-num">02 / GUITAR ISOLATION</span>
                    <h3>AI 6-Stem でギターの音だけを抽出</h3>
                    <p>
                      Meta の HTDemucs 6-Stem モデル（WebGPU/WASM）がドラム・ベース・ボーカルからギター音を分離し、Spotify Basic Pitch で精密採譜します。
                    </p>
                  </div>
                  <div className="workflow-step-card">
                    <span className="workflow-num">03 / SYNCED PLAYBACK</span>
                    <h3>音楽に合わせてTAB譜 & 指板を同期再生</h3>
                    <p>
                      原曲・ギター単体・伴奏のみ（マイナスワン）・TABシンセをワンクリック切替。速度調整やA-Bループでそのまま練習でき、Supabase に保存共有できます。
                    </p>
                  </div>
                </section>
              )
            )}
          </>
        ) : (
          /* Library View backed by Supabase */
          <section aria-label="保存済みTABライブラリ">
            <div className="library-header">
              <div>
                <h2 className="library-title">保存済み TAB ライブラリ</h2>
                <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginTop: "0.2rem" }}>
                  Supabase に保存された TAB譜・抽出ギター音源をいつでも呼び出して練習できます
                </p>
              </div>

              <div className="library-search">
                <Search size={15} style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  placeholder="曲名・アーティスト名で検索..."
                  value={librarySearch}
                  onChange={(e) => {
                    const v = e.target.value;
                    setLibrarySearch(v);
                    void refreshLibrary(v);
                  }}
                />
              </div>
            </div>

            {loadingLibrary ? (
              <div className="empty-state">
                <Loader2 size={24} className="spin" />
                <h3>ライブラリを読み込み中...</h3>
              </div>
            ) : librarySongs.length === 0 ? (
              <div className="empty-state">
                <Music size={30} style={{ color: "var(--accent-amber)" }} />
                <h3>まだ保存された TAB 譜がありません</h3>
                <p style={{ marginBottom: "1rem", fontSize: "0.88rem" }}>
                  スタジオで YouTube URL またはデモ曲を解析し、「Supabase に保存」を押すとここに追加されます。
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setView("studio")}
                >
                  スタジオへ戻る
                </button>
              </div>
            ) : (
              <div className="library-grid">
                {librarySongs.map((song) => (
                  <article key={song.id} className="library-card">
                    <div className="library-card-thumb">
                      {song.thumbnail_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={song.thumbnail_url} alt={song.title} />
                      ) : (
                        <div className="library-card-fallback">
                          <Guitar size={34} />
                        </div>
                      )}
                      <div className="library-card-badges">
                        <span className="card-chip">BPM {Math.round(song.bpm)}</span>
                        <span className="card-chip">
                          {formatSecShort(song.duration_sec)}
                        </span>
                      </div>
                    </div>

                    <div className="library-card-body">
                      <h3 className="library-card-title">{song.title}</h3>
                      <div className="library-card-artist">
                        {song.artist || "Guitar Track"}
                      </div>
                      <div className="library-card-stats">
                        <span className="pill-tag">{song.musical_key}</span>
                        <span className="pill-tag">
                          {TUNING_PRESETS[song.tuning]?.name.split(" ")[0] || song.tuning}
                        </span>
                        {song.capo > 0 && (
                          <span className="pill-tag amber">Capo {song.capo}F</span>
                        )}
                        <span className="pill-tag sage">{song.notes_count} 音</span>
                      </div>
                    </div>

                    <div className="library-card-footer">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleOpenSavedSong(song.id)}
                        disabled={openingSongId === song.id}
                      >
                        {openingSongId === song.id ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <Play size={13} />
                        )}
                        スタジオで開く
                      </button>

                      <div style={{ display: "flex", gap: "0.3rem" }}>
                        <Link
                          href={`/tabs/${song.id}`}
                          className="btn btn-ghost btn-icon"
                          title="個別ページを開く"
                        >
                          <ExternalLink size={15} />
                        </Link>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => void handleDeleteSavedSong(song.id, song.title)}
                          title="削除"
                          style={{ color: "#e5897a" }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {toastMsg && (
        <div className="toast-banner" role="status">
          <CheckCircle2 size={16} style={{ color: "var(--accent-sage)" }} />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}
