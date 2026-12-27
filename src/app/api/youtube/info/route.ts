import { NextRequest, NextResponse } from "next/server";
import { fetchYouTubeTrackMeta } from "@/lib/youtube";

export async function GET(request: NextRequest) {
  const url = request.nextUrl.searchParams.get("url");
  if (!url) {
    return NextResponse.json(
      { error: "URLパラメータを指定してください。" },
      { status: 400 }
    );
  }

  try {
    const meta = await fetchYouTubeTrackMeta(url);
    return NextResponse.json(meta);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "YouTube動画情報の取得に失敗しました。";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
