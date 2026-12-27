import { notFound } from "next/navigation";
import { getSupabaseAdmin } from "@/lib/supabase";
import { FretFlowApp } from "@/components/FretFlowApp";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { TabSongRecord } from "@/types/tab";

export const dynamic = "force-dynamic";

export default async function SavedTabPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    notFound();
  }

  const [{ data: song }, { data: list }] = await Promise.all([
    supabase.from("tab_songs").select("*").eq("id", id).single(),
    supabase
      .from("tab_songs")
      .select(
        "id, youtube_id, youtube_url, source_type, title, artist, thumbnail_url, duration_sec, clip_start_sec, clip_end_sec, bpm, musical_key, time_signature, tuning, capo, separation_mode, audio_path, guitar_stem_path, backing_stem_path, notes_count, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  if (!song) {
    notFound();
  }

  return (
    <ErrorBoundary>
      <FretFlowApp
        initialSongs={(list ?? []) as Omit<TabSongRecord, "tab_data" | "alphatex">[]}
        initialActiveSong={song as TabSongRecord}
      />
    </ErrorBoundary>
  );
}
