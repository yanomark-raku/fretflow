import { NextRequest, NextResponse } from "next/server";
import { parseYouTubeUrl, resolveYouTubeAudioStream } from "@/lib/youtube";

export const maxDuration = 120;

const CHUNK_SIZE = 512 * 1024; // 512 KB chunks avoid YouTube playback-speed throttling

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

  const { url: baseUrl, mimeType, contentLength, clientName, userAgent } = resolved.stream;

  const baseHeaders = {
    "User-Agent": userAgent,
    Accept: "*/*",
    Origin: "https://www.youtube.com",
    Referer: "https://www.youtube.com/",
  };

  try {
    // Fast path: chunked &range= streaming (~30x faster than un-ranged stream)
    if (contentLength && contentLength > 0 && contentLength <= 60 * 1024 * 1024) {
      const separator = baseUrl.includes("?") ? "&" : "?";
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            let pos = 0;
            while (pos < contentLength) {
              const end = Math.min(pos + CHUNK_SIZE - 1, contentLength - 1);
              const chunkUrl = `${baseUrl}${separator}range=${pos}-${end}`;
              const res = await fetch(chunkUrl, {
                headers: baseHeaders,
                cache: "no-store",
              });
              if (!res.ok) {
                throw new Error(`Upstream chunk failed (HTTP ${res.status})`);
              }
              const buf = new Uint8Array(await res.arrayBuffer());
              if (buf.byteLength === 0) break;
              controller.enqueue(buf);
              pos += buf.byteLength;
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });

      const headers = new Headers();
      headers.set("Content-Type", mimeType || "audio/mp4");
      headers.set("Content-Length", String(contentLength));
      headers.set("Cache-Control", "private, max-age=300");
      headers.set("X-FretFlow-Client", clientName);
      headers.set("X-FretFlow-Mode", "chunked-range");

      return new NextResponse(stream, { status: 200, headers });
    }

    // Fallback: direct streaming when contentLength is unavailable
    const upstream = await fetch(baseUrl, {
      headers: baseHeaders,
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
      upstream.headers.get("content-type") || mimeType || "audio/mp4"
    );
    const upstreamLen = upstream.headers.get("content-length");
    if (upstreamLen) {
      headers.set("Content-Length", upstreamLen);
    }
    headers.set("Cache-Control", "private, max-age=300");
    headers.set("X-FretFlow-Client", clientName);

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
