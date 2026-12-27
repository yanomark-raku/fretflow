"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Edit3, Moon, Sun, Trash2, Check, Volume2 } from "lucide-react";
import {
  TUNING_PRESETS,
  type NoteTechnique,
  type TabMeasure,
  type TabNote,
  type TabScore,
} from "@/types/tab";

interface TabSheetViewProps {
  score: TabScore;
  currentTime: number;
  isPlaying: boolean;
  autoScroll: boolean;
  loopMeasureRange: [number, number] | null;
  onSeek: (timeSec: number) => void;
  onSetLoopMeasure?: (measureIdx: number) => void;
  onUpdateNote?: (updated: TabNote) => void;
  onDeleteNote?: (noteId: string) => void;
  onAuditionNote?: (midi: number) => void;
}

const STRING_SPACING = 17;
const TOP_PADDING = 34;
const BOTTOM_PADDING = 22;
const SVG_HEIGHT = TOP_PADDING + STRING_SPACING * 5 + BOTTOM_PADDING;
const MEASURE_WIDTH = 280;

function techniqueSymbol(tech: NoteTechnique): string {
  switch (tech) {
    case "bend":
      return "b";
    case "slide_up":
      return "/";
    case "slide_down":
      return "\\";
    case "hammer":
      return "h";
    case "pull":
      return "p";
    case "vibrato":
      return "~";
    default:
      return "";
  }
}

export function TabSheetView({
  score,
  currentTime,
  isPlaying,
  autoScroll,
  loopMeasureRange,
  onSeek,
  onUpdateNote,
  onDeleteNote,
  onAuditionNote,
}: TabSheetViewProps) {
  const [darkStage, setDarkStage] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [measuresPerRow, setMeasuresPerRow] = useState(4);

  const measureRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const lastScrolledRowRef = useRef<number>(-1);

  const preset = TUNING_PRESETS[score.tuning];

  useEffect(() => {
    const updateCols = () => {
      if (window.innerWidth < 680) setMeasuresPerRow(1);
      else if (window.innerWidth < 1040) setMeasuresPerRow(2);
      else setMeasuresPerRow(4);
    };
    updateCols();
    window.addEventListener("resize", updateCols);
    return () => window.removeEventListener("resize", updateCols);
  }, []);

  const activeMeasureIndex = useMemo(() => {
    const idx = score.measures.findIndex(
      (m) => currentTime >= m.startTime && currentTime < m.endTime
    );
    if (idx !== -1) return idx;
    if (score.measures.length === 0) return -1;
    if (currentTime >= score.measures[score.measures.length - 1].endTime) {
      return score.measures.length - 1;
    }
    return 0;
  }, [score.measures, currentTime]);

  // Auto-scroll smoothly when playback enters a new system row
  useEffect(() => {
    if (!autoScroll || !isPlaying || activeMeasureIndex < 0) return;
    const rowIdx = Math.floor(activeMeasureIndex / measuresPerRow);
    if (rowIdx !== lastScrolledRowRef.current) {
      lastScrolledRowRef.current = rowIdx;
      const el = measureRefs.current.get(activeMeasureIndex);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeMeasureIndex, autoScroll, isPlaying, measuresPerRow]);

  const selectedNote = useMemo(
    () => score.notes.find((n) => n.id === selectedNoteId) ?? null,
    [score.notes, selectedNoteId]
  );

  // Group measures into rows (systems)
  const rows = useMemo(() => {
    const out: TabMeasure[][] = [];
    for (let i = 0; i < score.measures.length; i += measuresPerRow) {
      out.push(score.measures.slice(i, i + measuresPerRow));
    }
    return out;
  }, [score.measures, measuresPerRow]);

  const inkColor = darkStage ? "#f3ece2" : "#1e1a16";
  const mutedColor = darkStage ? "#9d9084" : "#706558";
  const lineColor = darkStage ? "rgba(240, 226, 208, 0.22)" : "#c9bea8";
  const barColor = darkStage ? "rgba(240, 226, 208, 0.42)" : "#8c7f6c";
  const pillBg = darkStage ? "#171513" : "#faf5eb";

  const handleFretChange = (delta: number) => {
    if (!selectedNote || !onUpdateNote) return;
    const nextFret = Math.max(0, Math.min(22, selectedNote.fret + delta));
    const openMidi = TUNING_PRESETS[score.tuning].midi[6 - selectedNote.string] + score.capo;
    const updated: TabNote = {
      ...selectedNote,
      fret: nextFret,
      midi: openMidi + nextFret,
    };
    onUpdateNote(updated);
    onAuditionNote?.(updated.midi);
  };

  const handleStringChange = (newString: 1 | 2 | 3 | 4 | 5 | 6) => {
    if (!selectedNote || !onUpdateNote) return;
    const openMidi = TUNING_PRESETS[score.tuning].midi[6 - newString] + score.capo;
    // Keep same MIDI pitch if reachable on the new string, else keep fret
    const candidateFret = selectedNote.midi - openMidi;
    const fret = candidateFret >= 0 && candidateFret <= 22 ? candidateFret : selectedNote.fret;
    const updated: TabNote = {
      ...selectedNote,
      string: newString,
      fret,
      midi: openMidi + fret,
    };
    onUpdateNote(updated);
    onAuditionNote?.(updated.midi);
  };

  return (
    <section
      className={`tab-sheet-container ${darkStage ? "dark-stage" : ""}`}
      aria-label="ギターTAB譜"
    >
      <div className="tab-sheet-toolbar">
        <div className="tab-sheet-title">
          <span>6弦ギター TAB譜</span>
          <span
            style={{
              fontFamily: "var(--font-code)",
              fontSize: "0.75rem",
              opacity: 0.72,
            }}
          >
            {score.measures.length} 小節 / {score.notes.length} ノート / {score.timeSignature}
          </span>
        </div>

        <div className="tab-sheet-controls">
          <button
            type="button"
            className={`sheet-btn ${editMode ? "active" : ""}`}
            onClick={() => {
              setEditMode((v) => !v);
              setSelectedNoteId(null);
            }}
          >
            <Edit3 size={13} />
            {editMode ? "編集モード ON" : "フレット編集"}
          </button>

          <button
            type="button"
            className="sheet-btn"
            onClick={() => setDarkStage((v) => !v)}
            title="譜面の紙色とダークステージ表示を切り替え"
          >
            {darkStage ? <Sun size={13} /> : <Moon size={13} />}
            {darkStage ? "紙面表示" : "ダーク表示"}
          </button>
        </div>
      </div>

      {editMode && selectedNote && (
        <div className="note-editor-bar">
          <div>
            <strong>選択中ノート:</strong>{" "}
            <span style={{ fontFamily: "var(--font-code)" }}>
              {selectedNote.string}弦 {selectedNote.fret}フレット ({selectedNote.time.toFixed(2)}s)
            </span>
          </div>
          <div className="note-editor-controls">
            <button
              type="button"
              className="sheet-btn"
              onClick={() => handleFretChange(-1)}
            >
              フレット -1
            </button>
            <button
              type="button"
              className="sheet-btn"
              onClick={() => handleFretChange(1)}
            >
              フレット +1
            </button>
            <select
              className="sheet-btn"
              value={selectedNote.string}
              onChange={(e) =>
                handleStringChange(Number(e.target.value) as 1 | 2 | 3 | 4 | 5 | 6)
              }
              aria-label="弦を変更"
            >
              {[1, 2, 3, 4, 5, 6].map((s) => (
                <option key={s} value={s}>
                  {s}弦 ({preset.stringLabels[s - 1]})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="sheet-btn"
              onClick={() => onAuditionNote?.(selectedNote.midi)}
            >
              <Volume2 size={13} />
              試聴
            </button>
            <button
              type="button"
              className="sheet-btn"
              style={{ color: "#c8523f" }}
              onClick={() => {
                onDeleteNote?.(selectedNote.id);
                setSelectedNoteId(null);
              }}
            >
              <Trash2 size={13} />
              削除
            </button>
            <button
              type="button"
              className="sheet-btn active"
              onClick={() => setSelectedNoteId(null)}
            >
              <Check size={13} />
              完了
            </button>
          </div>
        </div>
      )}

      <div className="tab-sheet-viewport">
        {rows.map((rowMeasures, rowIdx) => (
          <div
            key={rowIdx}
            className="tab-system-row"
            style={{
              gridTemplateColumns: `repeat(${rowMeasures.length}, minmax(0, 1fr))`,
            }}
          >
            {rowMeasures.map((measure, colIdx) => {
              const isFirstInRow = colIdx === 0;
              const isCurrent = measure.index === activeMeasureIndex;
              const isLooped =
                loopMeasureRange !== null &&
                measure.index >= loopMeasureRange[0] &&
                measure.index <= loopMeasureRange[1];

              const leftMargin = isFirstInRow ? 34 : 10;
              const rightMargin = 10;
              const usableW = MEASURE_WIDTH - leftMargin - rightMargin;
              const measureDur = Math.max(0.01, measure.endTime - measure.startTime);

              const playheadRatio = isCurrent
                ? Math.max(0, Math.min(1, (currentTime - measure.startTime) / measureDur))
                : null;
              const playheadX =
                playheadRatio !== null ? leftMargin + playheadRatio * usableW : null;

              return (
                <div
                  key={measure.index}
                  ref={(el) => {
                    if (el) measureRefs.current.set(measure.index, el);
                    else measureRefs.current.delete(measure.index);
                  }}
                  className={`tab-measure-card ${isCurrent ? "is-current" : ""} ${
                    isLooped ? "is-looped" : ""
                  }`}
                  onClick={() => onSeek(measure.startTime)}
                  title={`小節 ${measure.index + 1} (${measure.startTime.toFixed(1)}s) にジャンプ`}
                >
                  <svg
                    className="tab-measure-svg"
                    viewBox={`0 0 ${MEASURE_WIDTH} ${SVG_HEIGHT}`}
                    preserveAspectRatio="none"
                  >
                    {/* Measure number */}
                    <text
                      x={leftMargin}
                      y={14}
                      fill={isCurrent ? "#db7c26" : mutedColor}
                      fontSize={10}
                      fontWeight={isCurrent ? 700 : 500}
                      fontFamily="var(--font-code)"
                    >
                      {measure.index + 1}
                    </text>

                    {/* Detected chord symbol */}
                    {measure.chord && (
                      <text
                        x={leftMargin + 26}
                        y={15}
                        fill={darkStage ? "#ef9c47" : "#a85212"}
                        fontSize={12.5}
                        fontWeight={700}
                        fontFamily="var(--font-sans)"
                      >
                        {measure.chord}
                      </text>
                    )}

                    {/* Tuning string labels on the left of each system */}
                    {isFirstInRow &&
                      preset.stringLabels.map((lbl, sIdx) => (
                        <text
                          key={sIdx}
                          x={14}
                          y={TOP_PADDING + sIdx * STRING_SPACING + 4}
                          textAnchor="middle"
                          fill={mutedColor}
                          fontSize={10.5}
                          fontWeight={600}
                          fontFamily="var(--font-code)"
                        >
                          {lbl}
                        </text>
                      ))}

                    {/* Subtle beat vertical grid guides */}
                    {Array.from({ length: measure.beatsPerMeasure }, (_, b) => {
                      if (b === 0) return null;
                      const bx = leftMargin + (b / measure.beatsPerMeasure) * usableW;
                      return (
                        <line
                          key={b}
                          x1={bx}
                          y1={TOP_PADDING}
                          x2={bx}
                          y2={TOP_PADDING + 5 * STRING_SPACING}
                          stroke={lineColor}
                          strokeDasharray="2 3"
                          strokeOpacity={0.5}
                          strokeWidth={0.8}
                        />
                      );
                    })}

                    {/* 6 Horizontal TAB staff lines */}
                    {[0, 1, 2, 3, 4, 5].map((sIdx) => {
                      const y = TOP_PADDING + sIdx * STRING_SPACING;
                      return (
                        <line
                          key={sIdx}
                          x1={isFirstInRow ? 26 : 0}
                          y1={y}
                          x2={MEASURE_WIDTH}
                          y2={y}
                          stroke={lineColor}
                          strokeWidth={1.1}
                        />
                      );
                    })}

                    {/* Left & Right Measure Barlines */}
                    <line
                      x1={isFirstInRow ? 26 : 0}
                      y1={TOP_PADDING}
                      x2={isFirstInRow ? 26 : 0}
                      y2={TOP_PADDING + 5 * STRING_SPACING}
                      stroke={barColor}
                      strokeWidth={isFirstInRow ? 2.2 : 1.3}
                    />
                    <line
                      x1={MEASURE_WIDTH - 1}
                      y1={TOP_PADDING}
                      x2={MEASURE_WIDTH - 1}
                      y2={TOP_PADDING + 5 * STRING_SPACING}
                      stroke={barColor}
                      strokeWidth={
                        measure.index === score.measures.length - 1 ? 3 : 1.3
                      }
                    />

                    {/* Synchronized Playhead Cursor */}
                    {playheadX !== null && (
                      <g>
                        <line
                          x1={playheadX}
                          y1={TOP_PADDING - 10}
                          x2={playheadX}
                          y2={TOP_PADDING + 5 * STRING_SPACING + 10}
                          stroke="#db7c26"
                          strokeWidth={2.2}
                        />
                        <polygon
                          points={`${playheadX - 4.5},${TOP_PADDING - 14} ${playheadX + 4.5},${TOP_PADDING - 14} ${playheadX},${TOP_PADDING - 8}`}
                          fill="#db7c26"
                        />
                      </g>
                    )}

                    {/* Fret Numbers */}
                    {measure.notes.map((note) => {
                      const rel = Math.max(
                        0.03,
                        Math.min(0.96, (note.time - measure.startTime) / measureDur)
                      );
                      const nx = leftMargin + rel * usableW;
                      const ny = TOP_PADDING + (note.string - 1) * STRING_SPACING;
                      const isSounding =
                        currentTime >= note.time - 0.03 &&
                        currentTime <= note.time + Math.max(0.14, note.duration);
                      const isSelected = selectedNoteId === note.id;
                      const tech = techniqueSymbol(note.technique);
                      const textStr = `${note.fret}${tech}`;
                      const boxW = textStr.length >= 2 ? 20 : 14;

                      return (
                        <g
                          key={note.id}
                          style={{ cursor: "pointer" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (editMode) {
                              setSelectedNoteId(note.id);
                              onAuditionNote?.(note.midi);
                            } else {
                              onSeek(note.time);
                              onAuditionNote?.(note.midi);
                            }
                          }}
                        >
                          {/* Subtle sustain tail */}
                          {note.duration > 0.25 && (
                            <line
                              x1={nx + boxW / 2}
                              y1={ny}
                              x2={Math.min(
                                MEASURE_WIDTH - 4,
                                nx + (note.duration / measureDur) * usableW * 0.7
                              )}
                              y2={ny}
                              stroke={isSounding ? "#db7c26" : "#4f9473"}
                              strokeWidth={2.4}
                              strokeOpacity={isSounding ? 0.85 : 0.35}
                              strokeLinecap="round"
                            />
                          )}

                          {/* Background mask so fret number cleanly breaks the staff line */}
                          <rect
                            x={nx - boxW / 2}
                            y={ny - 7.5}
                            width={boxW}
                            height={15}
                            rx={4}
                            fill={
                              isSelected
                                ? "#c8523f"
                                : isSounding
                                  ? "#db7c26"
                                  : pillBg
                            }
                          />

                          <text
                            x={nx}
                            y={ny + 4.2}
                            textAnchor="middle"
                            fill={isSelected || isSounding ? "#ffffff" : inkColor}
                            fontSize={12}
                            fontWeight={700}
                            fontFamily="var(--font-code)"
                          >
                            {textStr}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
