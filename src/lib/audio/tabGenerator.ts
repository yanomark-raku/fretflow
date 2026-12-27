/**
 * Dynamic Programming (Viterbi) Guitar Fingering & TAB Generator
 *
 * Converts polyphonic MIDI note events into physically playable 6-string guitar TAB:
 * - Respects chosen Tuning (Standard, Drop D, Eb, Open G, DADGAD) & Capo
 * - Groups simultaneous notes into chord slices without reusing the same string
 * - Optimizes string/fret choices via Viterbi DP minimizing fret hand travel,
 *   finger stretch, awkward high frets, and string crossings
 * - Detects expressive techniques (bends, slides, hammer-ons, pull-offs, vibrato)
 * - Detects measure chord symbols
 * - Exports to ASCII TAB (.txt), alphaTex (.alphatex), and Standard MIDI (.mid)
 */

import type { NoteEventTime } from "@spotify/basic-pitch";
import {
  TUNING_PRESETS,
  type NoteTechnique,
  type TabMeasure,
  type TabNote,
  type TabScore,
  type TuningId,
} from "@/types/tab";

const MAX_FRET = 22;

interface CandidateFingering {
  /** string 1 (high e) .. 6 (low E) */
  string: 1 | 2 | 3 | 4 | 5 | 6;
  fret: number;
  midi: number;
  source: NoteEventTime;
}

interface ChordSlice {
  time: number;
  beat: number;
  notes: NoteEventTime[];
}

function getStringOpenMidi(tuning: TuningId, capo: number, stringNum: 1 | 2 | 3 | 4 | 5 | 6): number {
  // TUNING_PRESETS.midi is [str6, str5, str4, str3, str2, str1]
  const idx = 6 - stringNum;
  return TUNING_PRESETS[tuning].midi[idx] + capo;
}

function getCandidatesForMidi(
  note: NoteEventTime,
  tuning: TuningId,
  capo: number
): CandidateFingering[] {
  const midi = Math.round(note.pitchMidi);
  const res: CandidateFingering[] = [];
  for (let s = 1 as 1 | 2 | 3 | 4 | 5 | 6; s <= 6; s = (s + 1) as 1 | 2 | 3 | 4 | 5 | 6) {
    const fret = midi - getStringOpenMidi(tuning, capo, s);
    if (fret >= 0 && fret <= MAX_FRET) {
      res.push({ string: s, fret, midi, source: note });
    }
  }
  return res;
}

/**
 * Generates playable string-unique combinations for a chord slice (1..6 simultaneous notes).
 */
function buildChordVoicings(
  sliceNotes: NoteEventTime[],
  tuning: TuningId,
  capo: number
): CandidateFingering[][] {
  // Sort simultaneous notes from lowest pitch to highest, deduplicate identical MIDI pitches
  const byMidi = new Map<number, NoteEventTime>();
  for (const n of sliceNotes) {
    const m = Math.round(n.pitchMidi);
    const existing = byMidi.get(m);
    if (!existing || n.amplitude > existing.amplitude) {
      byMidi.set(m, n);
    }
  }
  const uniqueNotes = Array.from(byMidi.values())
    .sort((a, b) => b.amplitude - a.amplitude)
    .slice(0, 6)
    .sort((a, b) => a.pitchMidi - b.pitchMidi);

  const perNoteCandidates = uniqueNotes
    .map((n) => getCandidatesForMidi(n, tuning, capo))
    .filter((c) => c.length > 0);

  if (perNoteCandidates.length === 0) return [];

  const voicings: CandidateFingering[][] = [];
  const usedStrings = new Set<number>();
  const current: CandidateFingering[] = [];

  const backtrack = (idx: number) => {
    if (voicings.length >= 28) return; // Cap branching for performance
    if (idx === perNoteCandidates.length) {
      voicings.push([...current]);
      return;
    }
    const candidates = perNoteCandidates[idx];
    for (const cand of candidates) {
      if (usedStrings.has(cand.string)) continue;
      // Prune unplayable fret stretches early (> 5 frets between fretted notes)
      let stretchOk = true;
      if (cand.fret > 0) {
        for (const chosen of current) {
          if (chosen.fret > 0 && Math.abs(chosen.fret - cand.fret) > 5) {
            stretchOk = false;
            break;
          }
        }
      }
      if (!stretchOk) continue;

      usedStrings.add(cand.string);
      current.push(cand);
      backtrack(idx + 1);
      current.pop();
      usedStrings.delete(cand.string);
    }
  };

  backtrack(0);

  // If polyphonic combination couldn't fit within 5-fret stretch, drop weakest notes until playable
  if (voicings.length === 0 && uniqueNotes.length > 1) {
    const trimmed = [...uniqueNotes]
      .sort((a, b) => b.amplitude - a.amplitude)
      .slice(0, Math.max(1, uniqueNotes.length - 1));
    return buildChordVoicings(trimmed, tuning, capo);
  }

  return voicings;
}

function voicingCenterFret(voicing: CandidateFingering[]): number {
  const fretted = voicing.filter((v) => v.fret > 0);
  if (fretted.length === 0) return 0;
  return fretted.reduce((sum, v) => sum + v.fret, 0) / fretted.length;
}

function voicingIntrinsicCost(voicing: CandidateFingering[]): number {
  let cost = 0;
  const fretted = voicing.filter((v) => v.fret > 0);

  if (fretted.length > 0) {
    const minF = Math.min(...fretted.map((v) => v.fret));
    const maxF = Math.max(...fretted.map((v) => v.fret));
    const span = maxF - minF;
    // Penalize wide finger stretches
    cost += span * span * 0.85;
    // Gently prefer frets 0..12 over very high frets
    const avgF = voicingCenterFret(voicing);
    cost += avgF * 0.35;
    if (maxF > 14) cost += (maxF - 14) * 1.6;
  }

  // Reward idiomatic open strings slightly
  const openCount = voicing.filter((v) => v.fret === 0).length;
  cost -= openCount * 0.55;

  // For chords, prefer adjacent strings (natural strumming / fingerpicking shapes)
  if (voicing.length > 1) {
    const strings = voicing.map((v) => v.string).sort((a, b) => a - b);
    const gaps = strings[strings.length - 1] - strings[0] + 1 - strings.length;
    cost += gaps * 1.4;
  }

  return cost;
}

function transitionCost(
  prev: CandidateFingering[],
  next: CandidateFingering[],
  deltaTimeSec: number
): number {
  const prevCenter = voicingCenterFret(prev);
  const nextCenter = voicingCenterFret(next);
  const fretJump = Math.abs(nextCenter - prevCenter);

  // Fast passages punish large hand shifts much more heavily
  const speedWeight = deltaTimeSec < 0.25 ? 2.2 : deltaTimeSec < 0.6 ? 1.35 : 0.7;
  let cost = fretJump * speedWeight;

  // String continuity bonus for single-note melodies
  if (prev.length === 1 && next.length === 1) {
    const stringDiff = Math.abs(prev[0].string - next[0].string);
    cost += stringDiff * 0.45;
  }

  return cost;
}

function detectTechnique(
  note: CandidateFingering,
  prevNoteOnSameString?: TabNote
): { technique: NoteTechnique; bendSemitones?: number } {
  const bends = note.source.pitchBends;
  if (bends && bends.length >= 4) {
    // Basic Pitch pitchBends are in 1/3-semitone bins (approx)
    const maxBend = Math.max(...bends.map((b) => Math.abs(b)));
    const positivePeak = Math.max(...bends);
    if (positivePeak >= 2.2) {
      const semi = Math.min(2, Math.max(1, Math.round(positivePeak / 3)));
      return { technique: "bend", bendSemitones: semi };
    }
    // Check oscillating pitch bend -> vibrato
    let signFlips = 0;
    for (let i = 1; i < bends.length; i++) {
      if (bends[i] * bends[i - 1] < 0) signFlips++;
    }
    if (maxBend >= 1.1 && signFlips >= 3 && note.source.durationSeconds >= 0.35) {
      return { technique: "vibrato" };
    }
  }

  if (prevNoteOnSameString) {
    const gap = note.source.startTimeSeconds - (prevNoteOnSameString.time + prevNoteOnSameString.duration);
    const fretDiff = note.fret - prevNoteOnSameString.fret;
    if (gap <= 0.06 && gap >= -0.08 && Math.abs(fretDiff) >= 1) {
      if (Math.abs(fretDiff) <= 2 && note.fret > prevNoteOnSameString.fret && prevNoteOnSameString.fret > 0) {
        return { technique: "hammer" };
      }
      if (Math.abs(fretDiff) <= 2 && note.fret < prevNoteOnSameString.fret && note.fret > 0) {
        return { technique: "pull" };
      }
      if (Math.abs(fretDiff) >= 3 && Math.abs(fretDiff) <= 7 && prevNoteOnSameString.fret > 0 && note.fret > 0) {
        return { technique: fretDiff > 0 ? "slide_up" : "slide_down" };
      }
    }
  }

  return { technique: "normal" };
}

function detectMeasureChord(notes: TabNote[]): string | undefined {
  if (notes.length < 2) return undefined;
  const pcWeights = new Array<number>(12).fill(0);
  for (const n of notes) {
    const pc = ((n.midi % 12) + 12) % 12;
    pcWeights[pc] += n.duration * (0.6 + n.velocity);
  }

  const names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const templates: Array<{ suffix: string; intervals: number[] }> = [
    { suffix: "", intervals: [0, 4, 7] },
    { suffix: "m", intervals: [0, 3, 7] },
    { suffix: "5", intervals: [0, 7] },
    { suffix: "7", intervals: [0, 4, 7, 10] },
    { suffix: "m7", intervals: [0, 3, 7, 10] },
    { suffix: "maj7", intervals: [0, 4, 7, 11] },
  ];

  const totalWeight = pcWeights.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0) return undefined;

  let bestName: string | undefined;
  let bestScore = 0.48;

  for (let root = 0; root < 12; root++) {
    if (pcWeights[root] < totalWeight * 0.12) continue;
    for (const tpl of templates) {
      let inChord = 0;
      let matchedCount = 0;
      for (const iv of tpl.intervals) {
        const w = pcWeights[(root + iv) % 12];
        inChord += w;
        if (w > totalWeight * 0.08) matchedCount++;
      }
      if (matchedCount < Math.min(2, tpl.intervals.length)) continue;
      const coverage = inChord / totalWeight;
      const completeness = matchedCount / tpl.intervals.length;
      const score = coverage * 0.65 + completeness * 0.35 - (tpl.suffix === "5" ? 0.08 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestName = `${names[root]}${tpl.suffix}`;
      }
    }
  }

  return bestName;
}

export interface GenerateTabOptions {
  title: string;
  artist: string;
  bpm: number;
  musicalKey: string;
  tuning: TuningId;
  capo: number;
  timeSignature?: "4/4" | "3/4" | "6/8";
  durationSec: number;
  clipStartSec?: number;
  clipEndSec?: number;
  originalPeaks?: number[];
  guitarPeaks?: number[];
}

export function generateGuitarTabScore(
  rawNotes: NoteEventTime[],
  options: GenerateTabOptions
): TabScore {
  const {
    title,
    artist,
    bpm,
    musicalKey,
    tuning,
    capo,
    timeSignature = "4/4",
    durationSec,
    clipStartSec = 0,
    clipEndSec = durationSec,
    originalPeaks,
    guitarPeaks,
  } = options;

  const beatsPerMeasure = timeSignature === "3/4" ? 3 : 4;
  const beatDur = 60 / bpm;

  // Step 1: Group nearby onsets (<= 48ms) into chord slices
  const sorted = [...rawNotes].sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  const slices: ChordSlice[] = [];

  for (const note of sorted) {
    const last = slices[slices.length - 1];
    if (last && note.startTimeSeconds - last.time <= 0.048) {
      last.notes.push(note);
    } else {
      const quantizedBeat = Math.round((note.startTimeSeconds / beatDur) * 4) / 4;
      slices.push({
        time: note.startTimeSeconds,
        beat: Math.max(0, quantizedBeat),
        notes: [note],
      });
    }
  }

  // Step 2: Build candidate voicings per slice
  const sliceCandidates: Array<{ slice: ChordSlice; voicings: CandidateFingering[][] }> = [];
  for (const slice of slices) {
    const voicings = buildChordVoicings(slice.notes, tuning, capo);
    if (voicings.length > 0) {
      sliceCandidates.push({ slice, voicings });
    }
  }

  // Step 3: Viterbi Dynamic Programming to choose globally optimal guitar fingerings
  const chosenVoicings: CandidateFingering[][] = [];

  if (sliceCandidates.length > 0) {
    const dpCosts: number[][] = [];
    const dpBack: number[][] = [];

    for (let i = 0; i < sliceCandidates.length; i++) {
      const { slice, voicings } = sliceCandidates[i];
      const costs = new Array<number>(voicings.length).fill(Infinity);
      const back = new Array<number>(voicings.length).fill(0);

      for (let v = 0; v < voicings.length; v++) {
        const intrinsic = voicingIntrinsicCost(voicings[v]);
        if (i === 0) {
          costs[v] = intrinsic;
        } else {
          const prevVoicings = sliceCandidates[i - 1].voicings;
          const deltaTime = Math.max(0.01, slice.time - sliceCandidates[i - 1].slice.time);
          let bestPrevCost = Infinity;
          let bestPrevIdx = 0;

          for (let pv = 0; pv < prevVoicings.length; pv++) {
            const total = dpCosts[i - 1][pv] + transitionCost(prevVoicings[pv], voicings[v], deltaTime) + intrinsic;
            if (total < bestPrevCost) {
              bestPrevCost = total;
              bestPrevIdx = pv;
            }
          }
          costs[v] = bestPrevCost;
          back[v] = bestPrevIdx;
        }
      }

      dpCosts.push(costs);
      dpBack.push(back);
    }

    // Backtrack best path
    const lastLayer = dpCosts[dpCosts.length - 1];
    let bestIdx = 0;
    for (let v = 1; v < lastLayer.length; v++) {
      if (lastLayer[v] < lastLayer[bestIdx]) bestIdx = v;
    }

    const path = new Array<number>(sliceCandidates.length);
    for (let i = sliceCandidates.length - 1; i >= 0; i--) {
      path[i] = bestIdx;
      bestIdx = dpBack[i][bestIdx];
    }

    for (let i = 0; i < sliceCandidates.length; i++) {
      chosenVoicings.push(sliceCandidates[i].voicings[path[i]]);
    }
  }

  // Step 4: Materialize TabNotes with technique detection
  const tabNotes: TabNote[] = [];
  const lastNoteByString = new Map<number, TabNote>();
  let noteSeq = 0;

  for (let i = 0; i < sliceCandidates.length; i++) {
    const { slice } = sliceCandidates[i];
    const voicing = chosenVoicings[i];
    for (const cand of voicing) {
      const prevOnString = lastNoteByString.get(cand.string);
      const { technique, bendSemitones } = detectTechnique(cand, prevOnString);
      const rawBeats = cand.source.durationSeconds / beatDur;
      const quantDurBeats = Math.max(0.25, Math.round(rawBeats * 4) / 4);

      const noteObj: TabNote = {
        id: `n-${++noteSeq}`,
        string: cand.string,
        fret: cand.fret,
        midi: cand.midi,
        time: Number(cand.source.startTimeSeconds.toFixed(4)),
        duration: Number(cand.source.durationSeconds.toFixed(4)),
        beat: Number(slice.beat.toFixed(3)),
        durationBeats: quantDurBeats,
        velocity: Number(Math.min(1, Math.max(0.15, cand.source.amplitude)).toFixed(3)),
        technique,
        bendSemitones,
      };
      tabNotes.push(noteObj);
      lastNoteByString.set(cand.string, noteObj);
    }
  }

  // Step 5: Slice into measures
  const maxNoteEnd = tabNotes.reduce((m, n) => Math.max(m, n.time + n.duration), 0);
  const effectiveDuration = Math.max(durationSec, maxNoteEnd, beatsPerMeasure * beatDur);
  const measureDuration = beatsPerMeasure * beatDur;
  const totalMeasures = Math.max(1, Math.ceil(effectiveDuration / measureDuration));

  const measures: TabMeasure[] = [];
  for (let m = 0; m < totalMeasures; m++) {
    const startTime = m * measureDuration;
    const endTime = (m + 1) * measureDuration;
    const mNotes = tabNotes.filter((n) => n.time >= startTime - 0.01 && n.time < endTime - 0.01);
    measures.push({
      index: m,
      startTime: Number(startTime.toFixed(4)),
      endTime: Number(endTime.toFixed(4)),
      startBeat: m * beatsPerMeasure,
      beatsPerMeasure,
      chord: detectMeasureChord(mNotes),
      notes: mNotes,
    });
  }

  return {
    version: 1,
    title,
    artist,
    bpm,
    musicalKey,
    timeSignature,
    tuning,
    capo,
    durationSec: Number(effectiveDuration.toFixed(3)),
    clipStartSec,
    clipEndSec,
    measures,
    notes: tabNotes,
    originalPeaks,
    guitarPeaks,
  };
}

/**
 * Exports TabScore into classic 6-line monospaced ASCII Guitar TAB (.txt).
 */
export function exportToAsciiTab(score: TabScore): string {
  const preset = TUNING_PRESETS[score.tuning];
  const header = [
    `====================================================================`,
    `  ${score.title}`,
    `  Artist: ${score.artist || "Unknown"} | BPM: ${score.bpm} | Key: ${score.musicalKey}`,
    `  Tuning: ${preset.name}${score.capo > 0 ? ` | Capo: ${score.capo}` : ""} | Generated by FretFlow`,
    `====================================================================`,
    "",
  ];

  const lines: string[] = [...header];
  const measuresPerRow = 4;
  const slotsPerBeat = 4; // 16th-note resolution

  for (let rowStart = 0; rowStart < score.measures.length; rowStart += measuresPerRow) {
    const rowMeasures = score.measures.slice(rowStart, rowStart + measuresPerRow);
    const chordLineParts: string[] = ["   "];
    const stringLines = preset.stringLabels.map((lbl) => `${lbl.padEnd(2, " ")}|`);

    for (const measure of rowMeasures) {
      const slots = measure.beatsPerMeasure * slotsPerBeat;
      const grid: string[][] = Array.from({ length: 6 }, () => new Array(slots).fill("--"));
      const measureDur = Math.max(0.01, measure.endTime - measure.startTime);

      for (const note of measure.notes) {
        const rel = (note.time - measure.startTime) / measureDur;
        const slot = Math.min(slots - 1, Math.max(0, Math.round(rel * slots)));
        const rowIdx = note.string - 1;
        const techSuffix =
          note.technique === "bend"
            ? "b"
            : note.technique === "slide_up"
              ? "/"
              : note.technique === "slide_down"
                ? "\\"
                : note.technique === "hammer"
                  ? "h"
                  : note.technique === "pull"
                    ? "p"
                    : "";
        const label = `${note.fret}${techSuffix}`;
        grid[rowIdx][slot] = label.length >= 2 ? label.slice(0, 2) : `${label}-`;
      }

      const barWidth = slots * 2 + 1;
      const chordTag = `[${measure.index + 1}] ${measure.chord || ""}`;
      chordLineParts.push(chordTag.padEnd(barWidth, " "));

      for (let s = 0; s < 6; s++) {
        stringLines[s] += grid[s].join("") + "|";
      }
    }

    lines.push(chordLineParts.join(""));
    lines.push(...stringLines);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Exports TabScore into alphaTex format (.alphatex) compatible with alphaTab / Guitar Pro workflows.
 */
export function exportToAlphaTex(score: TabScore): string {
  const preset = TUNING_PRESETS[score.tuning];
  const midiToTexTuning = (m: number) => {
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const oct = Math.floor(m / 12) - 1;
    return `${names[m % 12]}${oct}`;
  };
  // alphaTex tuning order is high string (1) to low string (6)
  const tuningStr = [...preset.midi].reverse().map(midiToTexTuning).join(" ");
  const safeTitle = score.title.replace(/"/g, "'");
  const safeArtist = (score.artist || "Unknown").replace(/"/g, "'");

  const header = [
    `\\title "${safeTitle}"`,
    `\\artist "${safeArtist}"`,
    `\\tempo ${Math.round(score.bpm)}`,
    `\\tuning ${tuningStr}`,
    ...(score.capo > 0 ? [`\\capo ${score.capo}`] : []),
    ".",
  ];

  const barStrings: string[] = [];
  for (const measure of score.measures) {
    if (measure.notes.length === 0) {
      barStrings.push("r.1");
      continue;
    }

    // Group notes by quantized 16th slot inside measure
    const slots = measure.beatsPerMeasure * 4;
    const measureDur = Math.max(0.01, measure.endTime - measure.startTime);
    const bySlot = new Map<number, TabNote[]>();
    for (const n of measure.notes) {
      const slot = Math.min(slots - 1, Math.max(0, Math.round(((n.time - measure.startTime) / measureDur) * slots)));
      const arr = bySlot.get(slot) ?? [];
      arr.push(n);
      bySlot.set(slot, arr);
    }

    const tokens: string[] = [];
    const sortedSlots = Array.from(bySlot.keys()).sort((a, b) => a - b);
    for (let i = 0; i < sortedSlots.length; i++) {
      const s = sortedSlots[i];
      const nextS = i + 1 < sortedSlots.length ? sortedSlots[i + 1] : slots;
      const stepSlots = Math.max(1, nextS - s);
      const dur = stepSlots >= 8 ? 2 : stepSlots >= 4 ? 4 : stepSlots >= 2 ? 8 : 16;
      const chord = bySlot.get(s)!;
      if (chord.length === 1) {
        tokens.push(`${chord[0].fret}.${chord[0].string}.${dur}`);
      } else {
        const inner = chord.map((n) => `${n.fret}.${n.string}`).join(" ");
        tokens.push(`(${inner}).${dur}`);
      }
    }
    barStrings.push(tokens.join(" "));
  }

  return `${header.join("\n")}\n${barStrings.join(" |\n")} |\n`;
}

/**
 * Encodes TabScore into a Standard MIDI File (SMF Type 0) Uint8Array (.mid).
 */
export function exportToMidiBytes(score: TabScore): Uint8Array {
  const ticksPerBeat = 480;
  const bpm = Math.max(40, Math.min(260, score.bpm || 120));
  const usPerBeat = Math.round(60_000_000 / bpm);

  const encodeVarLen = (val: number): number[] => {
    let v = Math.max(0, Math.floor(val));
    const bytes = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      bytes.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    return bytes;
  };

  interface MidiEvt {
    tick: number;
    data: number[];
  }

  const events: MidiEvt[] = [
    // Set Tempo meta event
    {
      tick: 0,
      data: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff],
    },
    // Program Change: Acoustic/Electric Guitar Clean (GM #27 = Electric Guitar Clean)
    {
      tick: 0,
      data: [0xc0, 27],
    },
  ];

  const beatDur = 60 / bpm;
  for (const n of score.notes) {
    const startTick = Math.max(0, Math.round((n.time / beatDur) * ticksPerBeat));
    const endTick = Math.max(
      startTick + 30,
      Math.round(((n.time + Math.max(0.05, n.duration)) / beatDur) * ticksPerBeat)
    );
    const vel = Math.min(127, Math.max(35, Math.round(n.velocity * 115)));
    const pitch = Math.min(127, Math.max(0, Math.round(n.midi)));

    events.push({ tick: startTick, data: [0x90, pitch, vel] });
    events.push({ tick: endTick, data: [0x80, pitch, 0] });
  }

  events.sort((a, b) => a.tick - b.tick);

  const trackBytes: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    trackBytes.push(...encodeVarLen(delta), ...ev.data);
  }
  // End of track
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x00, // Format 0
    0x00, 0x01, // 1 track
    (ticksPerBeat >> 8) & 0xff,
    ticksPerBeat & 0xff,
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (trackBytes.length >> 24) & 0xff,
    (trackBytes.length >> 16) & 0xff,
    (trackBytes.length >> 8) & 0xff,
    trackBytes.length & 0xff,
  ];

  return new Uint8Array([...header, ...trackBytes]);
}
