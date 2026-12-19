import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Track } from "@/lib/types";

interface Props {
  tracks: Track[];
  label: string;
  search: string;
  onSearchChange: (v: string) => void;
  accentColor: "amber" | "cyan" | "purple" | "red";
  nowPlaying?: Track | null;
  onPlay: (track: Track) => void;
  onAddToSetlist: (track: Track) => void;
  emptyMessage: string;
  showGenre?: boolean;
  onArtistClick?: (artistName: string) => void;
}

const accentClasses = {
  amber: { bg: "bg-amber-950/30", text: "text-amber-400", hoverText: "hover:text-amber-400", hoverBtn: "hover:text-amber-500" },
  cyan: { bg: "bg-cyan-950/30", text: "text-cyan-400", hoverText: "hover:text-cyan-400", hoverBtn: "hover:text-cyan-500" },
  purple: { bg: "bg-purple-950/30", text: "text-purple-400", hoverText: "hover:text-purple-400", hoverBtn: "hover:text-purple-500" },
  red: { bg: "bg-red-950/30", text: "text-red-400", hoverText: "hover:text-red-400", hoverBtn: "hover:text-red-500" },
};

export function SectionTrackList({ tracks, label, search, onSearchChange, accentColor, nowPlaying, onPlay, onAddToSetlist, emptyMessage, showGenre, onArtistClick }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const accent = accentClasses[accentColor];
  const [largeFont, setLargeFont] = useState(false);
  const [discoverTracks, setDiscoverTracks] = useState<Track[]>([]);

  const shuffleDiscover = useCallback(() => {
    if (tracks.length === 0) return;
    const shuffled = [...tracks].sort(() => Math.random() - 0.5);
    const seen = new Set<string>();
    const picks: Track[] = [];
    for (const t of shuffled) {
      if (picks.length >= 5) break;
      if (!seen.has(t.trackName)) { seen.add(t.trackName); picks.push(t); }
    }
    setDiscoverTracks(picks);
  }, [tracks]);

  useEffect(() => {
    shuffleDiscover();
  }, [shuffleDiscover]);

  // Track offset between scroll container top and our virtualized items
  // container — Discover sits above, so items are below scrollMargin px.
  const innerRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const update = () => {
      const inner = innerRef.current;
      const scroll = scrollRef.current;
      if (!inner || !scroll) return;
      const innerTop = inner.getBoundingClientRect().top;
      const scrollTop = scroll.getBoundingClientRect().top;
      setScrollMargin(innerTop - scrollTop + scroll.scrollTop);
    };
    update();
    const ro = new ResizeObserver(update);
    if (scrollRef.current) ro.observe(scrollRef.current);
    if (innerRef.current) ro.observe(innerRef.current);
    return () => ro.disconnect();
  }, [discoverTracks.length, tracks.length]);

  const virtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => largeFont ? 64 : 48,
    overscan: 15,
    scrollMargin,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [largeFont, virtualizer]);

  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      <div className="px-3 md:px-5 py-2 border-b border-border flex items-center gap-3">
        <span className="text-[10px] text-muted uppercase tracking-wider">{label}</span>
        <span className="text-[10px] text-muted">{tracks.length} tracks</span>
        <input
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="FILTER..."
          className="bg-surface border border-border-strong px-3 py-1.5 text-xs uppercase tracking-wider text-white placeholder-muted focus:outline-none focus:border-red-500 w-40 sm:w-52 transition-colors"
        />
        <button
          onClick={() => setLargeFont((v) => !v)}
          className={`ml-auto text-[10px] uppercase tracking-wider px-2 py-1 border transition-colors ${
            largeFont ? "border-white/30 text-white" : "border-border-strong text-faint hover:text-muted"
          }`}
          title={largeFont ? "Switch to small font" : "Switch to large font"}
        >
          {largeFont ? "Aa" : "Aa"}
        </button>
      </div>
      {/* Discover + virtualized tracks share ONE scroll container so Discover
          scrolls away with the tracks instead of being frozen above them. */}
      {tracks.length === 0 ? (
        <div className="flex-1 flex items-center justify-center py-20">
          <p className="text-muted text-xs uppercase tracking-widest">{emptyMessage}</p>
        </div>
      ) : (
        <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0">
        {/* Discover — 5 random tracks (scrolls with the list) */}
        {discoverTracks.length > 0 && (
          <div className="border-b border-border bg-background">
            <div className="px-3 md:px-5 py-1.5 border-b border-border bg-background flex items-center justify-between">
              <span className="text-[10px] text-muted uppercase tracking-wider">
                Discover
              </span>
              <button
                onClick={shuffleDiscover}
                className="text-[10px] text-muted hover:text-white uppercase tracking-wider transition-colors"
                title="Shuffle"
              >
                &#8635;
              </button>
            </div>
            {discoverTracks.map((track, idx) => {
              const isPlaying = nowPlaying && track.trackName === nowPlaying.trackName && track.artistNames === nowPlaying.artistNames;
              return (
                <div
                  key={`discover-${track.trackName}-${idx}`}
                  className={`px-3 md:px-5 ${largeFont ? "py-3" : "py-2"} border-b border-border-subtle transition-colors group flex items-center gap-2 md:gap-3 ${
                    isPlaying ? "bg-surface-strong" : "hover:bg-surface"
                  }`}
                >
                <button
                  onClick={() => onPlay(track)}
                  className={`text-muted transition-colors ${largeFont ? "text-sm" : "text-[10px]"} min-w-[36px] min-h-[36px] flex items-center justify-center shrink-0 ${accent.hoverText}`}
                  title="Play"
                >
                  &#9654;
                </button>
                <button
                  onClick={() => onPlay(track)}
                  className="flex-1 text-left min-w-0"
                >
                  <div className={`${largeFont ? "text-base" : "text-xs"} truncate transition-colors ${
                    isPlaying ? accent.text : "text-secondary group-hover:text-white"
                  }`}>
                    {track.trackName}
                  </div>
                  <div className={`${largeFont ? "text-sm" : "text-[10px]"} text-muted truncate`}>
                    {track.albumName}
                  </div>
                </button>
                <button
                  onClick={() => onAddToSetlist(track)}
                  className={`text-muted transition-colors ${largeFont ? "text-base" : "text-sm"} font-bold min-w-[36px] min-h-[36px] flex items-center justify-center shrink-0 ${accent.hoverBtn}`}
                  title="Add to setlist"
                >
                  +
                </button>
              </div>
            );
          })}
        </div>
      )}

          <div ref={innerRef} style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((vRow) => {
              const track = tracks[vRow.index];
              const isPlaying = nowPlaying && track.trackName === nowPlaying.trackName && track.artistNames === nowPlaying.artistNames;
              return (
                <div
                  key={vRow.index}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start - scrollMargin}px)` }}
                  className={`px-3 md:px-5 ${largeFont ? "py-3" : "py-2"} border-b border-border-subtle hover:bg-background flex items-center gap-2 md:gap-3 group cursor-pointer transition-colors ${
                    isPlaying ? "bg-surface-strong" : ""
                  }`}
                  onDoubleClick={() => onAddToSetlist(track)}
                >
                  <button
                    onClick={() => onPlay(track)}
                    className={`text-muted transition-colors ${largeFont ? "text-sm" : "text-[10px]"} min-w-[36px] min-h-[36px] flex items-center justify-center shrink-0 ${accent.hoverText}`}
                    title="Play"
                  >
                    &#9654;
                  </button>
                  <div className="flex-1 min-w-0">
                    <div className={`${largeFont ? "text-base" : "text-xs"} truncate transition-colors ${
                      isPlaying ? accent.text : "text-secondary group-hover:text-white"
                    }`}>
                      {track.trackName}
                    </div>
                    <div className={`${largeFont ? "text-sm" : "text-[10px]"} text-muted truncate`}>
                      {onArtistClick ? (
                        <button
                          onClick={(e) => { e.stopPropagation(); onArtistClick(track.artistNames.split(";")[0].trim()); }}
                          className="hover:text-white transition-colors"
                        >
                          {track.artistNames.split(";")[0]}
                        </button>
                      ) : (
                        track.artistNames.split(";")[0]
                      )}
                      {track.albumName ? ` · ${track.albumName}` : ""}
                    </div>
                  </div>
                  {showGenre && track.genres && track.genres.length > 0 && (
                    <span className={`${largeFont ? "text-xs" : "text-[10px]"} text-muted hidden sm:inline truncate max-w-24`}>
                      {track.genres[0]}
                    </span>
                  )}
                  <span className={`${largeFont ? "text-xs" : "text-[10px]"} text-muted tabular-nums font-mono`}>
                    {track.tempo > 0 ? Math.round(track.tempo) : "—"}
                  </span>
                  <button
                    onClick={() => onAddToSetlist(track)}
                    className={`text-muted transition-colors ${largeFont ? "text-base" : "text-sm"} font-bold ${accent.hoverBtn}`}
                    title="Add to setlist"
                  >
                    +
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
