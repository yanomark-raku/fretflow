import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin, STORAGE_BUCKET } from "@/lib/supabase";

const signedUploadSchema = z.object({
  songId: z.string().uuid(),
  kind: z.enum(["original", "guitar", "backing"]),
  extension: z.enum(["wav", "mp3", "m4a", "webm", "ogg"]).default("wav"),
});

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

  const parsed = signedUploadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "パラメータが不正です。" }, { status: 400 });
  }

  const { songId, kind, extension } = parsed.data;
  const objectPath = `${songId}/${kind}.${extension}`;

  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUploadUrl(objectPath, { upsert: true });

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message || "アップロードURLの発行に失敗しました。" },
      { status: 500 }
    );
  }

  return NextResponse.json({
    path: objectPath,
    token: data.token,
    signedUrl: data.signedUrl,
  });
}
