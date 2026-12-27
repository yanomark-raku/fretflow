"use client";

import React from "react";
import { TUNING_PRESETS, type TabNote, type TuningId } from "@/types/tab";

interface FretboardVisualizerProps {
  tuning: TuningId;
  capo: number;
  activeNotes: TabNote[];
  onPluckNote?: (midi: number) => void;
}

const NUM_FRETS = 18;
const INLAY_FRETS = new Set([3, 5, 7, 9, 15, 17]);
const DOUBLE_INLAY_FRET = 12;

export function FretboardVisualizer({
  tuning,
  capo,
  activeNotes,
  onPluckNote,
}: FretboardVisualizerProps) {
  const preset = TUNING_PRESETS[tuning];

  // Build quick lookup: string (1..6) -> active TabNote
  const activeByString = new Map<number, TabNote>();
  for (const note of activeNotes) {
    activeByString.set(note.string, note);
  }

  const width = 940;
  const height = 148;
  const nutX = 56;
  const boardTop = 22;
  const boardBottom = 122;
  const stringSpacing = (boardBottom - boardTop) / 5;
  const fretWidth = (width - nutX - 24) / NUM_FRETS;

  const getFretCenterX = (fret: number) => {
    if (fret === 0) return nutX - 18;
    return nutX + (fret - 0.5) * fretWidth;
  };

  const getStringY = (stringNum: number) => boardTop + (stringNum - 1) * stringSpacing;

  return (
    <section className="fretboard-panel" aria-label="ライブギター指板ビジュアライザー">
      <div className="fretboard-header">
        <span>
          <strong>ライブ指板モニター</strong> — {preset.label}
          {capo > 0 ? ` / カポ ${capo}F` : ""}
        </span>
        <span style={{ fontFamily: "var(--font-code)", fontSize: "0.75rem" }}>
          {activeNotes.length > 0
            ? activeNotes
                .map((n) => `${n.string}弦 ${n.fret}F`)
                .join("  •  ")
            : "再生すると押さえるフレットがリアルタイム点灯します"}
        </span>
      </div>

      <div className="fretboard-scroll">
        <svg
          className="fretboard-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="6弦ギターフレットボード"
        >
          <defs>
            <linearGradient id="rosewoodGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2c211a" />
              <stop offset="50%" stopColor="#231914" />
              <stop offset="100%" stopColor="#1b1410" />
            </linearGradient>
          </defs>

          {/* Rosewood neck surface */}
          <rect
            x={nutX}
            y={boardTop - 8}
            width={width - nutX - 24}
            height={boardBottom - boardTop + 16}
            rx={6}
            fill="url(#rosewoodGrad)"
            stroke="rgba(240, 226, 208, 0.14)"
            strokeWidth={1}
          />

          {/* Bone nut */}
          <rect
            x={nutX - 4}
            y={boardTop - 8}
            width={6}
            height={boardBottom - boardTop + 16}
            rx={2}
            fill="#e8dec9"
          />

          {/* Capo bar if capo > 0 */}
          {capo > 0 && capo <= NUM_FRETS && (
            <rect
              x={nutX + (capo - 0.65) * fretWidth}
              y={boardTop - 12}
              width={fretWidth * 0.35}
              height={boardBottom - boardTop + 24}
              rx={4}
              fill="rgba(219, 124, 38, 0.78)"
              stroke="#ffd29d"
              strokeWidth={1}
            />
          )}

          {/* Fret wires & pearl inlays */}
          {Array.from({ length: NUM_FRETS }, (_, idx) => {
            const fret = idx + 1;
            const x = nutX + fret * fretWidth;
            const centerX = x - fretWidth / 2;
            return (
              <g key={fret}>
                <line
                  x1={x}
                  y1={boardTop - 8}
                  x2={x}
                  y2={boardBottom + 8}
                  stroke="rgba(235, 224, 206, 0.28)"
                  strokeWidth={1.4}
                />
                {INLAY_FRETS.has(fret) && (
                  <circle
                    cx={centerX}
                    cy={(boardTop + boardBottom) / 2}
                    r={4.2}
                    fill="rgba(239, 228, 210, 0.24)"
                  />
                )}
                {fret === DOUBLE_INLAY_FRET && (
                  <>
                    <circle
                      cx={centerX}
                      cy={boardTop + stringSpacing * 1.5}
                      r={4}
                      fill="rgba(239, 228, 210, 0.28)"
                    />
                    <circle
                      cx={centerX}
                      cy={boardTop + stringSpacing * 3.5}
                      r={4}
                      fill="rgba(239, 228, 210, 0.28)"
                    />
                  </>
                )}
                {/* Fret number labels */}
                {[1, 3, 5, 7, 9, 12, 15, 17].includes(fret) && (
                  <text
                    x={centerX}
                    y={boardBottom + 22}
                    textAnchor="middle"
                    fill="#8c8075"
                    fontSize={10}
                    fontFamily="var(--font-code)"
                  >
                    {fret}
                  </text>
                )}
              </g>
            );
          })}

          {/* 6 Guitar Strings (1 = high e top, 6 = low E bottom) */}
          {[1, 2, 3, 4, 5, 6].map((stringNum) => {
            const y = getStringY(stringNum);
            const isActive = activeByString.has(stringNum);
            const gauge = 0.8 + (stringNum - 1) * 0.34;
            const label = preset.stringLabels[stringNum - 1];
            return (
              <g key={stringNum}>
                <text
                  x={16}
                  y={y + 4}
                  textAnchor="middle"
                  fill={isActive ? "#ef9c47" : "#a99d91"}
                  fontSize={11}
                  fontWeight={isActive ? 700 : 500}
                  fontFamily="var(--font-code)"
                >
                  {label}
                </text>
                <line
                  x1={nutX - 4}
                  y1={y}
                  x2={width - 24}
                  y2={y}
                  stroke={isActive ? "#f0a454" : "rgba(224, 212, 196, 0.48)"}
                  strokeWidth={isActive ? gauge + 0.8 : gauge}
                />
              </g>
            );
          })}

          {/* Active sounding fret markers */}
          {activeNotes.map((note) => {
            const displayFret = Math.min(NUM_FRETS, note.fret + capo);
            const cx = getFretCenterX(displayFret);
            const cy = getStringY(note.string);
            return (
              <g
                key={note.id}
                style={{ cursor: onPluckNote ? "pointer" : "default" }}
                onClick={() => onPluckNote?.(note.midi)}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={12.5}
                  fill="rgba(239, 156, 71, 0.25)"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r={9.5}
                  fill="#db7c26"
                  stroke="#fff5e6"
                  strokeWidth={1.6}
                />
                <text
                  x={cx}
                  y={cy + 3.8}
                  textAnchor="middle"
                  fill="#15100b"
                  fontSize={10.5}
                  fontWeight={700}
                  fontFamily="var(--font-code)"
                >
                  {note.fret}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
