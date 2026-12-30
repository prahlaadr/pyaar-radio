"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChannelsPanel } from "@/components/channels-panel";
import { YouTubePlayer, type YouTubePlayerHandle } from "@/components/youtube-player";
import type { Track } from "@/lib/types";
import { useMediaSession } from "@/lib/use-media-session";
import { useTheme } from "@/lib/use-theme";

const PLAY_COUNTS_KEY = "pyaar-play-counts";   // same record the full app keeps; feeds the "Unheard" filter
const shuffled = <T,>(list: T[]) => [...list].sort(() => Math.random() - 0.5);
const headerButton = "px-3 py-1 text-[10px] uppercase tracking-wider transition-colors bg-surface text-muted hover:text-white";

// What a visitor who isn't logged in gets: the channels and a player. The full app is HomeApp
// in src/app/page.tsx.
export function PublicHome() {
  const { theme, toggleTheme } = useTheme();
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  // The song clicked, then the rest of the channel shuffled; reshuffled at the end
  const [queue, setQueue] = useState<{ tracks: Track[]; index: number; name: string } | null>(null);
  const nowPlaying = queue?.tracks[queue.index] ?? null;

  const playChannel = useCallback((list: Track[], startIndex: number, name = "") => {
    const start = list[startIndex] ?? list[0];
    if (start) setQueue({ tracks: [start, ...shuffled(list.filter((t) => t !== start))], index: 0, name });
  }, []);
  const next = useCallback(() => setQueue((q) => q && (q.index + 1 < q.tracks.length
    ? { ...q, index: q.index + 1 }
    : { ...q, tracks: shuffled(q.tracks), index: 0 })), []);
  const prev = useCallback(() => setQueue((q) => (q && q.index > 0 ? { ...q, index: q.index - 1 } : q)), []);

  useMediaSession(nowPlaying, next, prev);

  // A second into a song, let the player buffer the one after it
  const [upNext, setUpNext] = useState<Track | null>(null);
  useEffect(() => {
    if (!queue) return;
    const timer = setTimeout(() => setUpNext(queue.tracks[queue.index + 1] ?? null), 1000);
    return () => { clearTimeout(timer); setUpNext(null); };
  }, [queue]);

  useEffect(() => {
    if (!nowPlaying) return;
    try {
      const counts = JSON.parse(localStorage.getItem(PLAY_COUNTS_KEY) || "null") || { tracks: {}, artists: {} };
      const key = `${nowPlaying.trackName}:::${nowPlaying.artistNames}`;
      counts.tracks[key] = (counts.tracks[key] || 0) + 1;
      localStorage.setItem(PLAY_COUNTS_KEY, JSON.stringify(counts));
    } catch {}
  }, [nowPlaying]);

  // Space = pause or play, N = next, as in the full app
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, button, a, [role=button]")) return;
      if (e.key === " ") { e.preventDefault(); playerRef.current?.toggle(); }
      else if (e.key === "n") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next]);

  const themeLabel = theme === "dark" ? "Switch to the cream theme" : "Switch to the dark theme";
  return (
    <div className={`flex flex-col h-screen overflow-hidden bg-background pt-[env(safe-area-inset-top)] ${nowPlaying ? "pb-56 md:pb-16" : ""}`}>
      <header className="px-3 md:px-5 py-3 border-b border-border flex items-center justify-between gap-2">
        <h1 className="font-display text-sm font-bold uppercase tracking-[0.2em]">Pyaar Radio</h1>
        <nav className="flex gap-1">
          <button onClick={toggleTheme} title={themeLabel} aria-label={themeLabel} className={headerButton}>
            <span aria-hidden="true" className="text-sm leading-none">{theme === "dark" ? "☀️" : "🌙"}</span>
          </button>
          <Link href="/sets" className={`${headerButton} flex items-center`} title="Recorded mixes">Sets</Link>
          <a href="/login" className={`${headerButton} flex items-center`}>Log in</a>
        </nav>
      </header>
      <ChannelsPanel owner={false} onPlayChannel={playChannel} nowPlaying={nowPlaying} />
      <YouTubePlayer
        ref={playerRef}
        track={nowPlaying}
        nextTrack={upNext}
        playingFrom={queue?.name}
        onClose={() => setQueue(null)}
        onEnded={next}
        onShuffle={next}
        onPrev={queue && queue.index > 0 ? prev : undefined}
      />
    </div>
  );
}
