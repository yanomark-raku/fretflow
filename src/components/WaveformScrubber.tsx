"use client";

import React, { useEffect, useRef } from "react";

interface WaveformScrubberProps {
  originalPeaks?: number[];
  guitarPeaks?: number[];
  durationSec: number;
  currentTime: number;
  loopStartSec?: number | null;
  loopEndSec?: number | null;
  onSeek: (timeSec: number) => void;
}

export function WaveformScrubber({
  originalPeaks,
  guitarPeaks,
  durationSec,
  currentTime,
  loopStartSec,
  loopEndSec,
  onSeek,
}: WaveformScrubberProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(40, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const orig = originalPeaks && originalPeaks.length > 0 ? originalPeaks : [];
    const guit = guitarPeaks && guitarPeaks.length > 0 ? guitarPeaks : orig;
    const count = Math.max(orig.length, guit.length, 120);
    const barW = w / count;
    const midY = h / 2;
    const progressRatio = durationSec > 0 ? Math.min(1, Math.max(0, currentTime / durationSec)) : 0;

    // Subtle center baseline
    ctx.strokeStyle = "rgba(240, 226, 208, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    for (let i = 0; i < count; i++) {
      const x = i * barW;
      const ratio = i / count;
      const played = ratio <= progressRatio;

      // Original mix background envelope
      const oVal = orig[i] ?? 0.18;
      const oH = Math.max(2, oVal * (h * 0.82));
      ctx.fillStyle = played
        ? "rgba(219, 124, 38, 0.34)"
        : "rgba(183, 171, 160, 0.18)";
      ctx.fillRect(x + 0.5, midY - oH / 2, Math.max(1.2, barW - 1.2), oH);

      // Extracted Guitar stem foreground envelope
      const gVal = guit[i] ?? oVal * 0.7;
      const gH = Math.max(1.5, gVal * (h * 0.72));
      ctx.fillStyle = played
        ? "rgba(116, 198, 157, 0.92)"
        : "rgba(79, 148, 115, 0.58)";
      ctx.fillRect(x + 0.5, midY - gH / 2, Math.max(1.2, barW - 1.2), gH);
    }
  }, [originalPeaks, guitarPeaks, durationSec, currentTime]);

  const seekFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el || durationSec <= 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(ratio * durationSec);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    seekFromClientX(e.clientX);
  };

  const playheadPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (currentTime / durationSec) * 100)) : 0;

  const hasLoop =
    loopStartSec !== null &&
    loopStartSec !== undefined &&
    loopEndSec !== null &&
    loopEndSec !== undefined &&
    loopEndSec > loopStartSec &&
    durationSec > 0;

  return (
    <div
      ref={containerRef}
      className="waveform-scrubber"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      role="slider"
      aria-label="再生位置シークバー"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationSec)}
      aria-valuenow={Math.round(currentTime)}
      tabIndex={0}
    >
      <canvas ref={canvasRef} className="waveform-canvas" />

      {hasLoop && (
        <div
          className="waveform-loop-band"
          style={{
            left: `${(loopStartSec! / durationSec) * 100}%`,
            width: `${((loopEndSec! - loopStartSec!) / durationSec) * 100}%`,
          }}
        />
      )}

      <div className="waveform-playhead" style={{ left: `${playheadPct}%` }} />

      <div className="waveform-legend">
        <span>
          <i className="legend-dot" style={{ background: "rgba(219, 124, 38, 0.55)" }} />
          原曲
        </span>
        <span>
          <i className="legend-dot" style={{ background: "#6fc499" }} />
          抽出ギター
        </span>
      </div>
    </div>
  );
}
