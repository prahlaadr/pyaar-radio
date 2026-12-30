"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react";
import type { ReactNode, RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Track } from "@/lib/types";
import { fetchPlaylist, fetchPlaylistIndex, parseArchiveDate } from "@/lib/playlists";

interface Channel {
  id: string; name: string;
  playlistId?: string;        // a playlist channel (browse its songs)
  parts?: string[];           // extra playlists of a crate past YT Music's 5,000 cap (Part 2, 3, ...)
  dataFile?: string;          // a generated channel served as one JSON file (e.g. /data/throughlines.json)
  route?: string;             // a view channel (link to an existing page, e.g. /ambient)
  parent?: string;            // nest under another channel (e.g. ilaiyaraaja under tamil)
  blurb?: string; kind?: string; synced?: boolean; source?: string;
  curation?: string;   // how the songs were chosen (scripts/channel_curation.py)
  recipe?: "collect" | "research" | "library" | "manual" | "view";   // who refreshes it (see docs/discovery.md)
  cadence?: string;                                      // monthly | agent | none | live
  last_refreshed?: string;                               // ISO date
}

// "auto · monthly · Dec 2" for code-collected channels; research crates show their
// last agent refresh and flag "due" after 30 days; manual/view channels need none.
function freshness(ch: Channel): { text: string; when: string | null; due: boolean } {
  if (ch.kind === "monthly") return { text: "monthly playlist", when: null, due: false };
  const d = ch.last_refreshed ? new Date(ch.last_refreshed + "T00:00:00Z") : null;
  const when = d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
  if (ch.recipe === "collect") return { text: `auto · ${ch.cadence ?? "monthly"}`, when, due: false };
  if (ch.recipe === "research") {
    const due = !d || Date.now() - d.getTime() > 30 * 86400000;
    return { text: `agent refresh${due ? " · due" : ""}`, when: when ?? "date unknown", due };
  }
  if (ch.recipe === "view") return { text: "live view", when: null, due: false };
  if (ch.recipe === "library") return { text: "my library", when, due: false };
  return { text: ch.synced ? "● synced" : "manual", when, due: false };
}
interface PlTrack { title: string; artist: string; album: string; videoId: string; duration: string; soundcloudId?: string; channels?: string[] }
// A crate song that isn't on YouTube Music but is on SoundCloud
// (/data/channel-soundcloud/<id>.json, from crates/audit/soundcloud_fallback.py).
interface ChannelBio { name: string; bio: string; source?: string }
interface ScItem { title: string; artist: string; soundcloudId: string; duration: string }

// A channel track -> a player Track. YouTube songs play via videoId; SoundCloud-only
// songs via soundcloudId (the player switches widgets per song, so channel radio
// moves between YouTube and SoundCloud on its own).
function plToTrack(t: PlTrack, genres: string[] = []): Track {
  return {
    trackName: t.title, artistNames: t.artist, albumName: t.album, genres,
    tempo: 0, duration: t.duration || "", key: 0, popularity: 0,
    videoId: t.videoId, soundcloudId: t.soundcloudId || "", bandcampId: "",
  };
}
const trackId = (t: PlTrack) => t.videoId || `sc:${t.soundcloudId}`;

// Only the rows on screen are in the DOM (a crate can hold 5,000+ songs). Rows are
// measured, so two-line rows and wrapped text keep their real height.
function VirtualRows<T>({ items, scrollRef, row, layoutKey }: {
  items: T[]; layoutKey?: unknown; scrollRef: RefObject<HTMLDivElement | null>; row: (item: T, index: number) => ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  // rows start below the sticky header and the genre chips; re-measure when those change
  useLayoutEffect(() => { setMargin(listRef.current?.offsetTop ?? 0); }, [items.length, layoutKey]);
  const v = useVirtualizer({
    count: items.length, getScrollElement: () => scrollRef.current,
    estimateSize: () => 45, overscan: 15, scrollMargin: margin,
  });
  return (
    <div ref={listRef} style={{ height: v.getTotalSize(), position: "relative" }}>
      {v.getVirtualItems().map((vi) => (
        <div key={vi.key} data-index={vi.index} ref={v.measureElement}
          style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${vi.start - margin}px)` }}>
          {row(items[vi.index], vi.index)}
        </div>
      ))}
    </div>
  );
}

// ---- library + history, read once in the browser ----
const LIKED_HERE_KEY = "pyaar-channel-liked";      // songs liked from this tab (survive a reload)
const PLAY_COUNTS_KEY = "pyaar-play-counts";       // written by the player in page.tsx
const playKey = (t: PlTrack) => `${t.title}:::${t.artist}`;

// One CSV column by header name (handles quoted fields with commas).
function csvColumn(text: string, header: string): string[] {
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const i = rows[0]?.indexOf(header) ?? -1;
  return i < 0 ? [] : rows.slice(1).map((r) => r[i] || "").filter(Boolean);
}

// SoundCloud-only songs join the list where they belong: by title when the list is
// alphabetical (crates are), otherwise spread evenly, so they aren't one block at the end.
function mixIn(yt: PlTrack[], sc: PlTrack[]): PlTrack[] {
  if (!sc.length || !yt.length) return [...yt, ...sc];
  const key = (t: PlTrack) => t.title.toLowerCase();
  let ordered = 0;
  for (let i = 1; i < yt.length; i++) if (key(yt[i - 1]).localeCompare(key(yt[i])) <= 0) ordered++;
  if (ordered >= (yt.length - 1) * 0.9) return [...yt, ...sc].sort((a, b) => key(a).localeCompare(key(b)));
  const out: PlTrack[] = []; const step = yt.length / sc.length; let next = step / 2, j = 0;
  yt.forEach((t, i) => { while (j < sc.length && i >= next) { out.push(sc[j++]); next += step; } out.push(t); });
  return [...out, ...sc.slice(j)];
}

// Throughlines: a generated channel (scripts/build_throughlines.py), shown first under "Mine".
const THROUGHLINES = "/data/throughlines.json";

// Tamil has a page (/tamil) and no playlist, so its channel is made from the same songs at build
// time (scripts/build-public-data.ts).
const TAMIL: Channel = {
  id: "tamil", name: "Tamil", kind: "mine", dataFile: "/data/tamil-channel.json", recipe: "library",
  blurb: "Tamil film and independent music",
};

// Channel grid sections, in order. A channel's `kind` picks its section; anything
// unlisted falls into "More".
// `group` is the filter chip a section belongs to (Artists / Labels / NTS shows / Other)
const CHANNEL_SECTIONS: { title: string; kinds: string[]; group: string }[] = [
  { title: "Mine", kinds: ["mine"], group: "other" },
  { title: "Monthlys", kinds: ["monthly"], group: "monthly" },
  { title: "Artist crates", kinds: ["artist"], group: "artist" },
  { title: "Labels", kinds: ["label"], group: "label" },
  { title: "NTS shows", kinds: ["show"], group: "show" },
  { title: "Feeds & more", kinds: ["feed", "manual", ""], group: "other" },
];
const CHANNEL_GROUPS: [string, string][] = [["all", "All"], ["monthly", "Monthlys"], ["artist", "Artists"], ["label", "Labels"], ["show", "NTS shows"], ["other", "Other"]];
const CHANNEL_SORTS: [string, string][] = [["default", "Default order"], ["name", "A to Z"], ["recent", "Recently updated"], ["songs", "Most songs"]];
const CH_VIEW_KEY = "pyaar-channels-view";   // remembered filter + sort

const MONTHLYS_SHOWN = 6;   // under "All"; the Monthlys chip or a search shows every one

// Channels: browse the synced-source (and your own) playlists to explore songs and
// add them to Liked. Distinct from Setlists (which arranges a set). Channel list
// comes from /data/channels.json; a channel's tracks from the already-synced
// /playlists/<id>.json. ♥ likes the song on YT Music via /api/channels/like
// (localhost: direct; deployed curate is a follow-up).
// Channel radio: ▶ Radio shuffles the shown tracks; ▶ on a row plays that track and
// keeps going through the rest of the channel. Genre chips come from an optional
// /data/channel-genres/<id>.json ({videoId: [genres]}, e.g. NTS episode genres).
// Visitors (owner = false) get the channels only: no ♥, no library pages, nothing that reads
// the library files, which the middleware would refuse them anyway.
export function ChannelsPanel({ onPlayChannel, nowPlaying, owner = true }: {
  owner?: boolean;
  onPlayChannel: (tracks: Track[], startIndex: number, name?: string) => void;
  nowPlaying?: Track | null;   // the song in the player, so its row here can be marked
}) {
  const [registered, setChannels] = useState<Channel[] | null>(null);   // channels.json, Tamil, Throughlines
  const [monthlys, setMonthlys] = useState<Channel[]>([]);              // the monthly playlists, newest first
  const channels = useMemo(() => registered && [...registered, ...monthlys], [registered, monthlys]);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<Channel | null>(null);
  const [tracks, setTracks] = useState<PlTrack[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [liked, setLiked] = useState<Record<string, "pending" | "done" | "error">>({});
  const [genreMap, setGenreMap] = useState<Record<string, string[]> | null>(null);
  const [genre, setGenre] = useState<string | null>(null);
  // Short bios (who the label / show is, roster, origin, sound) from /data/channel-bios.json.
  const [bios, setBios] = useState<Record<string, ChannelBio>>({});
  const [bioOf, setBioOf] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});   // playlist id -> songs
  const [inLibrary, setInLibrary] = useState<Set<string>>(new Set()); // liked video ids (liked.csv + liked here)
  const [played, setPlayed] = useState<Set<string>>(new Set());       // "title:::artist" keys with a play count
  const [unheard, setUnheard] = useState(false);                      // hide liked + already played songs
  const [group, setGroup] = useState("all");                          // channel grid: which kind to show
  const [chSort, setChSort] = useState("default");                    // channel grid: order inside each section
  // Pyaar Records (Cumulative): order by the monthly playlist each song came from, newest month
  // first and the latest additions of each month on top. monthOf: Video ID -> its month.
  const [byMonth, setByMonth] = useState(false);
  const [monthOf, setMonthOf] = useState<Record<string, { k: number; label: string; pos: number }> | null>(null);
  useEffect(() => {
    if (!byMonth || monthOf) return;
    let cancelled = false;
    (async () => {
      const idx = await fetchPlaylistIndex();
      const months = idx.map((p) => ({ p, d: parseArchiveDate(p.title) })).filter((x) => x.d)
        .sort((a, b) => (a.d!.year * 100 + a.d!.month) - (b.d!.year * 100 + b.d!.month));   // oldest first: a later month overwrites
      const out: Record<string, { k: number; label: string; pos: number }> = {};
      for (let i = 0; i < months.length; i += 8) {            // 8 small files at a time
        const batch = await Promise.all(months.slice(i, i + 8).map((x) => fetchPlaylist(x.p.playlistId).catch(() => null)));
        batch.forEach((pl, j) => {
          const { p, d } = months[i + j];
          (pl?.tracks || []).forEach((t, pos) => { if (t.videoId) out[t.videoId] = { k: d!.year * 100 + d!.month, label: p.title.trim(), pos }; });
        });
      }
      if (!cancelled) setMonthOf(out);
    })().catch(() => { if (!cancelled) setMonthOf({}); });
    return () => { cancelled = true; };
  }, [byMonth, monthOf]);
  const [layout, setLayout] = useState<"cards" | "list">("cards");     // channel grid: cards, or one compact row each
  const [chQ, setChQ] = useState("");                                 // channel grid: search (name, blurb, how it was curated)
  const [recentOnly, setRecentOnly] = useState(false);                // channel grid: only channels updated in the last 30 days
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(CH_VIEW_KEY) || "{}");
      if (CHANNEL_GROUPS.some(([k]) => k === v.group)) setGroup(v.group);
      if (CHANNEL_SORTS.some(([k]) => k === v.sort)) setChSort(v.sort);
      if (v.layout === "list") setLayout("list");
    } catch {}
  }, []);
  const setView = (g: string, so: string, lay: "cards" | "list" = layout) => {
    setGroup(g); setChSort(so); setLayout(lay);
    try { localStorage.setItem(CH_VIEW_KEY, JSON.stringify({ group: g, sort: so, layout: lay })); } catch {}
  };
  useEffect(() => {
    if (!owner) return;
    let here: string[] = [];
    try { here = JSON.parse(localStorage.getItem(LIKED_HERE_KEY) || "[]"); } catch {}
    // liked-ids.json is written at build time from liked.csv, which is the fallback (4x the size)
    fetch("/data/liked-ids.json")
      .then((r): Promise<string[]> => { if (!r.ok) throw new Error("no liked-ids.json"); return r.json(); })
      .catch(() => fetch("/data/liked.csv").then((r) => (r.ok ? r.text() : "")).then((txt) => csvColumn(txt, "Video ID")).catch(() => []))
      .then((likedIds) => {
      const ids = [...here, ...likedIds];
      if (ids.length) setInLibrary((s) => new Set([...s, ...ids]));
    });
  }, [owner]);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fetchPlaylistIndex().then((idx) => {
      setCounts((c) => ({ ...c, ...Object.fromEntries(idx.map((p) => [p.playlistId, p.trackCount])) }));
      setMonthlys(idx.map((p) => ({ p, d: parseArchiveDate(p.title) })).filter((x) => x.d)
        .sort((a, b) => (b.d!.year * 100 + b.d!.month) - (a.d!.year * 100 + a.d!.month))
        .map(({ p }) => ({ id: `month-${p.playlistId}`, name: p.title.trim(), kind: "monthly", playlistId: p.playlistId })));
    }).catch(() => {});
  }, []);
  useEffect(() => {
    fetch("/data/channel-bios.json").then((r) => (r.ok ? r.json() : {})).then(setBios).catch(() => {});
  }, []);
  useEffect(() => {
    if (!bioOf) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setBioOf(null); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [bioOf]);
  // Info card: who the label / show is (bio), and how the channel's songs were chosen (curation)
  const infoCh = bioOf ? channels?.find((c) => c.id === bioOf) : undefined;
  const bioModal = bioOf && (bios[bioOf] || infoCh?.curation) ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-5" onClick={() => setBioOf(null)}>
      <div className="max-w-lg w-full max-h-[80vh] overflow-y-auto bg-surface border border-border-strong p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="text-sm text-white">{bios[bioOf]?.name || infoCh?.name}</div>
          <button onClick={() => setBioOf(null)} className="text-muted hover:text-white text-sm" title="Dismiss (Esc)">✕</button>
        </div>
        {bios[bioOf] && <p className="text-xs text-secondary leading-relaxed mt-3">{bios[bioOf].bio}</p>}
        {bios[bioOf]?.source?.startsWith("http") && (
          <a href={bios[bioOf].source} target="_blank" rel="noreferrer"
            className="inline-block mt-3 text-[10px] uppercase tracking-wider text-muted hover:text-white">Source ↗</a>
        )}
        {infoCh?.curation && (
          <>
            <div className="text-[10px] uppercase tracking-wider text-muted mt-5 mb-1.5">How this was curated</div>
            <p className="text-xs text-secondary leading-relaxed">{infoCh.curation}</p>
          </>
        )}
      </div>
    </div>
  ) : null;
  const infoBtn = (id: string) => bios[id] || channels?.find((c) => c.id === id)?.curation ? (
    <span role="button" tabIndex={0} title="About this channel: who it is and how its songs were chosen"
      onClick={(e) => { e.stopPropagation(); setBioOf(id); }}
      onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setBioOf(id); } }}
      className="ml-1.5 text-xs text-faint hover:text-white cursor-pointer align-middle">ⓘ</span>
  ) : null;

  useEffect(() => {
    fetch("/data/channels.json")
      .then((r) => { if (!r.ok) throw new Error("channels.json not found"); return r.json(); })
      .then((d) => {
        const all: Channel[] = [...(d.channels || []), TAMIL];
        // the view channels are library pages; what sits under one moves up to the grid
        setChannels(owner ? all : all.filter((c) => !c.route).map((c) => ({ ...c, parent: undefined })));
      })
      .catch((e) => setError(e.message));
    if (!owner) return;   // Throughlines is worked out from what is missing in the library
    fetch(THROUGHLINES).then((r) => (r.ok ? r.json() : null)).then((t) => {
      if (!t?.tracks?.length) return;
      const ch: Channel = {
        id: "throughlines", name: "Throughlines", kind: "mine", dataFile: THROUGHLINES, recipe: "collect", cadence: "daily",
        blurb: `${t.tracks.length} songs played in ${t.minChannels}+ of your channels that aren't in your library yet`,
        last_refreshed: String(t.updatedAt || "").slice(0, 10) || undefined,
        curation: "Computed, not collected: songs that appear in three or more radio channels and are not in my library yet. scripts/build_throughlines.py rebuilds it from the channel manifests and the masterlist after every job.",
      };
      setCounts((c) => ({ ...c, throughlines: t.tracks.length }));
      setChannels((cs) => (cs && !cs.some((c) => c.id === ch.id) ? [ch, ...cs] : cs));
    }).catch(() => {});
  }, [owner]);

  const open = useCallback(async (ch: Channel, autoplay = false) => {
    if (!ch.playlistId && !ch.dataFile) return;
    setActive(ch); setTracks(null); setLoading(true); setQ(""); setGenre(null); setGenreMap(null);
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#ch=${ch.id}`);
      setPlayed(new Set(Object.keys(JSON.parse(localStorage.getItem(PLAY_COUNTS_KEY) || "{}").tracks || {})));
    } catch {}
    const monthly = ch.kind === "monthly";   // has no genre or SoundCloud file
    if (!monthly) fetch(`/data/channel-genres/${ch.id}.json`)
      .then((r) => (r.ok ? r.json() : null)).then((g) => setGenreMap(g)).catch(() => {});
    try {
      const [all, sc] = await Promise.all([
        ch.dataFile
          ? fetch(ch.dataFile).then((r) => (r.ok ? r.json() : null)).then((d) => [d]).catch(() => [null])
          : Promise.all([ch.playlistId!, ...(ch.parts || [])].map((id) => fetchPlaylist(id).catch(() => null))),
        monthly ? [] : fetch(`/data/channel-soundcloud/${ch.id}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []) as Promise<ScItem[]>,
      ]);
      const scTracks: PlTrack[] = sc.map((s) => ({ title: s.title, artist: s.artist, album: "", videoId: "", duration: s.duration, soundcloudId: s.soundcloudId }));
      const seen = new Set<string>();
      const list = mixIn(all.flatMap((d) => (d?.tracks || []) as PlTrack[]), scTracks)
        .filter((t) => (t.videoId || t.soundcloudId) && !seen.has(trackId(t)) && !!seen.add(trackId(t)));
      setTracks(list);
      // ▶ on a card: straight into channel radio, from a random song
      if (autoplay && list.length) onPlayChannel(list.map((t) => plToTrack(t)), Math.floor(Math.random() * list.length), ch.name);
    } catch {
      setTracks([]);
    } finally {
      setLoading(false);
    }
  }, [onPlayChannel]);

  const like = useCallback(async (videoId: string) => {
    if (!videoId || liked[videoId] === "pending" || liked[videoId] === "done" || inLibrary.has(videoId)) return;
    setLiked((s) => ({ ...s, [videoId]: "pending" }));
    try {
      const r = await fetch("/api/channels/like", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      setLiked((s) => ({ ...s, [videoId]: r.ok ? "done" : "error" }));
      if (r.ok) {
        setInLibrary((s) => new Set(s).add(videoId));
        try {
          const here: string[] = JSON.parse(localStorage.getItem(LIKED_HERE_KEY) || "[]");
          if (!here.includes(videoId)) localStorage.setItem(LIKED_HERE_KEY, JSON.stringify([...here, videoId].slice(-2000)));
        } catch {}
      }
    } catch {
      setLiked((s) => ({ ...s, [videoId]: "error" }));
    }
  }, [liked, inLibrary]);

  // Deep link: /?tab=channels#ch=<id> opens that channel (once the list has loaded).
  const closeHash = () => { try { window.history.replaceState(null, "", window.location.pathname + window.location.search); } catch {} };
  // read once at first render: the unmount cleanup below (and React's dev double-mount) clears the hash
  const [linked] = useState(() => typeof window === "undefined" ? "" : decodeURIComponent((window.location.hash.match(/^#ch=(.+)$/) || [])[1] || ""));
  const hashOpened = useRef(false);
  useEffect(() => {
    if (hashOpened.current || !channels) return;
    const id = linked;
    if (!id) return;
    const ch = channels.find((c) => c.id === id);
    if (ch) { hashOpened.current = true; queueMicrotask(() => open(ch)); }
  }, [channels, open, linked]);
  useEffect(() => () => closeHash(), []);

  if (error) return <div className="flex-1 flex items-center justify-center text-muted text-sm">Channels: {error}</div>;
  if (!channels) return <div className="flex-1 flex items-center justify-center text-muted text-sm">Loading channels…</div>;

  // ---- a channel's track list ----
  if (active) {
    const needle = q.trim().toLowerCase();
    const gOf = (t: PlTrack) => genreMap?.[t.videoId] || [];
    const monthly = active.id === "pyaar-records" && byMonth && monthOf;
    const filtered = (tracks || []).filter((t) =>
      (!needle || t.title.toLowerCase().includes(needle) || t.artist.toLowerCase().includes(needle))
      && (!genre || gOf(t).includes(genre))
      && (!unheard || (!inLibrary.has(t.videoId) && !played.has(playKey(t)))));
    // newest month first, latest additions of a month first; songs in no monthly playlist last
    const shown = monthly
      ? [...filtered].sort((a, b) => {
          const ma = monthOf[a.videoId], mb = monthOf[b.videoId];
          return (mb?.k ?? 0) - (ma?.k ?? 0) || (mb?.pos ?? 0) - (ma?.pos ?? 0);
        })
      : filtered;
    const genreCounts: [string, number][] = genreMap && tracks
      ? Object.entries(tracks.reduce<Record<string, number>>((acc, t) => {
          for (const g of gOf(t)) acc[g] = (acc[g] || 0) + 1; return acc;
        }, {})).sort((a, b) => b[1] - a[1]).slice(0, 24)
      : [];
    const playFrom = (i: number) => onPlayChannel(shown.map((t) => plToTrack(t, gOf(t))), i, active.name);
    return (
      <div ref={scrollRef} className="relative flex-1 overflow-y-auto">
        {bioModal}
        <div className="px-5 pt-4 pb-3 flex items-center gap-3 border-b border-border sticky top-0 bg-background z-10">
          <button onClick={() => { setActive(null); setTracks(null); closeHash(); }}
            className="text-[10px] text-muted hover:text-white uppercase tracking-wider shrink-0">← Channels</button>
          <div className="text-sm text-white truncate shrink-0 max-w-[45%]">{active.name}</div>
          {infoBtn(active.id)}
          {active.blurb && <div className="text-[10px] text-muted truncate hidden xl:block min-w-0 shrink">{active.blurb}</div>}
          {active.curation && (
            <button onClick={() => setBioOf(active.id)} title="Where these songs come from and how to refresh the channel"
              className="text-[10px] uppercase tracking-wider text-muted hover:text-white border border-border-strong hover:border-muted px-2 py-0.5 shrink-0 transition-colors">How it&apos;s curated</button>
          )}
          <div className="text-[10px] uppercase tracking-wider text-faint shrink-0 hidden md:block">{(() => { const f = freshness(active); return f.when ? `${f.text} · updated ${f.when}` : f.text; })()}</div>
          <div className="text-[10px] text-faint shrink-0 ml-auto tabular-nums">{tracks ? (shown.length === tracks.length ? `${tracks.length}` : `${shown.length} / ${tracks.length}`) : ""}</div>
          <button onClick={() => shown.length && playFrom(Math.floor(Math.random() * shown.length))} disabled={!shown.length}
            title="Shuffle-play this channel (respects the genre + text filter)"
            className="text-[10px] uppercase tracking-wider text-white border border-border-strong hover:border-white px-2.5 py-1 shrink-0 disabled:opacity-30">▶ Radio</button>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…"
            className="w-40 bg-surface border border-border px-3 py-1 text-xs text-white placeholder-faint focus:outline-none focus:border-border-strong shrink-0" />
        </div>
        {tracks && tracks.length > 0 && (
          <div className="px-5 py-2 flex flex-wrap gap-1.5 border-b border-border-subtle">
            {active.id === "pyaar-records" && (
              <button onClick={() => setByMonth(!byMonth)}
                title="Order by the monthly playlist each song came from: newest month first, latest additions on top"
                className={`text-[10px] px-2 py-0.5 border transition-colors ${byMonth ? "border-white text-white" : "border-border text-muted hover:text-white"}`}>
                {byMonth && !monthOf ? "Loading months…" : "Newest month first"}
              </button>
            )}
            <button onClick={() => setUnheard(!unheard)} title={owner ? "Hide songs you've liked or already played here" : "Hide songs you've already played here"}
              className={`text-[10px] px-2 py-0.5 border transition-colors ${unheard ? "border-white text-white" : "border-border text-muted hover:text-white"}`}>
              Unheard
            </button>
            {genreCounts.map(([g, n]) => (
              <button key={g} onClick={() => setGenre(genre === g ? null : g)}
                className={`text-[10px] px-2 py-0.5 border transition-colors ${genre === g ? "border-white text-white" : "border-border text-muted hover:text-white"}`}>
                {g} <span className="text-faint tabular-nums">{n}</span>
              </button>
            ))}
          </div>
        )}
        {loading ? (
          <div className="text-muted text-xs py-8 text-center">Loading tracks…</div>
        ) : shown.length === 0 ? (
          <div className="text-muted text-xs py-8 text-center">No tracks.</div>
        ) : (
          <VirtualRows items={shown} scrollRef={scrollRef} layoutKey={`${genreCounts.length}:${tracks?.length}`} row={(t, i) => {
              const st = liked[t.videoId] || (inLibrary.has(t.videoId) ? "done" : undefined);
              // the song in the player: a grey row and an accent marker, so it is easy to find on the page
              const isNow = !!nowPlaying && (t.videoId ? nowPlaying.videoId === t.videoId
                : !!t.soundcloudId && nowPlaying.soundcloudId === t.soundcloudId);
              return (
                <div className={`group flex items-center gap-3 px-5 py-2 border-b border-border-subtle ${isNow ? "bg-surface-strong" : "hover:bg-surface"}`}
                  aria-current={isNow ? "true" : undefined}>
                  <button onClick={() => playFrom(i)}
                    className={`shrink-0 w-4 text-sm transition-colors ${isNow ? "text-accent" : "text-faint group-hover:text-white"}`} title="Play, then keep going through this channel">▶</button>
                  <span className="w-8 h-8 shrink-0 overflow-hidden bg-surface">
                    {t.videoId && (
                      <img src={`https://i.ytimg.com/vi/${t.videoId}/default.jpg`} alt="" loading="lazy" width={32} height={32}
                        className="w-full h-full object-cover"
                        onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs truncate ${isNow ? "text-white font-semibold" : "text-white"}`}>{t.title}</div>
                    <div className="text-[10px] text-muted truncate">{t.artist}{gOf(t).length > 0 && <span className="text-faint"> · {gOf(t).slice(0, 3).join(", ")}</span>}{monthly && <span className="text-secondary"> · {monthOf[t.videoId]?.label || "earlier, not in a monthly playlist"}</span>}</div>
                    {t.channels && <div className="text-[10px] text-faint truncate" title={t.channels.join(", ")}>{t.channels.length} channels · {t.channels.join(", ")}</div>}
                  </div>
                  {!t.videoId && <span className="text-[10px] uppercase tracking-wider text-orange-500/80 shrink-0" title="Not on YouTube Music: plays from SoundCloud">SC</span>}
                  <span className="text-[10px] text-faint shrink-0 tabular-nums">{t.duration}</span>
                  {!owner ? null : t.videoId ? <button onClick={() => like(t.videoId)} title={st === "error" ? "Like failed: log in at /login, then retry" : st === "done" ? "Liked" : "Add to Liked"}
                    className={`shrink-0 text-sm transition-colors ${
                      st === "done" ? "text-red-600" : st === "error" ? "text-yellow-500"
                      : st === "pending" ? "text-muted animate-pulse" : "text-faint hover:text-red-600"
                    }`}>
                    {st === "error" ? "!" : "♥"}
                  </button> : <span className="shrink-0 w-[14px]" />}
                </div>
              );
            }} />
        )}
      </div>
    );
  }

  // ---- the channel grid ----
  const views = channels.filter((c) => c.route);
  const playlists = channels.filter((c) => c.playlistId || c.dataFile);
  // search + "updated in the last 30 days", applied to every section and to the chip counts
  const shows = (ch: Channel) => {
    const q = chQ.trim().toLowerCase();
    if (q && !`${ch.name} ${ch.blurb || ""} ${ch.kind || ""} ${ch.curation || ""}`.toLowerCase().includes(q)) return false;
    if (recentOnly) {
      const d = ch.last_refreshed ? Date.parse(ch.last_refreshed) : NaN;
      if (!(Date.now() - d < 30 * 86400000)) return false;
    }
    return true;
  };
  const countOf = (ch: Channel) => ch.dataFile ? counts[ch.id]
    : [ch.playlistId, ...(ch.parts || [])].reduce<number | undefined>((n, id) => (id && counts[id] != null ? (n || 0) + counts[id] : n), undefined);
  return (
    <div className="flex-1 overflow-y-auto p-5">
      {bioModal}
      {views.some((v) => !v.parent) && (
        <div className="mb-6">
          <div className="text-[10px] uppercase tracking-wider text-faint mb-2">Views</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {views.filter((v) => !v.parent).map((v) => {
              const kids = channels.filter((c) => c.parent === v.id);
              return (
                <div key={v.id} className="p-4 bg-surface border border-border-subtle">
                  <a href={v.route} className="text-sm text-white hover:text-red-500 transition-colors">{v.name} →</a>
                  {v.blurb && <div className="text-xs text-muted mt-1 leading-snug">{v.blurb}</div>}
                  {kids.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {kids.map((k) => k.playlistId ? (
                        <button key={k.id} onClick={() => open(k)} title={k.blurb}
                          className="text-[10px] uppercase tracking-wider text-muted hover:text-white bg-surface-alt px-2 py-0.5 transition-colors">{k.name}</button>
                      ) : (
                        <a key={k.id} href={k.route} title={k.blurb}
                          className="text-[10px] uppercase tracking-wider text-muted hover:text-white bg-surface-alt px-2 py-0.5 transition-colors">{k.name} →</a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="text-[10px] uppercase tracking-wider text-faint mb-3">
        Explore songs in each channel{owner && " · ♥ adds to Liked"}
      </div>
      {(() => {
        const groupOf = (ch: Channel) => CHANNEL_SECTIONS.find((x) => x.kinds.includes(ch.kind || ""))?.group || "other";
        const top = playlists.filter((ch) => !ch.parent && shows(ch));
        return (
          <div className="flex flex-wrap items-center gap-1.5 mb-5">
            <input value={chQ} onChange={(e) => setChQ(e.target.value)} placeholder="Search channels…"
              title="Matches the name, the description and how the channel was curated (try: bandcamp, tracklists, legacy)"
              className="w-full sm:w-56 bg-surface border border-border-strong px-2.5 py-1 text-xs text-foreground placeholder-faint focus:outline-none focus:border-accent" />
            {CHANNEL_GROUPS.map(([k, label]) => (
              <button key={k} onClick={() => setView(k, chSort)}
                className={`px-2.5 py-1 text-[10px] uppercase tracking-wider transition-colors ${group === k ? "bg-accent text-accent-foreground" : "bg-surface text-muted hover:text-white"}`}>
                {label} <span className="tabular-nums opacity-60">{k === "all" ? top.length : top.filter((ch) => groupOf(ch) === k).length}</span>
              </button>
            ))}
            <button onClick={() => setRecentOnly((v) => !v)} title="Only channels updated in the last 30 days"
              className={`px-2.5 py-1 text-[10px] uppercase tracking-wider transition-colors ${recentOnly ? "bg-accent text-accent-foreground" : "bg-surface text-muted hover:text-white"}`}>Updated 30d</button>
            <div className="ml-auto flex">
              {(["cards", "list"] as const).map((l) => (
                <button key={l} onClick={() => setView(group, chSort, l)} title={l === "list" ? "One compact row per channel" : "Cards with descriptions"}
                  className={`px-2.5 py-1 text-[10px] uppercase tracking-wider transition-colors ${layout === l ? "bg-surface-strong text-foreground" : "bg-surface text-muted hover:text-white"}`}>{l}</button>
              ))}
            </div>
            <select value={chSort} onChange={(e) => setView(group, e.target.value)} title="Order inside each section"
              className="bg-surface border border-border text-[10px] uppercase tracking-wider text-secondary px-2 py-1 focus:outline-none">
              {CHANNEL_SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </div>
        );
      })()}
      {CHANNEL_SECTIONS.filter((sec) => group === "all" || sec.group === group).map((sec) => {
        const known = CHANNEL_SECTIONS.flatMap((x) => x.kinds);
        const isLast = sec === CHANNEL_SECTIONS[CHANNEL_SECTIONS.length - 1];
        const list = playlists.filter((ch) => !ch.parent && shows(ch) &&
          (sec.kinds.includes(ch.kind || "") || (isLast && !known.includes(ch.kind || ""))));
        if (chSort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
        else if (chSort === "recent") list.sort((a, b) => (b.last_refreshed || "").localeCompare(a.last_refreshed || ""));
        else if (chSort === "songs") list.sort((a, b) => (countOf(b) || 0) - (countOf(a) || 0));
        if (!list.length) return null;
        const total = list.length;
        if (sec.group === "monthly" && group === "all" && !chQ.trim()) list.splice(MONTHLYS_SHOWN);
        return (
          <div key={sec.title} className="mb-6">
            <div className="text-[10px] uppercase tracking-wider text-faint mb-2">{sec.title} <span className="text-faint tabular-nums">{total}</span>
              {list.length < total && (
                <button onClick={() => setView(sec.group, chSort)} className="ml-3 uppercase tracking-wider text-muted hover:text-white">Show all</button>
              )}
            </div>
            {layout === "list" ? (
              <div className="border-t border-border-subtle">
                {list.map((ch) => { const f = freshness(ch); const n = countOf(ch); return (
                  <div key={ch.id} onClick={() => open(ch)} role="button" tabIndex={0}
                    onKeyDown={(e) => { if (e.key === "Enter") open(ch); }}
                    className="flex items-center gap-3 px-2 py-1.5 border-b border-border-subtle hover:bg-surface cursor-pointer">
                    <span role="button" tabIndex={0} title="Play this channel (shuffle)"
                      onClick={(e) => { e.stopPropagation(); open(ch, true); }}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); open(ch, true); } }}
                      className="w-6 h-6 shrink-0 flex items-center justify-center text-[10px] text-muted border border-border-strong hover:text-white hover:border-white transition-colors">▶</span>
                    <span className="text-sm text-foreground truncate w-[38%] md:w-[26%] shrink-0">{ch.name}{infoBtn(ch.id)}</span>
                    <span className="text-xs text-muted truncate flex-1 min-w-0 hidden md:block">{ch.blurb}</span>
                    <span className="text-[10px] text-muted tabular-nums w-16 text-right shrink-0">{n != null ? n.toLocaleString("en-US") : ""}</span>
                    <span className={`text-[10px] tabular-nums w-24 text-right shrink-0 ${f.due ? "text-amber-600" : "text-faint"}`}>{f.when}</span>
                  </div>
                ); })}
              </div>
            ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {list.map((ch) => (
              <button key={ch.id} onClick={() => open(ch)}
                className="relative text-left p-4 bg-surface border border-border-subtle hover:border-border-strong transition-colors">
                {(() => { const f = freshness(ch); return f.when && (
                  <div title="Last updated" className={`absolute top-3 right-3 text-[10px] tabular-nums ${f.due ? "text-amber-600" : "text-faint"}`}>{f.when}</div>
                ); })()}
                <div className="text-sm text-white pr-20">
                  {ch.name}
                  {infoBtn(ch.id)}
                  {ch.kind && <span className="text-[10px] uppercase tracking-wider text-faint ml-1.5">{ch.kind === "artist" ? "crate" : ch.kind}</span>}
                </div>
                {ch.blurb && <div className="text-xs text-muted mt-1 leading-snug">{ch.blurb}</div>}
                {(() => { const f = freshness(ch); const n = countOf(ch); return (
                  <div className={`text-[10px] uppercase tracking-wider mt-2 pr-10 ${f.due ? "text-amber-600" : "text-faint"}`}>
                    {n != null && <span className="text-muted tabular-nums">{n.toLocaleString("en-US")} songs · </span>}{f.text}
                  </div>
                ); })()}
                <span role="button" tabIndex={0} title="Play this channel (shuffle)"
                  onClick={(e) => { e.stopPropagation(); open(ch, true); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); open(ch, true); } }}
                  className="absolute bottom-3 right-3 w-7 h-7 flex items-center justify-center text-xs text-muted border border-border-strong hover:text-white hover:border-white transition-colors">▶</span>
              </button>
              ))}
            </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
