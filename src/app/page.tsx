import { getSupabaseAdmin } from "@/lib/supabase";
import { FretFlowApp } from "@/components/FretFlowApp";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { TabSongRecord } from "@/types/tab";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let initialSongs: Omit<TabSongRecord, "tab_data" | "alphatex">[] = [];

  const supabase = getSupabaseAdmin();
  if (supabase) {
    const { data } = await supabase
      .from("tab_songs")
      .select(
        "id, youtube_id, youtube_url, source_type, title, artist, thumbnail_url, duration_sec, clip_start_sec, clip_end_sec, bpm, musical_key, time_signature, tuning, capo, separation_mode, audio_path, guitar_stem_path, backing_stem_path, notes_count, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(40);

    if (data) {
      initialSongs = data as Omit<TabSongRecord, "tab_data" | "alphatex">[];
    }
  }

  return (
    <ErrorBoundary>
      <FretFlowApp initialSongs={initialSongs} />
    </ErrorBoundary>
  );
}
