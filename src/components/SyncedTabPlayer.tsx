"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  Copy,
  Download,
  FileAudio,
  FileCode2,
  FileText,
  Guitar,
  Headphones,
  Layers,
  Loader2,
  Music2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Timer,
  Video,
} from "lucide-react";
import {
  TUNING_PRESETS,
  type PlaybackMixMode,
  type SeparationMode,
  type TabNote,
  type TabScore,
  type TuningId,
} from "@/types/tab";
import { GuitarSynthEngine } from "@/lib/audio/guitarSynth";
import {
  exportToAlphaTex,
  exportToAsciiTab,
  exportToMidiBytes,
} from "@/lib/audio/tabGenerator";
import { FretboardVisualizer } from "./FretboardVisualizer";
import { WaveformScrubber } from "./WaveformScrubber";
import { TabSheetView } from "./TabSheetView";

interface SyncedTabPlayerProps {
  score: TabScore;
  youtubeId: string | null;
  thumbnailUrl?: string;
  separationMode: SeparationMode;
  originalAudioUrl: string | null;
  guitarAudioUrl: string | null;
  backingAudioUrl: string | null;
  savedSongId: string | null;
  isSaving: boolean;
  onScoreChange: (nextScore: TabScore) => void;
  onSaveToCloud: () => void;
  onReoptimizeTuning?: (tuning: TuningId, capo: number) => void;
  onShowToast: (msg: string) => void;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function SyncedTabPlayer({
  score,
  youtubeId,
  thumbnailUrl,
  separationMode,
  originalAudioUrl,
  guitarAudioUrl,
  backingAudioUrl,
  savedSongId,
  isSaving,
  onScoreChange,
  onSaveToCloud,
  onReoptimizeTuning,
  onShowToast,
}: SyncedTabPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mixMode, setMixMode] = useState<PlaybackMixMode>(() =>
    originalAudioUrl ? "original" : guitarAudioUrl ? "guitar_solo" : "tab_synth"
  );
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [showYoutubeVideo, setShowYoutubeVideo] = useState(Boolean(youtubeId));
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStartBar, setLoopStartBar] = useState(0);
  const [loopEndBar, setLoopEndBar] = useState(Math.min(3, Math.max(0, score.measures.length - 1)));

  const originalAudioRef = useRef<HTMLAudioElement | null>(null);
  const guitarAudioRef = useRef<HTMLAudioElement | null>(null);
  const backingAudioRef = useRef<HTMLAudioElement | null>(null);
  const synthRef = useRef<GuitarSynthEngine | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const lastBeatIndexRef = useRef<number>(-1);
  const triggeredNoteIdsRef = useRef<Set<string>>(new Set());

  // Reset loop bar bounds when a new song loads
  useEffect(() => {
    setLoopStartBar(0);
    setLoopEndBar(Math.min(3, Math.max(0, score.measures.length - 1)));
    setCurrentTime(0);
    lastTimeRef.current = 0;
    triggeredNoteIdsRef.current.clear();
  }, [score.title, score.measures.length]);

  useEffect(() => {
    synthRef.current = new GuitarSynthEngine();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      synthRef.current?.dispose();
    };
  }, []);

  // Ensure mix mode stays valid if audio sources change
  useEffect(() => {
    if (mixMode === "original" && !originalAudioUrl) {
      setMixMode(guitarAudioUrl ? "guitar_solo" : "tab_synth");
    } else if (mixMode === "guitar_solo" && !guitarAudioUrl) {
      setMixMode(originalAudioUrl ? "original" : "tab_synth");
    } else if (mixMode === "backing_no_guitar" && !backingAudioUrl) {
      setMixMode(originalAudioUrl ? "original" : "tab_synth");
    }
  }, [originalAudioUrl, guitarAudioUrl, backingAudioUrl, mixMode]);

  const loopBounds = useMemo(() => {
    if (!loopEnabled || score.measures.length === 0) return null;
    const sIdx = Math.max(0, Math.min(loopStartBar, score.measures.length - 1));
    const eIdx = Math.max(sIdx, Math.min(loopEndBar, score.measures.length - 1));
    return {
      startBar: sIdx,
      endBar: eIdx,
      startSec: score.measures[sIdx].startTime,
      endSec: score.measures[eIdx].endTime,
    };
  }, [loopEnabled, loopStartBar, loopEndBar, score.measures]);

  const getPrimaryAudioElement = useCallback((): HTMLAudioElement | null => {
    if (mixMode === "original" || mixMode === "original_plus_synth") {
      return originalAudioRef.current;
    }
    if (mixMode === "guitar_solo") {
      return guitarAudioRef.current;
    }
    if (mixMode === "backing_no_guitar") {
      return backingAudioRef.current;
    }
    return null;
  }, [mixMode]);

  const applyVolumesAndSpeed = useCallback(() => {
    const pairs: Array<[HTMLAudioElement | null, boolean]> = [
      [originalAudioRef.current, mixMode === "original" || mixMode === "original_plus_synth"],
      [guitarAudioRef.current, mixMode === "guitar_solo"],
      [backingAudioRef.current, mixMode === "backing_no_guitar"],
    ];

    for (const [el, active] of pairs) {
      if (!el) continue;
      el.playbackRate = playbackRate;
      el.preservesPitch = true;
      el.volume = active ? (mixMode === "original_plus_synth" ? 0.65 : 1.0) : 0;
      el.muted = !active;
    }
    synthRef.current?.setVolume(mixMode === "original_plus_synth" ? 0.6 : 0.72);
  }, [mixMode, playbackRate]);

  useEffect(() => {
    applyVolumesAndSpeed();
  }, [applyVolumesAndSpeed]);

  const syncAllAudioElements = useCallback((targetTime: number) => {
    const safeT = Math.max(0, Math.min(targetTime, score.durationSec));
    for (const el of [
      originalAudioRef.current,
      guitarAudioRef.current,
      backingAudioRef.current,
    ]) {
      if (el && el.readyState >= 1) {
        try {
          el.currentTime = Math.min(safeT, Number.isFinite(el.duration) ? el.duration : safeT);
        } catch {
          // Ignore seek errors while metadata loads
        }
      }
    }
    lastTimeRef.current = safeT;
    setCurrentTime(safeT);
    triggeredNoteIdsRef.current.clear();
    lastBeatIndexRef.current = -1;
  }, [score.durationSec]);

  const stopPlayback = useCallback(() => {
    for (const el of [
      originalAudioRef.current,
      guitarAudioRef.current,
      backingAudioRef.current,
    ]) {
      el?.pause();
    }
    setIsPlaying(false);
  }, []);

  const togglePlay = useCallback(async () => {
    if (isPlaying) {
      stopPlayback();
      return;
    }

    const startAt =
      currentTime >= score.durationSec - 0.08
        ? loopBounds?.startSec ?? 0
        : loopBounds && (currentTime < loopBounds.startSec || currentTime >= loopBounds.endSec)
          ? loopBounds.startSec
          : currentTime;

    syncAllAudioElements(startAt);
    applyVolumesAndSpeed();

    const activeAudios = [
      originalAudioRef.current,
      guitarAudioRef.current,
      backingAudioRef.current,
    ].filter((el): el is HTMLAudioElement => Boolean(el && el.src));

    if (mixMode !== "tab_synth" && activeAudios.length > 0) {
      await Promise.allSettled(activeAudios.map((el) => el.play()));
    }

    lastFrameTsRef.current = performance.now();
    setIsPlaying(true);
  }, [
    isPlaying,
    stopPlayback,
    currentTime,
    score.durationSec,
    loopBounds,
    syncAllAudioElements,
    applyVolumesAndSpeed,
    mixMode,
  ]);

  // Keyboard shortcut: Spacebar toggles play/pause
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === "Space" &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        void togglePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay]);

  // Master 60fps synchronization loop (drives TAB playhead, fretboard, synth notes, metronome & A-B loop)
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    const beatDur = 60 / Math.max(40, score.bpm);
    const useSynth = mixMode === "tab_synth" || mixMode === "original_plus_synth";

    const tick = (nowTs: number) => {
      const dt = Math.min(0.1, (nowTs - lastFrameTsRef.current) / 1000);
      lastFrameTsRef.current = nowTs;

      const primaryAudio = getPrimaryAudioElement();
      let nextTime: number;

      if (primaryAudio && mixMode !== "tab_synth" && !primaryAudio.paused) {
        nextTime = primaryAudio.currentTime;
      } else {
        nextTime = lastTimeRef.current + dt * playbackRate;
      }

      // Enforce A-B Loop
      if (loopBounds && nextTime >= loopBounds.endSec) {
        syncAllAudioElements(loopBounds.startSec);
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      // End of track
      if (nextTime >= score.durationSec) {
        syncAllAudioElements(score.durationSec);
        stopPlayback();
        return;
      }

      const prevTime = lastTimeRef.current;

      // Fire TAB synth notes that cross the playhead
      if (useSynth && synthRef.current) {
        for (const note of score.notes) {
          if (
            note.time >= prevTime - 0.015 &&
            note.time <= nextTime + 0.015 &&
            !triggeredNoteIdsRef.current.has(note.id)
          ) {
            triggeredNoteIdsRef.current.add(note.id);
            synthRef.current.playGuitarNote(
              note.midi,
              note.duration / playbackRate,
              note.velocity,
              note.technique === "bend" ? note.bendSemitones ?? 1 : 0
            );
          }
        }
      }

      // Fire metronome click on beat crossings
      if (metronomeOn && synthRef.current) {
        const beatIdx = Math.floor(nextTime / beatDur);
        if (beatIdx !== lastBeatIndexRef.current && beatIdx >= 0) {
          lastBeatIndexRef.current = beatIdx;
          const beatsPerBar = score.timeSignature === "3/4" ? 3 : 4;
          synthRef.current.playMetronomeClick(beatIdx % beatsPerBar === 0);
        }
      }

      lastTimeRef.current = nextTime;
      setCurrentTime(nextTime);
      rafRef.current = requestAnimationFrame(tick);
    };

    lastFrameTsRef.current = performance.now();
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [
    isPlaying,
    mixMode,
    playbackRate,
    metronomeOn,
    loopBounds,
    score.bpm,
    score.durationSec,
    score.notes,
    score.timeSignature,
    getPrimaryAudioElement,
    syncAllAudioElements,
    stopPlayback,
  ]);

  const activeNotes = useMemo(
    () =>
      score.notes.filter(
        (n) => currentTime >= n.time - 0.025 && currentTime <= n.time + Math.max(0.16, n.duration)
      ),
    [score.notes, currentTime]
  );

  // Note edits inside TAB sheet
  const handleUpdateNote = (updated: TabNote) => {
    const nextNotes = score.notes.map((n) => (n.id === updated.id ? updated : n));
    const nextMeasures = score.measures.map((m) => ({
      ...m,
      notes: m.notes.map((n) => (n.id === updated.id ? updated : n)),
    }));
    onScoreChange({ ...score, notes: nextNotes, measures: nextMeasures });
  };

  const handleDeleteNote = (noteId: string) => {
    const nextNotes = score.notes.filter((n) => n.id !== noteId);
    const nextMeasures = score.measures.map((m) => ({
      ...m,
      notes: m.notes.filter((n) => n.id !== noteId),
    }));
    onScoreChange({ ...score, notes: nextNotes, measures: nextMeasures });
  };

  // Export handlers
  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const safeSlug = score.title.replace(/[^\w\u3040-\u30ff\u4e00-\u9faf-]+/g, "_").slice(0, 48) || "fretflow_tab";

  const handleCopyAscii = async () => {
    const ascii = exportToAsciiTab(score);
    await navigator.clipboard.writeText(ascii);
    onShowToast("ASCII TAB譜をクリップボードにコピーしました");
  };

  const handleDownloadAscii = () => {
    const ascii = exportToAsciiTab(score);
    triggerDownload(new Blob([ascii], { type: "text/plain;charset=utf-8" }), `${safeSlug}.tab.txt`);
  };

  const handleDownloadAlphaTex = () => {
    const tex = exportToAlphaTex(score);
    triggerDownload(new Blob([tex], { type: "text/plain;charset=utf-8" }), `${safeSlug}.alphatex`);
  };

  const handleDownloadMidi = () => {
    const bytes = exportToMidiBytes(score);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    triggerDownload(new Blob([copy.buffer], { type: "audio/midi" }), `${safeSlug}.mid`);
  };

  const handleDownloadGuitarStem = async () => {
    if (!guitarAudioUrl) return;
    const res = await fetch(guitarAudioUrl);
    const blob = await res.blob();
    triggerDownload(blob, `${safeSlug}_guitar_stem.wav`);
  };

  const handleShareUrl = async () => {
    if (!savedSongId) return;
    const shareUrl = `${window.location.origin}/tabs/${savedSongId}`;
    await navigator.clipboard.writeText(shareUrl);
    onShowToast("共有リンクをコピーしました");
  };

  const handleAuditionNote = (midi: number) => {
    synthRef.current?.playGuitarNote(midi, 0.55, 0.8);
  };

  return (
    <div className="studio-workspace">
      {/* Hidden synchronized HTML5 audio decks */}
      {originalAudioUrl && (
        <audio ref={originalAudioRef} src={originalAudioUrl} preload="auto" crossOrigin="anonymous" />
      )}
      {guitarAudioUrl && (
        <audio ref={guitarAudioRef} src={guitarAudioUrl} preload="auto" crossOrigin="anonymous" />
      )}
      {backingAudioUrl && (
        <audio ref={backingAudioRef} src={backingAudioUrl} preload="auto" crossOrigin="anonymous" />
      )}

      {/* Song Identity & Cloud Save Bar */}
      <div className="song-header-bar">
        <div className="song-identity">
          {thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumbnailUrl} alt={score.title} className="song-cover" />
          ) : (
            <div
              className="song-cover"
              style={{ display: "grid", placeItems: "center", color: "var(--accent-amber)" }}
            >
              <Guitar size={20} />
            </div>
          )}
          <div className="song-title-block">
            <h2 className="song-title-h2">{score.title}</h2>
            <div className="song-meta-strip">
              <span>{score.artist || "Guitar Track"}</span>
              <span className="pill-tag amber">BPM {Math.round(score.bpm)}</span>
              <span className="pill-tag">{score.musicalKey}</span>
              <span className="pill-tag sage">
                {separationMode === "ai_htdemucs_6s"
                  ? "HTDemucs 6-Stem AI分離"
                  : separationMode === "fast_dsp"
                    ? "高速DSPギター分離"
                    : "直接解析"}
              </span>
              {score.clipStartSec > 0 && (
                <span className="pill-tag">
                  区間 {formatTime(score.clipStartSec)}–{formatTime(score.clipEndSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="song-header-actions">
          {onReoptimizeTuning && (
            <select
              className="speed-select"
              value={score.tuning}
              onChange={(e) => onReoptimizeTuning(e.target.value as TuningId, score.capo)}
              aria-label="チューニング切替"
              title="チューニングを変更して指板運指を再最適化"
            >
              {Object.values(TUNING_PRESETS).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}

          {onReoptimizeTuning && (
            <select
              className="speed-select"
              value={score.capo}
              onChange={(e) => onReoptimizeTuning(score.tuning, Number(e.target.value))}
              aria-label="カポ切替"
              title="カポ位置を変更して指板運指を再最適化"
            >
              {[0, 1, 2, 3, 4, 5, 6, 7].map((c) => (
                <option key={c} value={c}>
                  {c === 0 ? "Capo なし" : `Capo ${c}F`}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSaveToCloud}
            disabled={isSaving}
          >
            {isSaving ? <Loader2 size={14} className="spin" /> : <Cloud size={14} />}
            {savedSongId ? "Supabase を更新" : "Supabase に保存"}
          </button>

          {savedSongId && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleShareUrl}
            >
              <Share2 size={14} />
              共有
            </button>
          )}
        </div>
      </div>

      {/* Sticky Transport + 5-Mode Stem Mixer Console */}
      <div className="transport-console">
        <div className="transport-row">
          <div className="transport-controls">
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              onClick={() => syncAllAudioElements(loopBounds?.startSec ?? 0)}
              title="先頭へ戻る"
              aria-label="先頭へ戻る"
            >
              <RotateCcw size={16} />
            </button>

            <button
              type="button"
              className="play-btn-main"
              onClick={() => void togglePlay()}
              title="再生 / 一時停止 (Space)"
              aria-label={isPlaying ? "一時停止" : "再生"}
            >
              {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />}
            </button>

            <div className="time-readout">
              {formatTime(currentTime)} <span>/ {formatTime(score.durationSec)}</span>
            </div>
          </div>

          {/* 5-Mode Real-Time Audio Mixer */}
          <div className="mix-switcher" role="group" aria-label="再生音源ミキサー">
            <button
              type="button"
              className={`mix-btn ${mixMode === "original" ? "active" : ""}`}
              onClick={() => setMixMode("original")}
              disabled={!originalAudioUrl}
              title="原曲とTAB譜を同期再生"
            >
              <Headphones size={13} />
              原曲
            </button>
            <button
              type="button"
              className={`mix-btn guitar-mode ${mixMode === "guitar_solo" ? "active" : ""}`}
              onClick={() => setMixMode("guitar_solo")}
              disabled={!guitarAudioUrl}
              title="抽出したギター音源だけを聴く"
            >
              <Guitar size={13} />
              ギター単体
            </button>
            <button
              type="button"
              className={`mix-btn ${mixMode === "backing_no_guitar" ? "active" : ""}`}
              onClick={() => setMixMode("backing_no_guitar")}
              disabled={!backingAudioUrl}
              title="ギターを抜いた伴奏に合わせて自分で弾く"
            >
              <SlidersHorizontal size={13} />
              伴奏のみ
            </button>
            <button
              type="button"
              className={`mix-btn ${mixMode === "tab_synth" ? "active" : ""}`}
              onClick={() => setMixMode("tab_synth")}
              title="生成されたTAB譜をギターシンセで再生"
            >
              <Music2 size={13} />
              TABシンセ
            </button>
            <button
              type="button"
              className={`mix-btn ${mixMode === "original_plus_synth" ? "active" : ""}`}
              onClick={() => setMixMode("original_plus_synth")}
              disabled={!originalAudioUrl}
              title="原曲にTABシンセを重ねて精度を確認"
            >
              <Layers size={13} />
              原曲+TAB
            </button>
          </div>

          {/* Practice Tools: Speed, Metronome, Loop, Auto-scroll, YouTube */}
          <div className="practice-controls">
            <select
              className="speed-select"
              value={playbackRate}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
              aria-label="再生速度"
              title="音程を維持したまま再生速度を変更"
            >
              <option value={0.5}>0.50x</option>
              <option value={0.65}>0.65x</option>
              <option value={0.75}>0.75x</option>
              <option value={0.85}>0.85x</option>
              <option value={1}>1.00x</option>
              <option value={1.15}>1.15x</option>
              <option value={1.25}>1.25x</option>
            </select>

            <button
              type="button"
              className={`toggle-chip ${loopEnabled ? "active" : ""}`}
              onClick={() => setLoopEnabled((v) => !v)}
              title="小節A-Bループ練習"
            >
              <Repeat size={13} />
              ループ
            </button>

            <button
              type="button"
              className={`toggle-chip ${metronomeOn ? "active" : ""}`}
              onClick={() => setMetronomeOn((v) => !v)}
              title="メトロノームクリック"
            >
              <Timer size={13} />
              クリック
            </button>

            <button
              type="button"
              className={`toggle-chip ${autoScroll ? "active" : ""}`}
              onClick={() => setAutoScroll((v) => !v)}
              title="再生に合わせて譜面を自動スクロール"
            >
              <Sparkles size={13} />
              自動追従
            </button>

            {youtubeId && (
              <button
                type="button"
                className={`toggle-chip ${showYoutubeVideo ? "active" : ""}`}
                onClick={() => setShowYoutubeVideo((v) => !v)}
              >
                <Video size={13} />
                動画
              </button>
            )}
          </div>
        </div>

        {/* Loop Bar Range Selector when Loop is ON */}
        {loopEnabled && score.measures.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.65rem",
              fontSize: "0.78rem",
              color: "var(--text-secondary)",
              flexWrap: "wrap",
            }}
          >
            <strong style={{ color: "var(--accent-amber-bright)" }}>A-B ループ区間:</strong>
            <label>
              開始小節{" "}
              <select
                className="speed-select"
                value={loopStartBar}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setLoopStartBar(v);
                  if (v > loopEndBar) setLoopEndBar(v);
                }}
              >
                {score.measures.map((m) => (
                  <option key={m.index} value={m.index}>
                    {m.index + 1}小節目
                  </option>
                ))}
              </select>
            </label>
            <span>〜</span>
            <label>
              終了小節{" "}
              <select
                className="speed-select"
                value={loopEndBar}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setLoopEndBar(Math.max(loopStartBar, v));
                }}
              >
                {score.measures.map((m) => (
                  <option key={m.index} value={m.index}>
                    {m.index + 1}小節目
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {/* Dual Waveform Scrubber */}
        <WaveformScrubber
          originalPeaks={score.originalPeaks}
          guitarPeaks={score.guitarPeaks}
          durationSec={score.durationSec}
          currentTime={currentTime}
          loopStartSec={loopBounds?.startSec ?? null}
          loopEndSec={loopBounds?.endSec ?? null}
          onSeek={(t) => syncAllAudioElements(t)}
        />
      </div>

      {/* Live Fretboard + Optional YouTube Reference Video */}
      {youtubeId && showYoutubeVideo ? (
        <div className="studio-split-bar">
          <div className="yt-player-card">
            <div className="yt-player-frame-wrap">
              <iframe
                src={`https://www.youtube.com/embed/${youtubeId}?start=${Math.floor(
                  score.clipStartSec
                )}&rel=0&modestbranding=1`}
                title={score.title}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
            <div className="yt-player-caption">
              <span>元動画リファレンス (YouTube)</span>
              <a
                href={`https://www.youtube.com/watch?v=${youtubeId}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--accent-amber-bright)", fontWeight: 600 }}
              >
                開く ↗
              </a>
            </div>
          </div>

          <FretboardVisualizer
            tuning={score.tuning}
            capo={score.capo}
            activeNotes={activeNotes}
            onPluckNote={handleAuditionNote}
          />
        </div>
      ) : (
        <FretboardVisualizer
          tuning={score.tuning}
          capo={score.capo}
          activeNotes={activeNotes}
          onPluckNote={handleAuditionNote}
        />
      )}

      {/* Synchronized Interactive 6-String TAB Sheet */}
      <TabSheetView
        score={score}
        currentTime={currentTime}
        isPlaying={isPlaying}
        autoScroll={autoScroll}
        loopMeasureRange={loopBounds ? [loopBounds.startBar, loopBounds.endBar] : null}
        onSeek={(t) => syncAllAudioElements(t)}
        onUpdateNote={handleUpdateNote}
        onDeleteNote={handleDeleteNote}
        onAuditionNote={handleAuditionNote}
      />

      {/* Export Bar */}
      <div className="song-header-bar">
        <div style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>エクスポート & 音源ダウンロード</strong> —
          DAW・Guitar Pro・練習用に書き出しできます
        </div>
        <div className="song-header-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyAscii}>
            <Copy size={13} />
            ASCIIコピー
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadAscii}>
            <FileText size={13} />
            TAB (.txt)
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadAlphaTex}>
            <FileCode2 size={13} />
            alphaTex
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadMidi}>
            <Download size={13} />
            MIDI (.mid)
          </button>
          {guitarAudioUrl && (
            <button type="button" className="btn btn-sage btn-sm" onClick={handleDownloadGuitarStem}>
              <FileAudio size={13} />
              抽出ギター (.wav)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
