export type TuningId = "standard" | "drop_d" | "eb_standard" | "open_g" | "dadgad";

export interface TuningPreset {
  id: TuningId;
  name: string;
  label: string;
  /** MIDI pitches from string 6 (lowest, thick E) to string 1 (highest, thin e) */
  midi: [number, number, number, number, number, number];
  /** String display names from string 1 (top line of TAB) to string 6 (bottom line of TAB) */
  stringLabels: [string, string, string, string, string, string];
}

export const TUNING_PRESETS: Record<TuningId, TuningPreset> = {
  standard: {
    id: "standard",
    name: "Standard (EADGBE)",
    label: "レギュラー (E A D G B e)",
    midi: [40, 45, 50, 55, 59, 64],
    stringLabels: ["e", "B", "G", "D", "A", "E"],
  },
  drop_d: {
    id: "drop_d",
    name: "Drop D (DADGBE)",
    label: "ドロップD (D A D G B e)",
    midi: [38, 45, 50, 55, 59, 64],
    stringLabels: ["e", "B", "G", "D", "A", "D"],
  },
  eb_standard: {
    id: "eb_standard",
    name: "Half-Step Down (Eb)",
    label: "半音下げ (Eb Ab Db Gb Bb eb)",
    midi: [39, 44, 49, 54, 58, 63],
    stringLabels: ["eb", "Bb", "Gb", "Db", "Ab", "Eb"],
  },
  open_g: {
    id: "open_g",
    name: "Open G (DGDGBD)",
    label: "オープンG (D G D G B D)",
    midi: [38, 43, 50, 55, 59, 62],
    stringLabels: ["D", "B", "G", "D", "G", "D"],
  },
  dadgad: {
    id: "dadgad",
    name: "DADGAD",
    label: "DADGAD (D A D G A D)",
    midi: [38, 45, 50, 55, 57, 62],
    stringLabels: ["D", "A", "G", "D", "A", "D"],
  },
};

export type SeparationMode = "ai_htdemucs_6s" | "fast_dsp" | "none";

export type PlaybackMixMode =
  | "original"
  | "guitar_solo"
  | "backing_no_guitar"
  | "tab_synth"
  | "original_plus_synth";

export type NoteTechnique = "normal" | "bend" | "slide_up" | "slide_down" | "hammer" | "pull" | "vibrato";

export interface TabNote {
  id: string;
  /** 1 = high e (top line of TAB), 6 = low E (bottom line of TAB) */
  string: 1 | 2 | 3 | 4 | 5 | 6;
  /** Fret number relative to capo (0 = open string / capo) */
  fret: number;
  /** MIDI note number */
  midi: number;
  /** Start time in seconds relative to analyzed clip start */
  time: number;
  /** Duration in seconds */
  duration: number;
  /** Beat position (0-based quarter note index from clip start) */
  beat: number;
  /** Quantized duration in beats (e.g., 0.25 = 16th, 0.5 = 8th, 1 = quarter) */
  durationBeats: number;
  /** Velocity / amplitude (0..1) */
  velocity: number;
  /** Detected guitar articulation */
  technique: NoteTechnique;
  /** Optional bend amount in semitones */
  bendSemitones?: number;
}

export interface TabMeasure {
  index: number;
  startTime: number;
  endTime: number;
  startBeat: number;
  beatsPerMeasure: number;
  chord?: string;
  notes: TabNote[];
}

export interface TabScore {
  version: 1;
  title: string;
  artist: string;
  bpm: number;
  musicalKey: string;
  timeSignature: "4/4" | "3/4" | "6/8";
  tuning: TuningId;
  capo: number;
  durationSec: number;
  clipStartSec: number;
  clipEndSec: number;
  measures: TabMeasure[];
  notes: TabNote[];
  /** Waveform overview peaks (0..1) for original & guitar stem */
  originalPeaks?: number[];
  guitarPeaks?: number[];
}

export interface TabSongRecord {
  id: string;
  youtube_id: string | null;
  youtube_url: string | null;
  source_type: "youtube" | "upload" | "demo" | "capture";
  title: string;
  artist: string;
  thumbnail_url: string;
  duration_sec: number;
  clip_start_sec: number;
  clip_end_sec: number;
  bpm: number;
  musical_key: string;
  time_signature: string;
  tuning: TuningId;
  capo: number;
  separation_mode: SeparationMode;
  audio_path: string | null;
  guitar_stem_path: string | null;
  backing_stem_path: string | null;
  tab_data: TabScore;
  alphatex: string;
  notes_count: number;
  created_at: string;
  updated_at: string;
}

export interface YouTubeTrackMeta {
  videoId: string;
  url: string;
  isYoutubeMusic: boolean;
  title: string;
  artist: string;
  thumbnailUrl: string;
  durationSec: number;
  audioAvailable: boolean;
  audioHint?: string;
}

export type PipelineStage =
  | "idle"
  | "fetching_audio"
  | "decoding_audio"
  | "loading_model"
  | "separating_guitar"
  | "transcribing_notes"
  | "optimizing_tab"
  | "saving"
  | "ready"
  | "error";

export interface PipelineProgress {
  stage: PipelineStage;
  percent: number;
  message: string;
  detail?: string;
}
