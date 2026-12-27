-- FretFlow Supabase Database Schema
-- Run in Supabase SQL Editor or via Management API

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.tab_songs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  youtube_id TEXT,
  youtube_url TEXT,
  source_type TEXT NOT NULL DEFAULT 'youtube' CHECK (source_type IN ('youtube', 'upload', 'demo', 'capture')),
  title TEXT NOT NULL,
  artist TEXT DEFAULT '',
  thumbnail_url TEXT DEFAULT '',
  duration_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
  clip_start_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
  clip_end_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
  bpm DOUBLE PRECISION NOT NULL DEFAULT 120,
  musical_key TEXT NOT NULL DEFAULT 'C Major',
  time_signature TEXT NOT NULL DEFAULT '4/4',
  tuning TEXT NOT NULL DEFAULT 'standard',
  capo INTEGER NOT NULL DEFAULT 0 CHECK (capo >= 0 AND capo <= 12),
  separation_mode TEXT NOT NULL DEFAULT 'ai_htdemucs_6s',
  audio_path TEXT,
  guitar_stem_path TEXT,
  backing_stem_path TEXT,
  tab_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  alphatex TEXT NOT NULL DEFAULT '',
  notes_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tab_songs_created_at ON public.tab_songs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tab_songs_youtube_id ON public.tab_songs (youtube_id);

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tab_songs_updated_at ON public.tab_songs;
CREATE TRIGGER trg_tab_songs_updated_at
  BEFORE UPDATE ON public.tab_songs
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.tab_songs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read tab_songs" ON public.tab_songs;
CREATE POLICY "Public read tab_songs" ON public.tab_songs FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public insert tab_songs" ON public.tab_songs;
CREATE POLICY "Public insert tab_songs" ON public.tab_songs FOR INSERT WITH CHECK (true);

DROP POLICY IF EXISTS "Public update tab_songs" ON public.tab_songs;
CREATE POLICY "Public update tab_songs" ON public.tab_songs FOR UPDATE USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public delete tab_songs" ON public.tab_songs;
CREATE POLICY "Public delete tab_songs" ON public.tab_songs FOR DELETE USING (true);
