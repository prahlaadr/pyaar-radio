"use client";

import { useEffect, useState, useCallback } from "react";
import type { Track } from "@/lib/types";
import { fetchPlaylist } from "@/lib/playlists";

interface Channel {
  id: string; name: string;
  playlistId?: string;        // a playlist channel (browse its songs)
  parts?: string[];           // extra playlists of a crate past YT Music's 5,000 cap (Part 2, 3, ...)
  route?: string;             // a view channel (link to an existing page, e.g. /ambient)
  parent?: string;            // nest under another channel (e.g. ilaiyaraaja under tamil)
  blurb?: string; kind?: string; synced?: boolean; source?: string;
  recipe?: "collect" | "research" | "library" | "manual" | "view";   // who refreshes it (see docs/discovery.md)
  cadence?: string;                                      // monthly | agent | none | live
  last_refreshed?: string;                               // ISO date
}

// "auto · monthly · Dec 2" for code-collected channels; research crates show their
// last agent refresh and flag "due" after 30 days; manual/view channels need none.
function freshness(ch: Channel): { text: string; when: string | null; due: boolean } {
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
interface PlTrack { title: string; artist: string; album: string; videoId: string; duration: string; soundcloudId?: string }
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

// Channel grid sections, in order. A channel's `kind` picks its section; anything
// unlisted falls into "More".
const CHANNEL_SECTIONS: { title: string; kinds: string[] }[] = [
  { title: "Mine", kinds: ["mine"] },
  { title: "Artist crates", kinds: ["artist"] },
  { title: "Labels", kinds: ["label"] },
  { title: "NTS shows", kinds: ["show"] },
  { title: "Feeds & more", kinds: ["feed", "manual", ""] },
];

// Channels: browse the synced-source (and your own) playlists to explore songs and
// add them to Liked. Distinct from Setlists (which arranges a set). Channel list
// comes from /data/channels.json; a channel's tracks from the already-synced
// /playlists/<id>.json. ♥ likes the song on YT Music via /api/channels/like
// (localhost: direct; deployed curate is a follow-up).
// Channel radio: ▶ Radio shuffles the shown tracks; ▶ on a row plays that track and
// keeps going through the rest of the channel. Genre chips come from an optional
// /data/channel-genres/<id>.json ({videoId: [genres]}, e.g. NTS episode genres).
export function ChannelsPanel({ onPlayChannel }: { onPlayChannel: (tracks: Track[], startIndex: number) => void }) {
  const [channels, setChannels] = useState<Channel[] | null>(null);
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
  useEffect(() => {
    fetch("/data/channel-bios.json").then((r) => (r.ok ? r.json() : {})).then(setBios).catch(() => {});
  }, []);
  useEffect(() => {
    if (!bioOf) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setBioOf(null); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [bioOf]);
  const bioModal = bioOf && bios[bioOf] ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-5" onClick={() => setBioOf(null)}>
      <div className="max-w-md w-full bg-[#0d0d0d] border border-[#333] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="text-sm text-white">{bios[bioOf].name}</div>
          <button onClick={() => setBioOf(null)} className="text-[#777] hover:text-white text-sm" title="Dismiss (Esc)">✕</button>
        </div>
        <p className="text-[12px] text-[#bbb] leading-relaxed mt-3">{bios[bioOf].bio}</p>
        {bios[bioOf].source?.startsWith("http") && (
          <a href={bios[bioOf].source} target="_blank" rel="noreferrer"
            className="inline-block mt-3 text-[10px] uppercase tracking-wider text-[#777] hover:text-white">Source ↗</a>
        )}
      </div>
    </div>
  ) : null;
  const infoBtn = (id: string) => bios[id] ? (
    <span role="button" tabIndex={0} title="About this label"
      onClick={(e) => { e.stopPropagation(); setBioOf(id); }}
      onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setBioOf(id); } }}
      className="ml-1.5 text-[11px] text-[#666] hover:text-white cursor-pointer align-middle">ⓘ</span>
  ) : null;

  useEffect(() => {
    fetch("/data/channels.json")
      .then((r) => { if (!r.ok) throw new Error("channels.json not found"); return r.json(); })
      .then((d) => setChannels(d.channels || []))
      .catch((e) => setError(e.message));
  }, []);

  const open = useCallback(async (ch: Channel) => {
    if (!ch.playlistId) return;
    setActive(ch); setTracks(null); setLoading(true); setQ(""); setGenre(null); setGenreMap(null);
    fetch(`/data/channel-genres/${ch.id}.json`)
      .then((r) => (r.ok ? r.json() : null)).then((g) => setGenreMap(g)).catch(() => {});
    try {
      const [all, sc] = await Promise.all([
        Promise.all([ch.playlistId, ...(ch.parts || [])].map((id) => fetchPlaylist(id).catch(() => null))),
        fetch(`/data/channel-soundcloud/${ch.id}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []) as Promise<ScItem[]>,
      ]);
      const scTracks: PlTrack[] = sc.map((s) => ({ title: s.title, artist: s.artist, album: "", videoId: "", duration: s.duration, soundcloudId: s.soundcloudId }));
      const seen = new Set<string>();
      setTracks([...all.flatMap((d) => (d?.tracks || []) as PlTrack[]), ...scTracks]
        .filter((t) => (t.videoId || t.soundcloudId) && !seen.has(trackId(t)) && !!seen.add(trackId(t))));
    } catch {
      setTracks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const like = useCallback(async (videoId: string) => {
    if (!videoId || liked[videoId] === "pending" || liked[videoId] === "done") return;
    setLiked((s) => ({ ...s, [videoId]: "pending" }));
    try {
      const r = await fetch("/api/channels/like", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      setLiked((s) => ({ ...s, [videoId]: r.ok ? "done" : "error" }));
    } catch {
      setLiked((s) => ({ ...s, [videoId]: "error" }));
    }
  }, [liked]);

  if (error) return <div className="flex-1 flex items-center justify-center text-[#888] text-sm">Channels: {error}</div>;
  if (!channels) return <div className="flex-1 flex items-center justify-center text-[#888] text-sm">Loading channels…</div>;

  // ---- a channel's track list ----
  if (active) {
    const needle = q.trim().toLowerCase();
    const gOf = (t: PlTrack) => genreMap?.[t.videoId] || [];
    const shown = (tracks || []).filter((t) =>
      (!needle || t.title.toLowerCase().includes(needle) || t.artist.toLowerCase().includes(needle))
      && (!genre || gOf(t).includes(genre)));
    const genreCounts: [string, number][] = genreMap && tracks
      ? Object.entries(tracks.reduce<Record<string, number>>((acc, t) => {
          for (const g of gOf(t)) acc[g] = (acc[g] || 0) + 1; return acc;
        }, {})).sort((a, b) => b[1] - a[1]).slice(0, 24)
      : [];
    const playFrom = (i: number) => onPlayChannel(shown.map((t) => plToTrack(t, gOf(t))), i);
    return (
      <div className="flex-1 overflow-y-auto">
        {bioModal}
        <div className="px-5 pt-4 pb-3 flex items-center gap-3 border-b border-[#222] sticky top-0 bg-background z-10">
          <button onClick={() => { setActive(null); setTracks(null); }}
            className="text-[10px] text-[#888] hover:text-white uppercase tracking-wider shrink-0">← Channels</button>
          <div className="text-sm text-white truncate">{active.name}</div>
          {infoBtn(active.id)}
          {active.blurb && <div className="text-[10px] text-[#888] truncate hidden md:block">{active.blurb}</div>}
          <div className="text-[9px] uppercase tracking-wider text-[#555] shrink-0 hidden md:block">{(() => { const f = freshness(active); return f.when ? `${f.text} · updated ${f.when}` : f.text; })()}</div>
          <div className="text-[10px] text-[#555] shrink-0 ml-auto tabular-nums">{tracks ? (shown.length === tracks.length ? `${tracks.length}` : `${shown.length} / ${tracks.length}`) : ""}</div>
          <button onClick={() => shown.length && playFrom(Math.floor(Math.random() * shown.length))} disabled={!shown.length}
            title="Shuffle-play this channel (respects the genre + text filter)"
            className="text-[10px] uppercase tracking-wider text-white border border-[#333] hover:border-white px-2.5 py-1 shrink-0 disabled:opacity-30">▶ Radio</button>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…"
            className="w-40 bg-[#111] border border-[#222] px-3 py-1 text-xs text-white placeholder-[#666] focus:outline-none focus:border-[#444] shrink-0" />
        </div>
        {genreCounts.length > 0 && (
          <div className="px-5 py-2 flex flex-wrap gap-1.5 border-b border-[#141414]">
            {genreCounts.map(([g, n]) => (
              <button key={g} onClick={() => setGenre(genre === g ? null : g)}
                className={`text-[10px] px-2 py-0.5 border transition-colors ${genre === g ? "border-white text-white" : "border-[#222] text-[#888] hover:text-white"}`}>
                {g} <span className="text-[#555] tabular-nums">{n}</span>
              </button>
            ))}
          </div>
        )}
        {loading ? (
          <div className="text-[#888] text-xs py-8 text-center">Loading tracks…</div>
        ) : shown.length === 0 ? (
          <div className="text-[#888] text-xs py-8 text-center">No tracks.</div>
        ) : (
          <div className="divide-y divide-[#141414]">
            {shown.map((t, i) => {
              const st = liked[t.videoId];
              return (
                <div key={trackId(t) + i} className="group flex items-center gap-3 px-5 py-2 hover:bg-[#0d0d0d]">
                  <button onClick={() => playFrom(i)}
                    className="text-[#555] group-hover:text-white shrink-0 w-4 text-sm transition-colors" title="Play, then keep going through this channel">▶</button>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-white truncate">{t.title}</div>
                    <div className="text-[10px] text-[#888] truncate">{t.artist}{gOf(t).length > 0 && <span className="text-[#555]"> · {gOf(t).slice(0, 3).join(", ")}</span>}</div>
                  </div>
                  {!t.videoId && <span className="text-[9px] uppercase tracking-wider text-orange-500/80 shrink-0" title="Not on YouTube Music: plays from SoundCloud">SC</span>}
                  <span className="text-[10px] text-[#555] shrink-0 tabular-nums">{t.duration}</span>
                  {t.videoId ? <button onClick={() => like(t.videoId)} title={st === "error" ? "Like failed: log in at /login, then retry" : st === "done" ? "Liked" : "Add to Liked"}
                    className={`shrink-0 text-sm transition-colors ${
                      st === "done" ? "text-red-600" : st === "error" ? "text-yellow-500"
                      : st === "pending" ? "text-[#888] animate-pulse" : "text-[#3a3a3a] hover:text-red-600"
                    }`}>
                    {st === "error" ? "!" : "♥"}
                  </button> : <span className="shrink-0 w-[14px]" />}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ---- the channel grid ----
  const views = channels.filter((c) => c.route);
  const playlists = channels.filter((c) => c.playlistId);
  return (
    <div className="flex-1 overflow-y-auto p-5">
      {bioModal}
      {views.some((v) => !v.parent) && (
        <div className="mb-6">
          <div className="text-[10px] uppercase tracking-wider text-[#555] mb-2">Views</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {views.filter((v) => !v.parent).map((v) => {
              const kids = channels.filter((c) => c.parent === v.id);
              return (
                <div key={v.id} className="p-4 bg-[#0d0d0d] border border-[#1c1c1c]">
                  <a href={v.route} className="text-sm text-white hover:text-red-500 transition-colors">{v.name} →</a>
                  {v.blurb && <div className="text-[11px] text-[#888] mt-1 leading-snug">{v.blurb}</div>}
                  {kids.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {kids.map((k) => k.playlistId ? (
                        <button key={k.id} onClick={() => open(k)} title={k.blurb}
                          className="text-[10px] uppercase tracking-wider text-[#888] hover:text-white bg-[#161616] px-2 py-0.5 transition-colors">{k.name}</button>
                      ) : (
                        <a key={k.id} href={k.route} title={k.blurb}
                          className="text-[10px] uppercase tracking-wider text-[#888] hover:text-white bg-[#161616] px-2 py-0.5 transition-colors">{k.name} →</a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="text-[10px] uppercase tracking-wider text-[#555] mb-3">
        Explore songs in each channel · ♥ adds to Liked
      </div>
      {CHANNEL_SECTIONS.map((sec) => {
        const known = CHANNEL_SECTIONS.flatMap((x) => x.kinds);
        const isLast = sec === CHANNEL_SECTIONS[CHANNEL_SECTIONS.length - 1];
        const list = playlists.filter((ch) => !ch.parent &&
          (sec.kinds.includes(ch.kind || "") || (isLast && !known.includes(ch.kind || ""))));
        if (!list.length) return null;
        return (
          <div key={sec.title} className="mb-6">
            <div className="text-[10px] uppercase tracking-wider text-[#555] mb-2">{sec.title} <span className="text-[#333] tabular-nums">{list.length}</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {list.map((ch) => (
              <button key={ch.id} onClick={() => open(ch)}
                className="relative text-left p-4 bg-[#0d0d0d] border border-[#1c1c1c] hover:border-[#444] transition-colors">
                {(() => { const f = freshness(ch); return f.when && (
                  <div title="Last updated" className={`absolute top-3 right-3 text-[9px] tabular-nums ${f.due ? "text-amber-600" : "text-[#555]"}`}>{f.when}</div>
                ); })()}
                <div className="text-sm text-white pr-20">
                  {ch.name}
                  {infoBtn(ch.id)}
                  {ch.kind && <span className="text-[9px] uppercase tracking-wider text-[#555] ml-1.5">{ch.kind}</span>}
                </div>
                {ch.blurb && <div className="text-[11px] text-[#888] mt-1 leading-snug">{ch.blurb}</div>}
                {(() => { const f = freshness(ch); return (
                  <div className={`text-[9px] uppercase tracking-wider mt-2 ${f.due ? "text-amber-600" : "text-[#444]"}`}>{f.text}</div>
                ); })()}
              </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
