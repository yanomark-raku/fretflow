import { NextRequest, NextResponse } from "next/server";
import { parseYouTubeUrl, resolveYouTubeAudioStream } from "@/lib/youtube";

export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const videoIdParam =
    request.nextUrl.searchParams.get("videoId") ||
    request.nextUrl.searchParams.get("url");

  if (!videoIdParam) {
    return NextResponse.json(
      { error: "videoId または url を指定してください。" },
      { status: 400 }
    );
  }

  const parsed = parseYouTubeUrl(videoIdParam);
  if (!parsed) {
    return NextResponse.json(
      { error: "無効な YouTube 動画ID です。" },
      { status: 400 }
    );
  }

  const resolved = await resolveYouTubeAudioStream(parsed.videoId);
  if (!resolved.stream) {
    return NextResponse.json(
      {
        error:
          resolved.reason ||
          "YouTubeからの自動音声抽出に失敗しました。画面内プレイヤーからのタブ音声キャプチャ、または音声ファイルアップロードをご利用ください。",
        code: "YOUTUBE_AUDIO_BLOCKED",
      },
      { status: 502 }
    );
  }

  try {
    const upstream = await fetch(resolved.stream.url, {
      headers: {
        "User-Agent": resolved.stream.userAgent,
        Accept: "*/*",
        Origin: "https://www.youtube.com",
        Referer: "https://www.youtube.com/",
      },
      cache: "no-store",
    });

    if (!upstream.ok || !upstream.body) {
      return NextResponse.json(
        {
          error: `音声ストリームのダウンロードに失敗しました (HTTP ${upstream.status})。タブ音声キャプチャまたはファイル読み込みをお試しください。`,
          code: "UPSTREAM_STREAM_FAILED",
        },
        { status: 502 }
      );
    }

    const headers = new Headers();
    headers.set(
      "Content-Type",
      upstream.headers.get("content-type") || resolved.stream.mimeType || "audio/mp4"
    );
    const contentLength =
      upstream.headers.get("content-length") ||
      (resolved.stream.contentLength ? String(resolved.stream.contentLength) : null);
    if (contentLength) {
      headers.set("Content-Length", contentLength);
    }
    headers.set("Cache-Control", "private, max-age=300");
    headers.set("X-FretFlow-Client", resolved.stream.clientName);

    return new NextResponse(upstream.body, {
      status: 200,
      headers,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "音声ストリーム転送中にエラーが発生しました。";
    return NextResponse.json(
      { error: message, code: "STREAM_PROXY_ERROR" },
      { status: 502 }
    );
  }
}
