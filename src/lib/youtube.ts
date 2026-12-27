import type { YouTubeTrackMeta } from "@/types/tab";

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function parseYouTubeUrl(rawUrl: string): {
  videoId: string;
  isYoutubeMusic: boolean;
  canonicalUrl: string;
} | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return {
      videoId: trimmed,
      isYoutubeMusic: false,
      canonicalUrl: `https://www.youtube.com/watch?v=${trimmed}`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const isYoutubeMusic = host === "music.youtube.com";
  let videoId: string | null = null;

  if (host === "youtu.be") {
    videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    if (parsed.searchParams.get("v")) {
      videoId = parsed.searchParams.get("v");
    } else {
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
        videoId = parts[1];
      }
    }
  }

  if (!videoId || !VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }

  return {
    videoId,
    isYoutubeMusic,
    canonicalUrl: isYoutubeMusic
      ? `https://music.youtube.com/watch?v=${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`,
  };
}

interface InnertubeAdaptiveFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  audioQuality?: string;
  audioSampleRate?: string;
}

interface InnertubePlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    lengthSeconds?: string;
    thumbnail?: {
      thumbnails?: Array<{ url: string; width?: number; height?: number }>;
    };
  };
  streamingData?: {
    adaptiveFormats?: InnertubeAdaptiveFormat[];
    formats?: InnertubeAdaptiveFormat[];
  };
}

interface InnertubeClientProfile {
  name: string;
  endpoint: string;
  userAgent: string;
  client: Record<string, string | number>;
}

const INNERTUBE_CLIENTS: InnertubeClientProfile[] = [
  {
    name: "ANDROID_VR",
    endpoint: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    client: {
      clientName: "ANDROID_VR",
      clientVersion: "1.60.19",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      osName: "Android",
      osVersion: "12L",
      hl: "ja",
      gl: "JP",
    },
  },
  {
    name: "IOS",
    endpoint: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    client: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "ja",
      gl: "JP",
    },
  },
  {
    name: "ANDROID_MUSIC",
    endpoint: "https://music.youtube.com/youtubei/v1/player?prettyPrint=false",
    userAgent:
      "com.google.android.apps.youtube.music/7.29.52 (Linux; U; Android 14) gzip",
    client: {
      clientName: "ANDROID_MUSIC",
      clientVersion: "7.29.52",
      androidSdkVersion: 34,
      osName: "Android",
      osVersion: "14",
      hl: "ja",
      gl: "JP",
    },
  },
];

export interface ResolvedAudioStream {
  url: string;
  mimeType: string;
  contentLength: number | null;
  bitrate: number;
  clientName: string;
  userAgent: string;
  meta: {
    title: string;
    artist: string;
    durationSec: number;
    thumbnailUrl: string;
  };
}

function pickBestAudioFormat(
  formats: InnertubeAdaptiveFormat[]
): InnertubeAdaptiveFormat | null {
  const withUrl = formats.filter(
    (f) => typeof f.url === "string" && f.url.length > 0 && f.mimeType?.startsWith("audio/")
  );
  if (withUrl.length === 0) return null;

  // Prefer audio/mp4 (AAC/m4a) which decodes cleanly across Safari, Chrome, Firefox, and Edge
  const mp4Formats = withUrl.filter((f) => f.mimeType?.includes("audio/mp4"));
  const pool = mp4Formats.length > 0 ? mp4Formats : withUrl;

  // Sort by bitrate descending, preferring ~128kbps (good fidelity without huge download)
  const sorted = [...pool].sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  const medium = sorted.find((f) => (f.bitrate ?? 0) <= 165000 && (f.bitrate ?? 0) >= 64000);
  return medium ?? sorted[0];
}

function normalizeYouTubeRestrictionReason(rawReason: string): string {
  const lower = rawReason.toLowerCase();
  if (
    lower.includes("bot") ||
    lower.includes("sign in") ||
    rawReason.includes("ログイン") ||
    lower.includes("login_required")
  ) {
    return "YouTube側のアクセス制限（クラウドサーバーからの自動音声取得ブロック）により、この動画の音声をサーバー経由で直接取得できませんでした。画面収録などの動画/音声ファイル（.mov/.mp4/.mp3/.wav）の読み込み、マイク録音、またはPCブラウザのタブ音声キャプチャから解析できます。";
  }
  if (lower.includes("age") || rawReason.includes("年齢")) {
    return "年齢制限のある動画のため自動音声取得ができません。動画/音声ファイルまたはマイク録音から解析してください。";
  }
  return rawReason;
}

export async function resolveYouTubeAudioStream(
  videoId: string
): Promise<{ stream: ResolvedAudioStream | null; reason?: string; meta?: ResolvedAudioStream["meta"] }> {
  let lastReason = "音声ストリームの取得に失敗しました";
  let fallbackMeta: ResolvedAudioStream["meta"] | undefined;

  for (const profile of INNERTUBE_CLIENTS) {
    try {
      const res = await fetch(profile.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": profile.userAgent,
          Accept: "application/json",
        },
        body: JSON.stringify({
          videoId,
          context: { client: profile.client },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        cache: "no-store",
      });

      if (!res.ok) {
        lastReason = `${profile.name}: HTTP ${res.status}`;
        continue;
      }

      const data = (await res.json()) as InnertubePlayerResponse;
      const details = data.videoDetails;
      const thumbs = details?.thumbnail?.thumbnails ?? [];
      const bestThumb =
        thumbs[thumbs.length - 1]?.url ||
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      if (details?.title) {
        fallbackMeta = {
          title: details.title,
          artist: details.author || "YouTube",
          durationSec: Number(details.lengthSeconds || 0),
          thumbnailUrl: bestThumb,
        };
      }

      if (data.playabilityStatus?.status !== "OK") {
        lastReason =
          data.playabilityStatus?.reason ||
          data.playabilityStatus?.status ||
          `${profile.name}: unplayable`;
        continue;
      }

      const adaptive = data.streamingData?.adaptiveFormats ?? [];
      const picked = pickBestAudioFormat(adaptive);
      if (!picked?.url) {
        lastReason = `${profile.name}: no direct audio url`;
        continue;
      }

      const rawMime = (picked.mimeType || "audio/mp4").split(";")[0].trim();
      return {
        stream: {
          url: picked.url,
          mimeType: rawMime,
          contentLength: picked.contentLength ? Number(picked.contentLength) : null,
          bitrate: picked.bitrate ?? 128000,
          clientName: profile.name,
          userAgent: profile.userAgent,
          meta: fallbackMeta ?? {
            title: `YouTube Track (${videoId})`,
            artist: "YouTube",
            durationSec: 0,
            thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          },
        },
        meta: fallbackMeta,
      };
    } catch (err) {
      lastReason = err instanceof Error ? err.message : "Innertube network error";
    }
  }

  return {
    stream: null,
    reason: normalizeYouTubeRestrictionReason(lastReason),
    meta: fallbackMeta,
  };
}

export async function fetchYouTubeTrackMeta(rawUrl: string): Promise<YouTubeTrackMeta> {
  const parsed = parseYouTubeUrl(rawUrl);
  if (!parsed) {
    throw new Error("有効な YouTube または YouTube Music の URL を入力してください。");
  }

  const { videoId, isYoutubeMusic, canonicalUrl } = parsed;

  // Run oEmbed and Innertube resolution in parallel for speed and resilience
  const [oembedResult, innertubeResult] = await Promise.all([
    fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`
      )}&format=json`,
      { cache: "no-store" }
    )
      .then(async (r) => (r.ok ? ((await r.json()) as { title?: string; author_name?: string; thumbnail_url?: string }) : null))
      .catch(() => null),
    resolveYouTubeAudioStream(videoId),
  ]);

  const title =
    innertubeResult.meta?.title ||
    oembedResult?.title ||
    `YouTube Track (${videoId})`;
  const artist =
    innertubeResult.meta?.artist ||
    oembedResult?.author_name ||
    "YouTube";
  const thumbnailUrl =
    innertubeResult.meta?.thumbnailUrl ||
    oembedResult?.thumbnail_url ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const durationSec = innertubeResult.meta?.durationSec ?? 0;

  return {
    videoId,
    url: canonicalUrl,
    isYoutubeMusic,
    title,
    artist,
    thumbnailUrl,
    durationSec,
    audioAvailable: Boolean(innertubeResult.stream),
    audioHint: innertubeResult.stream
      ? `音声ストリーム準備完了 (${innertubeResult.stream.clientName})`
      : innertubeResult.reason ||
        "サーバー経由の自動音声取得が制限された動画です。ブラウザ音声キャプチャまたは音声ファイルから解析できます。",
  };
}
