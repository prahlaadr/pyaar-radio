"use client";

import { useEffect, useMemo, useState } from "react";

// Labels lane for /radar (?lane=labels). Read-only: browse label-issued releases,
// newest first, with evidence links. Built from public/data/label-releases.json
// (scripts/label_releases.py). Never touches the artist lane's picks.

interface LabelRelease {
  title: string;
  artist: string;
  date: string;
  type: string;
  tracks: number;
  url: string;
  eligible: boolean;
  skip_reason: string | null;
  // inline player: a Bandcamp album/track embed, or the release's official YouTube videos (Discogs)
  embed?: { type: "album" | "track"; id: number } | { type: "youtube"; ids: string[] } | null;
}

// The inline player for one release (Bandcamp's own embed, or YouTube for Discogs labels).
function InlinePlayer({ r }: { r: LabelRelease }) {
  const e = r.embed;
  if (!e) return null;
  if (e.type === "youtube") {
    const [first, ...rest] = e.ids;
    return (
      <iframe title={r.title} className="w-full h-[220px] border-0"
        src={`https://www.youtube-nocookie.com/embed/${first}?autoplay=1${rest.length ? `&playlist=${rest.join(",")}` : ""}`}
        allow="autoplay; encrypted-media" allowFullScreen />
    );
  }
  const h = e.type === "album" ? Math.min(472, 120 + Math.max(r.tracks, 1) * 33) : 120;
  return (
    <iframe title={r.title} className="w-full border-0" style={{ height: h }} allow="autoplay"
      src={`https://bandcamp.com/EmbeddedPlayer/${e.type}=${e.id}/size=large/bgcol=0a0a0a/linkcol=ef4444/tracklist=${e.type === "album" ? "true" : "false"}/artwork=small/transparent=true/`} />
  );
}

interface Label {
  id: string;
  name: string;
  catalog: string;
  channel: string | null;
  built?: boolean;
  enabled: boolean;
  checked_at: string;
  releases: LabelRelease[];
}

interface LabelData {
  updatedAt: string;
  labels: Label[];
}

export default function RadarLabels() {
  const [data, setData] = useState<LabelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState<string>("all");
  const [showSkipped, setShowSkipped] = useState(false);
  const [recent, setRecent] = useState(true);   // default: releases from the last 90 days
  const cutoff = useMemo(() => new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10), []);
  const [playing, setPlaying] = useState<string | null>(null);   // release url playing inline
  const [bios, setBios] = useState<Record<string, { name: string; bio: string; source?: string }>>({});
  const [bioOf, setBioOf] = useState<string | null>(null);
  useEffect(() => {
    fetch("/data/channel-bios.json").then((r) => (r.ok ? r.json() : {})).then(setBios).catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/data/label-releases.json")
      .then((r) => {
        if (!r.ok) throw new Error("No label releases yet. Run: python scripts/label_releases.py");
        return r.json();
      })
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    return data.labels
      .filter((l) => label === "all" || l.id === label)
      .flatMap((l) => l.releases.map((r) => ({ ...r, labelName: l.name, labelId: l.id })))
      .filter((r) => showSkipped || r.eligible)
      // Discogs dates are years ("2026"), so compare on the shared prefix
      .filter((r) => !recent || (r.date || "") >= cutoff.slice(0, (r.date || "").length || 10))
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }, [data, label, showSkipped, recent, cutoff]);

  if (error) {
    return <p className="px-5 py-12 text-center text-muted text-xs uppercase tracking-widest">{error}</p>;
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
      </div>
    );
  }

  return (
    <div>
      {bioOf && bios[bioOf] && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-5" onClick={() => setBioOf(null)}>
          <div className="max-w-md w-full bg-surface border border-border-strong p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="text-sm text-white">{bios[bioOf].name}</div>
              <button onClick={() => setBioOf(null)} className="text-muted hover:text-white text-sm" title="Dismiss">✕</button>
            </div>
            <p className="text-[12px] text-secondary leading-relaxed mt-3">{bios[bioOf].bio}</p>
            {bios[bioOf].source?.startsWith("http") && (
              <a href={bios[bioOf].source} target="_blank" rel="noreferrer"
                className="inline-block mt-3 text-[10px] uppercase tracking-wider text-muted hover:text-white">Source ↗</a>
            )}
          </div>
        </div>
      )}
      <div className="px-5 py-2 border-b border-border-subtle flex flex-wrap items-center gap-2">
        {[{ id: "all", name: "All labels", channel: null as string | null }, ...data.labels].map((l) => (
          <span key={l.id} className="inline-flex items-center">
            <button
              onClick={() => setLabel(l.id)}
              className={`px-2 py-0.5 text-[10px] uppercase tracking-wider border rounded-sm transition-colors ${
                label === l.id ? "border-red-500 text-white" : "border-border-strong text-muted hover:text-white"
              }`}
            >
              {l.name}
            </button>
            {l.channel && bios[l.channel] && (
              <button onClick={() => setBioOf(l.channel)} title="About this label"
                className="ml-0.5 text-[11px] text-faint hover:text-white">ⓘ</button>
            )}
          </span>
        ))}
        <label className="ml-auto flex items-center gap-1 text-[10px] text-muted uppercase tracking-wider cursor-pointer">
          <input type="checkbox" checked={showSkipped} onChange={(e) => setShowSkipped(e.target.checked)} />
          show skipped
        </label>
        <button onClick={() => setRecent(!recent)}
          title={recent ? "Showing the last 90 days: show every release" : "Showing everything: show the last 90 days"}
          className="px-2 py-0.5 text-[10px] uppercase tracking-wider border border-border-strong rounded-sm text-muted hover:text-white">
          {recent ? "Last 90 days" : "All releases"}
        </button>
      </div>

      <div className="px-5 py-2 border-b border-border-subtle text-[9px] text-muted leading-relaxed">
        Releases issued by each label, newest first. Compilations and full DJ mixes are listed as skipped and never
        reach a playlist.
        {data.labels
          .filter((l) => label === "all" || l.id === label)
          .map((l) => (
            <span key={l.id} className="text-faint">
              {" "}· {l.name}: {l.releases.filter((r) => r.eligible).length} releases, checked{" "}
              {new Date(l.checked_at).toLocaleDateString()}
              {l.built ? " · radio channel live" : " · radio channel being built"}
            </span>
          ))}
      </div>

      <ul>
        {rows.length === 0 && (
          <li className="px-5 py-12 text-center">
            <p className="text-muted text-xs uppercase tracking-widest">Nothing new in the last 90 days</p>
            <button onClick={() => setRecent(false)} className="mt-2 text-[10px] uppercase tracking-wider text-muted underline hover:text-white">
              Show all releases
            </button>
          </li>
        )}
        {rows.map((r) => {
          const open = playing === r.url;
          const site = r.url.includes("discogs.com") ? "Discogs" : "Bandcamp";
          return (
          <li key={`${r.labelId}-${r.url}`} className={`border-b border-border-subtle ${r.eligible ? "" : "opacity-50"}`}>
            <div className="px-5 py-2.5 flex items-center gap-3">
              <button
                onClick={() => setPlaying(open ? null : r.url)}
                disabled={!r.embed}
                title={r.embed ? (open ? "Close the player" : "Play here") : "No inline player for this release"}
                className={`shrink-0 w-5 text-sm transition-colors disabled:opacity-20 ${open ? "text-red-500" : "text-muted hover:text-white"}`}
              >
                {open ? "■" : "▶"}
              </button>
              <div className="min-w-0 flex-1">
                <div className="text-xs text-white truncate">{r.title}</div>
                <div className="text-[10px] text-muted truncate">
                  {r.artist} · {r.labelName} · {r.type}
                  {r.skip_reason && <span className="text-amber-500"> · skipped: {r.skip_reason}</span>}
                </div>
              </div>
              <span className="text-[10px] text-muted tabular-nums font-mono shrink-0">{r.date || "undated"}</span>
              <a href={r.url} target="_blank" rel="noreferrer" title={`Open the release on ${site}`}
                className="text-[10px] text-faint uppercase tracking-wider hover:text-white shrink-0">{site} ↗</a>
            </div>
            {open && <div className="px-5 pb-3"><InlinePlayer r={r} /></div>}
          </li>
          );
        })}
      </ul>
    </div>
  );
}
