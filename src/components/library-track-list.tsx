import { useRef, useCallback, useState, useMemo } from "react";
import type { Track } from "@/lib/types";
import { pitchToCamelot } from "@/lib/camelot";
import { useVirtualizer } from "@tanstack/react-virtual";

type SortCol = "recency" | "spotifyDate" | "number" | "track" | "artist" | "album" | "bpm" | "dur" | "energy" | "danceability" | "valence";
type SortDir = "asc" | "desc";

const SORT_LABELS: Record<SortCol, string> = {
  number: "Album order",
  recency: "Recently Liked",
  spotifyDate: "Recently Liked (Spotify)",
  track: "A-Z Track",
  artist: "A-Z Artist",
  album: "A-Z Album",
  bpm: "BPM",
  dur: "Duration",
  energy: "Energy",
  danceability: "Danceability",
  valence: "Valence (Mood)",
};

interface Props {
  title: string;
  subtitle?: string;
  tracks: Track[];
  onAddToSetlist: (track: Track) => void;
  /** Gets the song and the list as shown (searched + sorted), so "next" follows what is on screen */
  onPlay?: (track: Track, shown: Track[]) => void;
  onArtistClick?: (artistName: string) => void;
  /** Album name clicked: (album, the row's artists) */
  onAlbumClick?: (albumName: string, artistNames: string) => void;
  nowPlaying?: Track | null;
  /** Sort options to expose in the dropdown. Order shown matches array order. */
  sortOptions?: SortCol[];
  defaultSort?: SortCol;
  emptyMessage?: string;
}

export function LibraryTrackList({
  title,
  subtitle,
  tracks,
  onAddToSetlist,
  onPlay,
  onArtistClick,
  onAlbumClick,
  nowPlaying,
  sortOptions = ["recency", "track", "artist", "album"],
  defaultSort = "recency",
  emptyMessage = "No tracks",
}: Props) {
  const [search, setSearch] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>(defaultSort);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const scrollRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter((t) =>
      t.trackName.toLowerCase().includes(q) ||
      t.artistNames.toLowerCase().includes(q) ||
      (t.albumName || "").toLowerCase().includes(q)
    );
  }, [tracks, search]);

  // Detect where YT Music's API ordering transitions from chronological to
  // alphabetical-Z-A bulk. Find first position where 20+ consecutive tracks
  // are in Z-A descending order by track name. That's the cutoff.
  // Tracks before cutoff = trustworthy YT chronological; tracks after = Z-A bulk
  // we want to skip in favor of Spotify dates.
  const ytCutoff = useMemo(() => {
    // Sort tracks by likedPosition asc, walk to find Z-A run start.
    const byPos = [...filtered]
      .filter((t) => t.likedPosition != null)
      .sort((a, b) => (a.likedPosition ?? 0) - (b.likedPosition ?? 0));
    if (byPos.length < 20) return byPos.length;
    for (let i = 0; i < byPos.length - 20; i++) {
      let isZA = true;
      for (let j = 0; j < 20; j++) {
        const a = (byPos[i + j].trackName || "").toLowerCase();
        const b = (byPos[i + j + 1].trackName || "").toLowerCase();
        if (a < b) { isZA = false; break; }
      }
      if (isZA) return byPos[i].likedPosition ?? i;
    }
    return Number.MAX_SAFE_INTEGER;
  }, [filtered]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    arr.sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case "recency": {
          // 3-tier: YT chronological (before Z-A cutoff) → Spotify chronological
          // → Z-A bulk leftovers. The cutoff is auto-detected from the data so
          // it adjusts as the user re-likes tracks.
          const tier = (t: Track): number => {
            const pos = t.likedPosition;
            if (pos != null && pos < ytCutoff) return 1; // YT chronological
            if (t.firstLikedAt) return 2;                // Spotify-era chronological
            return 3;                                     // leftover (Z-A bulk without Spotify date)
          };
          const ta = tier(a);
          const tb = tier(b);
          if (ta !== tb) {
            cmp = ta - tb;
            return sortDir === "desc" ? -cmp : cmp;
          }
          if (ta === 1) {
            cmp = (a.likedPosition ?? 0) - (b.likedPosition ?? 0);
          } else if (ta === 2) {
            cmp = (b.firstLikedAt || "").localeCompare(a.firstLikedAt || "");
            return sortDir === "desc" ? -cmp : cmp;
          } else {
            cmp = (a.likedPosition ?? Number.MAX_SAFE_INTEGER) - (b.likedPosition ?? Number.MAX_SAFE_INTEGER);
          }
          break;
        }
        case "spotifyDate": {
          // Optional sort by Spotify's date-liked (when available). Reflects when
          // the track was liked on Spotify, NOT YT Music — useful for tracks the
          // user added to both platforms around the same time.
          const aHas = !!a.firstLikedAt;
          const bHas = !!b.firstLikedAt;
          if (aHas && bHas) {
            cmp = (b.firstLikedAt || "").localeCompare(a.firstLikedAt || "");
            return sortDir === "desc" ? -cmp : cmp;
          }
          if (aHas !== bHas) return aHas ? -1 : 1;
          cmp = 0;
          break;
        }
        case "track": cmp = a.trackName.localeCompare(b.trackName); break;
        case "artist": cmp = a.artistNames.localeCompare(b.artistNames); break;
        // songs without a number (not on a saved album) go last
        case "number": cmp = (a.trackNo ?? 9999) - (b.trackNo ?? 9999) || a.trackName.localeCompare(b.trackName); break;
        case "album": cmp = (a.albumName || "").localeCompare(b.albumName || "") || (a.trackNo ?? 9999) - (b.trackNo ?? 9999); break;
        case "bpm": cmp = (a.tempo || 0) - (b.tempo || 0); break;
        case "dur": {
          const parse = (d: string) => {
            const p = (d || "").split(":");
            return p.length === 2 ? +p[0] * 60 + +p[1] : 0;
          };
          cmp = parse(a.duration) - parse(b.duration);
          break;
        }
        case "energy": cmp = (a.energy ?? -1) - (b.energy ?? -1); break;
        case "danceability": cmp = (a.danceability ?? -1) - (b.danceability ?? -1); break;
        case "valence": cmp = (a.valence ?? -1) - (b.valence ?? -1); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
    return arr;
  }, [filtered, sortCol, sortDir]);

  // A column of dashes says nothing: show BPM / Key only when some song on the list has one
  const hasBpm = useMemo(() => sorted.some((t) => t.tempo > 0), [sorted]);
  const hasKey = useMemo(() => sorted.some((t) => t.key > 0), [sorted]);

  const rowVirtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 48,
    overscan: 12,
  });

  const handleSortChange = useCallback((col: SortCol) => {
    if (col === sortCol) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      // Default direction per sort type: numeric audio features default to "high
      // first" (more useful for DJ workflow); A-Z and recency default to "asc".
      // Recency asc happens to put newest-first because First Liked At desc is
      // baked into the comparator.
      setSortDir(col === "energy" || col === "danceability" || col === "valence" || col === "bpm" ? "desc" : "asc");
    }
  }, [sortCol]);

  return (
    <div className="flex-1 overflow-hidden flex flex-col min-h-0">
      {/* Toolbar: title + count + search + sort */}
      <div className="px-5 py-2 border-b border-border bg-background flex items-center gap-3 flex-wrap">
        <div className="flex items-baseline gap-2 shrink-0">
          <span className="text-sm font-medium text-white">{title}</span>
          <span className="text-[10px] text-muted uppercase tracking-wider">
            {search ? `${filtered.length}/` : ""}{tracks.length.toLocaleString()}
          </span>
        </div>
        {subtitle && <span className="text-[10px] text-muted truncate">{subtitle}</span>}
        <input
          type="text"
          placeholder="SEARCH TRACK / ARTIST / ALBUM..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 min-w-[12rem] bg-surface border border-border-strong px-3 py-1.5 text-xs uppercase tracking-wider text-white placeholder-faint focus:outline-none focus:border-red-500 transition-colors"
        />
        <div className="flex items-center gap-1 ml-auto">
          <span className="text-[10px] text-muted uppercase tracking-wider mr-1">Sort</span>
          <select
            value={sortCol}
            onChange={(e) => handleSortChange(e.target.value as SortCol)}
            className="bg-surface border border-border-strong text-xs text-white px-2 py-1 focus:outline-none focus:border-red-500"
          >
            {sortOptions.map((opt) => (
              <option key={opt} value={opt}>{SORT_LABELS[opt]}</option>
            ))}
          </select>
          <button
            onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
            className="text-[10px] text-muted hover:text-white transition-colors w-6 text-center"
            title={sortDir === "asc" ? "Ascending" : "Descending"}
          >
            {sortDir === "asc" ? "↑" : "↓"}
          </button>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <p className="text-faint text-xs uppercase tracking-widest">{emptyMessage}</p>
        </div>
      ) : (
        <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0">
          <table className="w-full text-sm">
            <thead className="text-[10px] text-muted uppercase tracking-wider border-b border-border sticky top-0 bg-background z-10">
              <tr>
                <th className="px-2 py-2 w-6"></th>
                <th className="text-left px-2 py-2 font-normal">Track</th>
                <th className="text-left px-2 py-2 font-normal hidden md:table-cell">Artist</th>
                <th className="text-left px-2 py-2 font-normal hidden lg:table-cell">Album</th>
                {hasBpm && <th className="text-right px-3 py-2 font-normal w-14">BPM</th>}
                {hasKey && <th className="text-right px-3 py-2 font-normal w-12 hidden sm:table-cell">Key</th>}
                <th className="text-right px-3 py-2 font-normal w-14 hidden sm:table-cell">Dur</th>
                <th className="px-3 py-2 w-8"></th>
              </tr>
            </thead>
            <tbody>
              {rowVirtualizer.getVirtualItems().length > 0 && (
                <tr style={{ height: rowVirtualizer.getVirtualItems()[0]?.start ?? 0 }}>
                  <td colSpan={8} />
                </tr>
              )}
              {rowVirtualizer.getVirtualItems().map((vr) => {
                const track = sorted[vr.index];
                if (!track) return null;
                const isPlaying = nowPlaying && track.videoId === nowPlaying.videoId;
                return (
                  <tr
                    key={`${track.videoId}-${vr.index}`}
                    data-index={vr.index}
                    ref={rowVirtualizer.measureElement}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-track", JSON.stringify(track));
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    className={`border-b border-border-subtle group transition-colors ${
                      isPlaying ? "bg-surface-strong" : "hover:bg-surface"
                    }`}
                  >
                    <td className="px-0 py-0">
                      {onPlay && (
                        <button
                          onClick={() => onPlay(track, sorted)}
                          className="text-muted hover:text-white transition-colors text-[10px] min-w-[36px] min-h-[36px] flex items-center justify-center"
                          title="Play"
                        >
                          ▶
                        </button>
                      )}
                    </td>
                    <td
                      className="px-2 py-1.5 cursor-pointer"
                      onClick={() => onPlay?.(track, sorted)}
                    >
                      <div className="flex items-center gap-2.5">
                        {/* cover: YouTube's small thumbnail (audio-only uploads use the album art) */}
                        <span className="w-7 h-7 shrink-0 overflow-hidden bg-surface">
                          {track.videoId && (
                            <img src={`https://i.ytimg.com/vi/${track.videoId}/default.jpg`} alt="" loading="lazy" width={28} height={28}
                              className="w-full h-full object-cover"
                              onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
                          )}
                        </span>
                        <div className={`truncate max-w-[36vw] md:max-w-[18rem] transition-colors ${
                          isPlaying ? "text-white font-semibold" : "text-secondary group-hover:text-white"
                        }`}>
                          {track.trackName}
                        </div>
                      </div>
                      {/* Mobile: artist + album under track name (table cells hidden < md) */}
                      <div className="md:hidden text-[10px] text-muted truncate max-w-[40vw]">
                        {track.artistNames.replace(/;/g, ", ")}
                        {track.albumName ? ` · ${track.albumName}` : ""}
                      </div>
                    </td>
                    <td className="px-2 py-1.5 text-xs text-secondary hidden md:table-cell max-w-[14rem]">
                      <span className="truncate inline-block max-w-full">
                        {track.artistNames.split(";").map((name, i, all) => (
                          <span key={i}>
                            {onArtistClick ? (
                              <button
                                onClick={(e) => { e.stopPropagation(); onArtistClick(name.trim()); }}
                                className="hover:text-white transition-colors"
                              >
                                {name.trim()}
                              </button>
                            ) : name.trim()}
                            {i < all.length - 1 && <span className="text-faint">, </span>}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-xs text-muted hidden lg:table-cell max-w-[14rem]">
                      <span className="truncate inline-block max-w-full">
                        {track.albumName && onAlbumClick ? (
                          <button
                            onClick={(e) => { e.stopPropagation(); onAlbumClick(track.albumName, track.artistNames); }}
                            className="hover:text-white transition-colors"
                            title="Open this album"
                          >
                            {track.albumName}
                          </button>
                        ) : track.albumName || "—"}
                      </span>
                    </td>
                    {hasBpm && (
                      <td className="text-right px-3 py-1.5 text-secondary tabular-nums text-xs">
                        {track.tempo > 0 ? Math.round(track.tempo) : "—"}
                      </td>
                    )}
                    {hasKey && (
                      <td className="text-right px-3 py-1.5 text-muted tabular-nums text-xs hidden sm:table-cell">
                        {track.key > 0 ? pitchToCamelot(track.key) : "—"}
                      </td>
                    )}
                    <td className="text-right px-3 py-1.5 text-muted text-xs hidden sm:table-cell">
                      {track.duration || "—"}
                    </td>
                    <td className="px-0 py-0">
                      <button
                        onClick={() => onAddToSetlist(track)}
                        className="text-muted hover:text-red-500 transition-colors text-sm font-bold min-w-[36px] min-h-[36px] flex items-center justify-center"
                        title="Add to setlist"
                      >
                        +
                      </button>
                    </td>
                  </tr>
                );
              })}
              {rowVirtualizer.getVirtualItems().length > 0 && (
                <tr style={{ height: rowVirtualizer.getTotalSize() - (rowVirtualizer.getVirtualItems().at(-1)?.end ?? 0) }}>
                  <td colSpan={8} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
