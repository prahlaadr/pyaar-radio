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
}

interface Label {
  id: string;
  name: string;
  catalog: string;
  channel: string | null;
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
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }, [data, label, showSkipped]);

  if (error) {
    return <p className="px-5 py-12 text-center text-[#999] text-xs uppercase tracking-widest">{error}</p>;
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
      <div className="px-5 py-2 border-b border-[#111] flex flex-wrap items-center gap-2">
        {[{ id: "all", name: "All labels" }, ...data.labels].map((l) => (
          <button
            key={l.id}
            onClick={() => setLabel(l.id)}
            className={`px-2 py-0.5 text-[10px] uppercase tracking-wider border rounded-sm transition-colors ${
              label === l.id ? "border-red-500 text-white" : "border-[#333] text-[#999] hover:text-white"
            }`}
          >
            {l.name}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1 text-[10px] text-[#777] uppercase tracking-wider cursor-pointer">
          <input type="checkbox" checked={showSkipped} onChange={(e) => setShowSkipped(e.target.checked)} />
          show skipped
        </label>
      </div>

      <div className="px-5 py-2 border-b border-[#111] text-[9px] text-[#777] leading-relaxed">
        Releases issued by each label, newest first. Compilations and full DJ mixes are listed as skipped and never
        reach a playlist.
        {data.labels
          .filter((l) => label === "all" || l.id === label)
          .map((l) => (
            <span key={l.id} className="text-[#666]">
              {" "}· {l.name}: {l.releases.filter((r) => r.eligible).length} releases, checked{" "}
              {new Date(l.checked_at).toLocaleDateString()}
              {!l.enabled && " (pilot, not syncing yet)"}
            </span>
          ))}
      </div>

      <ul>
        {rows.map((r) => (
          <li
            key={`${r.labelId}-${r.url}`}
            className={`px-5 py-2.5 border-b border-[#111] flex items-center gap-3 ${r.eligible ? "" : "opacity-50"}`}
          >
            <div className="min-w-0 flex-1">
              <div className="text-xs text-white truncate">{r.title}</div>
              <div className="text-[10px] text-[#999] truncate">
                {r.artist} · {r.labelName} · {r.type}
                {r.skip_reason && <span className="text-amber-500"> · skipped: {r.skip_reason}</span>}
              </div>
            </div>
            <span className="text-[10px] text-[#999] tabular-nums font-mono shrink-0">{r.date || "undated"}</span>
            <a
              href={r.url}
              target="_blank"
              rel="noreferrer"
              title="Open the release on Bandcamp (the label's own page)"
              className="text-[10px] text-[#999] uppercase tracking-wider hover:text-white shrink-0"
            >
              Listen ↗
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
