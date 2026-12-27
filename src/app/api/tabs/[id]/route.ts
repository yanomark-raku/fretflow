import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin, STORAGE_BUCKET } from "@/lib/supabase";

const updateTabSchema = z.object({
  title: z.string().min(1).max(240).optional(),
  artist: z.string().max(200).optional(),
  bpm: z.number().min(30).max(300).optional(),
  musical_key: z.string().max(40).optional(),
  tuning: z.enum(["standard", "drop_d", "eb_standard", "open_g", "dadgad"]).optional(),
  capo: z.number().int().min(0).max(12).optional(),
  audio_path: z.string().nullable().optional(),
  guitar_stem_path: z.string().nullable().optional(),
  backing_stem_path: z.string().nullable().optional(),
  tab_data: z.record(z.string(), z.unknown()).optional(),
  alphatex: z.string().optional(),
  notes_count: z.number().int().min(0).optional(),
});

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase が設定されていません。" },
      { status: 500 }
    );
  }

  const { data, error } = await supabase
    .from("tab_songs")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: "指定されたTAB譜が見つかりませんでした。" },
      { status: 404 }
    );
  }

  return NextResponse.json({ song: data });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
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

  const parsed = updateTabSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "更新データが不正です。", issues: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from("tab_songs")
    .update(parsed.data)
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ song: data });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase が設定されていません。" },
      { status: 500 }
    );
  }

  // Look up associated storage files before deletion
  const { data: existing } = await supabase
    .from("tab_songs")
    .select("audio_path, guitar_stem_path, backing_stem_path")
    .eq("id", id)
    .single();

  const pathsToRemove = [
    existing?.audio_path,
    existing?.guitar_stem_path,
    existing?.backing_stem_path,
  ].filter((p): p is string => Boolean(p && !p.startsWith("http")));

  if (pathsToRemove.length > 0) {
    await supabase.storage.from(STORAGE_BUCKET).remove(pathsToRemove);
  }

  const { error } = await supabase.from("tab_songs").delete().eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
