import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase";

const createTabSchema = z.object({
  youtube_id: z.string().nullable().optional(),
  youtube_url: z.string().nullable().optional(),
  source_type: z.enum(["youtube", "upload", "demo", "capture"]).default("youtube"),
  title: z.string().min(1).max(240),
  artist: z.string().max(200).optional().default(""),
  thumbnail_url: z.string().max(1000).optional().default(""),
  duration_sec: z.number().min(0).default(0),
  clip_start_sec: z.number().min(0).default(0),
  clip_end_sec: z.number().min(0).default(0),
  bpm: z.number().min(30).max(300).default(120),
  musical_key: z.string().max(40).default("C Major"),
  time_signature: z.string().max(10).default("4/4"),
  tuning: z.enum(["standard", "drop_d", "eb_standard", "open_g", "dadgad"]).default("standard"),
  capo: z.number().int().min(0).max(12).default(0),
  separation_mode: z.enum(["ai_htdemucs_6s", "fast_dsp", "none"]).default("ai_htdemucs_6s"),
  audio_path: z.string().nullable().optional(),
  guitar_stem_path: z.string().nullable().optional(),
  backing_stem_path: z.string().nullable().optional(),
  tab_data: z.record(z.string(), z.unknown()),
  alphatex: z.string().default(""),
  notes_count: z.number().int().min(0).default(0),
});

export async function GET(request: NextRequest) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase が設定されていません。" },
      { status: 500 }
    );
  }

  const q = request.nextUrl.searchParams.get("q")?.trim();
  const limitParam = Number(request.nextUrl.searchParams.get("limit") || "40");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 40;

  let query = supabase
    .from("tab_songs")
    .select(
      "id, youtube_id, youtube_url, source_type, title, artist, thumbnail_url, duration_sec, clip_start_sec, clip_end_sec, bpm, musical_key, time_signature, tuning, capo, separation_mode, audio_path, guitar_stem_path, backing_stem_path, notes_count, created_at, updated_at"
    )
    .order("created_at", { ascending: false })
    .limit(limit);

  if (q) {
    query = query.or(`title.ilike.%${q}%,artist.ilike.%${q}%`);
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ songs: data ?? [] });
}

export async function POST(request: NextRequest) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase が設定されていません。" },
      { status: 500 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "不正なJSONリクエストです。" }, { status: 400 });
  }

  const parsed = createTabSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "入力データが不正です。", issues: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from("tab_songs")
    .insert(parsed.data)
    .select("*")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ song: data }, { status: 201 });
}
