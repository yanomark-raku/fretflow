import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FretFlow — AI ギターTAB譜 自動生成 & 同期プレイヤー",
  description:
    "YouTube・YouTube MusicのURLからギター音源だけをAI分離（HTDemucs 6-Stem）し、Spotify Basic Pitchと指板最適化で正確なギターTAB譜を自動作成。音楽に合わせてリアルタイム同期再生できるモダンなギタリスト向けスタジオ。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500;600;700&family=Noto+Sans+JP:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
