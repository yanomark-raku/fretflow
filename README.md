# FretFlow — AI ギターTAB譜 自動生成 & 同期プレイヤー

YouTube / YouTube Music の URL からギター音源だけを抽出し、AI ポリフォニック採譜 + 指板運指最適化によって **音楽に合わせてリアルタイム再生できる 6弦ギター TAB 譜** を自動生成するモダン Web アプリケーションです。

## 主な機能

1. **YouTube / YouTube Music URL 読み込み**
   - `youtube.com` / `music.youtube.com` / `youtu.be` の URL から曲情報・サムネイル・音声ストリームを取得
   - 解析区間の指定（冒頭30秒・60秒・サビ付近・全編）
   - 制限付き動画向けに **ブラウザタブ音声キャプチャ**・**ローカル音声ファイル（MP3/WAV/M4A）**・**1クリックデモ曲** も搭載
2. **ギター音源の抽出分離（ブラウザ完結 AI 推論）**
   - **HTDemucs 6-Stem ONNX (`onnxruntime-web`)**: Meta の 6ステムモデルで `guitar` トラックと伴奏（マイナスワン）を WebGPU / WASM で抽出（モデル初回のみ取得・Cache API 自動キャッシュ）
   - **高速DSP ギター強調分離**: モデル不要・数秒でバンドパス + Mid/Side ギター抽出
3. **AI ポリフォニック採譜 & Viterbi 指板運指最適化**
   - **Spotify Basic Pitch**（TensorFlow.js / 自前ホスト約 920 KB）でギター音域の単音・和音・ピッチベンドを検出
   - **Viterbi 動的計画法**により、フレット移動・ストレッチ・開放弦を考慮した弾きやすい 6 弦運指を生成
   - チューニング切替（Standard / Drop D / Eb / Open G / DADGAD）・カポ対応・コード名・BPM・キー自動推定
4. **音楽と完全同期するインタラクティブ TAB プレイヤー**
   - 5 モード即時切替ミキサー：**原曲 / ギター単体 / 伴奏のみ（マイナスワン） / TABシンセ / 原曲+TAB**
   - リアルタイム点灯 **ライブ 6 弦指板モニター**・デュアル波形スクラバー（原曲 vs 抽出ギター）
   - 音程維持スピード調整（0.5x〜1.25x）・小節 A-B ループ・メトロノーム・インラインフレット編集
   - エクスポート：**ASCII TAB (`.txt`) / alphaTex (`.alphatex`) / MIDI (`.mid`) / 抽出ギター音源 (`.wav`)**
5. **Supabase クラウドライブラリ & 共有リンク**
   - 生成した TAB 譜（JSONB / alphaTex）と分離音源（Storage 署名付きダイレクトアップロード）を Supabase に保存し、`/tabs/[id]` でいつでも再開・共有可能

## 技術スタック

- **Frontend / API**: Next.js 16 (App Router, React 19, TypeScript, Vanilla CSS)
- **In-Browser Audio AI**: `onnxruntime-web` (HTDemucs 6-Stem WebGPU/WASM), `@spotify/basic-pitch` (`@tensorflow/tfjs`), Web Audio API
- **Database & Storage**: Supabase (PostgreSQL + Storage `fretflow-audio`)
- **Hosting & CI**: Vercel + GitHub
