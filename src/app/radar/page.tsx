"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useTriagePicks, exportPicks, buildPicksPayload, isLocalhost, type PickStatus } from "@/lib/radar-triage";
import RadarLabels from "@/components/radar-labels";

// Labels lane (Crate Maker label handoff, Dec 15 2026): the Artists | Labels tabs show by
// default (owner turned it on Dec 15); Artists stays the default lane. Set
// NEXT_PUBLIC_RADAR_LABELS=0 to hide the tab (/radar?lane=labels still works).
const LABELS_TAB = process.env.NEXT_PUBLIC_RADAR_LABELS !== "0";

interface Alert {
  id: number;
  artist: string;
  title: string;
  browseId: string;
  year: string;
  type: string;
  status: string;
  detectedAt: string;
  verify?: string; // "verified" | "unconfirmed" | "noise" | "" (not yet checked)
  verifySource?: string; // "deezer" | "local"
}

// Taste lanes (Crate Maker taste map), in the owner's order. An artist is in a lane when
// their vibes in artists.csv include one of its tags; the first lane that fits wins.
const LANES: { name: string; vibes: string[] }[] = [
  { name: "House & garage", vibes: ["Garage", "Club", "Electronica", "Rave"] },
  { name: "Leftfield bass", vibes: ["Bass", "Dubstep", "DnB", "Dub", "Future Beats"] },
  { name: "Disco, funk & soul", vibes: ["Soul", "Soulful", "Groove"] },
  { name: "Afro & batida", vibes: ["Afro", "Percussive"] },
];
const TOP_N = 20;   // an attention budget: the default view is the best 20, not all of them

// artists.csv -> { lowercased artist or alias: vibes[] } (quoted fields with commas handled)
function parseArtistVibes(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const lines = text.split(/\r?\n/);
  const cells = (line: string) => { const c: string[] = []; let cur = "", q = false;
    for (const ch of line) { if (ch === '"') q = !q; else if (ch === "," && !q) { c.push(cur); cur = ""; } else cur += ch; }
    c.push(cur); return c; };
  const head = cells(lines[0] || ""); const iA = head.indexOf("artist"), iAl = head.indexOf("aliases"), iV = head.indexOf("vibes");
  for (const line of lines.slice(1)) {
    const c = cells(line); const vibes = (c[iV] || "").split("|").map((s) => s.trim()).filter(Boolean);
    for (const n of [c[iA], ...(c[iAl] || "").split("|")]) if (n && n.trim()) out[n.trim().toLowerCase()] = vibes;
  }
  return out;
}

interface AlertsData {
  updatedAt: string;
  alerts: Alert[];
}

export default function RadarPage() {
  const [data, setData] = useState<AlertsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const { picks, mark, unmark, loaded } = useTriagePicks();
  const [vibes, setVibes] = useState<Record<string, string[]> | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    fetch("/data/artists.csv").then((r) => (r.ok ? r.text() : "")).then((t) => setVibes(parseArtistVibes(t))).catch(() => setVibes({}));
  }, []);
  const [lane, setLane] = useState<"artists" | "labels">("artists");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("lane") === "labels") setLane("labels");
  }, []);
  const switchLane = useCallback((l: "artists" | "labels") => {
    setLane(l);
    const u = new URL(window.location.href);
    if (l === "labels") u.searchParams.set("lane", "labels"); else u.searchParams.delete("lane");
    window.history.replaceState(null, "", u.toString());
  }, []);

  useEffect(() => {
    fetch("/data/radar-alerts.json")
      .then((r) => {
        if (!r.ok) throw new Error("No radar alerts found. Run: python -m radar release");
        return r.json();
      })
      .then((d) => { setData(d); setLoading(false); })
      .catch((e) => { setError(e.message); setLoading(false); });
  }, []);

  // Record the pick locally (persists across reloads). On localhost also hit the
  // API for an instant YT Music save/dismiss; on the deployed site the pick is
  // just queued for the Export → triage-apply flow.
  const act = useCallback(async (id: number, browseId: string, pick: PickStatus) => {
    mark(browseId, pick);
    if (!isLocalhost()) return;
    setBusy((s) => new Set(s).add(id));
    try {
      const res = await fetch("/api/radar/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: pick === "saved" ? "saved" : "dismissed" }),
      });
      // Done on the server, so drop it from the queue (not "Queued to save").
      if (res.ok) {
        const done = pick === "saved" ? "saved" : "dismissed";
        setData((d) => d && { ...d, alerts: d.alerts.map((a) => (a.id === id ? { ...a, status: done } : a)) });
      }
    } catch {
      /* deployed / backend down — the localStorage pick still stands */
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  }, [mark]);

  const alerts = data?.alerts ?? [];
  // Pending = server-new and not yet picked this session.
  const pending = alerts.filter((a) => a.status === "new" && !picks[a.browseId]);
  // What the user has queued to save this session (drives Export + Apply).
  const savedPicks = alerts.filter((a) => picks[a.browseId] === "saved" && a.status === "new");
  const skippedCount = alerts.filter((a) => picks[a.browseId] === "skipped").length;
  const local = isLocalhost();
  // Top picks: releases by artists in the owner's lanes, real ones first, newest first.
  const laneOf = (a: Alert) => {
    const v = vibes?.[a.artist.toLowerCase()] || [];
    return LANES.find((l) => l.vibes.some((x) => v.includes(x)))?.name;
  };
  const rank = (a: Alert) => (a.verify === "verified" ? 0 : a.verify === "unconfirmed" ? 1 : 2);
  // one from each lane in turn, so a busy lane can't fill the whole list
  const perLane = LANES.map((l) => pending.filter((a) => laneOf(a) === l.name && a.verify !== "noise")
    .sort((a, b) => rank(a) - rank(b) || b.detectedAt.localeCompare(a.detectedAt)));
  const top: Alert[] = [];
  for (let i = 0; top.length < TOP_N && perLane.some((x) => x[i]); i++)
    for (const x of perLane) if (x[i] && top.length < TOP_N) top.push(x[i]);
  const budget = !showAll && top.length > 0;
  const listed = budget ? top : pending;

  // Kick off a fresh cloud scan (scan → reconcile → verify) via GitHub Actions.
  const refresh = useCallback(async () => {
    if (isLocalhost()) {
      const d = await fetch("/data/radar-alerts.json", { cache: "no-store" }).then((r) => r.json());
      setData(d);
      setStatus(`Reloaded ${d.alerts.length} alerts from the local file.`);
      return;
    }
    setWorking(true);
    setStatus("Starting scan…");
    try {
      const res = await fetch("/api/radar/refresh", { method: "POST" });
      const j = await res.json();
      setStatus(res.ok ? j.message : `Refresh failed: ${j.error}`);
    } catch (e) {
      setStatus(`Refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setWorking(false);
    }
  }, []);

  // Save queued albums to YT Music and record skips, in the cloud (dispatch
  // triage-apply). Skips stay marked here until the redeploy drops them.
  const applyToCloud = useCallback(async () => {
    const payload = buildPicksPayload(alerts, picks);
    if (!payload.save.length && !payload.skip.length) return;
    setWorking(true);
    setStatus(`Applying ${payload.save.length} saves, ${payload.skip.length} skips…`);
    try {
      const res = await fetch("/api/radar/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await res.json();
      if (res.ok) {
        setStatus(j.message);
        payload.save.forEach((s) => {
          const a = alerts.find((x) => x.browseId === s.browseId && x.title === s.title);
          if (a) unmark(a.browseId);
        });
      } else {
        setStatus(`Apply failed: ${j.error}`);
      }
    } catch (e) {
      setStatus(`Apply failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setWorking(false);
    }
  }, [alerts, picks, unmark]);

  return (
    <div className="min-h-screen bg-background text-white pt-[env(safe-area-inset-top)]">
      {/* Header */}
      <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex items-center gap-3 shrink-0">
          <Link href="/" className="text-[10px] text-muted uppercase tracking-wider hover:text-white transition-colors shrink-0">
            &larr; Radio
          </Link>
          <h1 className="text-sm font-bold uppercase tracking-[0.2em]">Radar</h1>
          {(LABELS_TAB || lane === "labels") && (
            <div className="flex items-center gap-2 ml-2">
              {(["artists", "labels"] as const).map((l) => (
                <button
                  key={l}
                  onClick={() => switchLane(l)}
                  className={`text-[10px] uppercase tracking-wider transition-colors ${
                    lane === l ? "text-white border-b border-red-500" : "text-muted hover:text-white"
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <a href="/radar/audit" className="text-[10px] text-muted uppercase tracking-wider hover:text-white transition-colors">
            Audit &rarr;
          </a>
          <button
            onClick={refresh}
            disabled={working}
            title="Run a fresh scan in the cloud (find new albums, drop already-liked)"
            className="px-2 py-0.5 text-[10px] uppercase tracking-wider border border-border-strong rounded-sm transition-colors disabled:opacity-30 disabled:cursor-not-allowed enabled:hover:border-red-500 enabled:hover:text-white text-muted"
          >
            ⟳ Refresh
          </button>
          <button
            onClick={() => exportPicks(alerts, picks)}
            disabled={savedPicks.length === 0}
            title="Download picks JSON for triage-apply.yml"
            className="px-2 py-0.5 text-[10px] uppercase tracking-wider border border-border-strong rounded-sm transition-colors disabled:opacity-30 disabled:cursor-not-allowed enabled:hover:border-green-500 enabled:hover:text-white text-muted"
          >
            Export ({savedPicks.length})
          </button>
        </div>
      </div>

      {/* Status line for refresh/apply */}
      {status && (
        <div className="px-5 py-2 border-b border-border-subtle bg-background text-[10px] text-secondary flex items-center justify-between gap-3">
          <span>{status}</span>
          <button onClick={() => setStatus(null)} className="text-muted hover:text-white shrink-0">✕</button>
        </div>
      )}

      {/* Mode banner */}
      {loaded && lane === "artists" && (
        <div className="px-5 py-2 border-b border-border-subtle text-[10px] text-muted leading-relaxed">
          {local
            ? "Local: Save likes the album on YT Music instantly. Picks also persist in this browser."
            : "Save / Skip persist in this browser. Hit Apply to save your picks to YT Music in the cloud, or ⟳ Refresh to run a fresh scan. Export downloads the picks file if you'd rather apply manually."}
          {skippedCount > 0 && <span className="text-faint"> · {skippedCount} skipped this session</span>}
          {!local && skippedCount > 0 && savedPicks.length === 0 && (
            <button
              onClick={applyToCloud}
              disabled={working}
              title="Record these skips in the cloud so they never come back"
              className="ml-2 text-secondary underline hover:text-white disabled:opacity-40"
            >
              Apply skips
            </button>
          )}
        </div>
      )}

      {lane === "labels" && (
        <div className="max-w-2xl mx-auto">
          <RadarLabels />
        </div>
      )}

      {/* Content */}
      <div className={`max-w-2xl mx-auto ${lane === "labels" ? "hidden" : ""}`}>
        {loading && (
          <div className="flex items-center justify-center py-20">
            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
          </div>
        )}

        {error && (
          <div className="px-5 py-12 text-center">
            <p className="text-muted text-xs uppercase tracking-widest">{error}</p>
            <p className="text-muted text-[10px] uppercase tracking-wider mt-3">Run: python -m radar release</p>
          </div>
        )}

        {data && !loading && (
          <>
            {/* Queued to save this session */}
            {savedPicks.length > 0 && (
              <div>
                <div className="px-5 py-2 border-b border-border bg-background flex items-center justify-between gap-3">
                  <span className="text-[10px] text-green-500 uppercase tracking-wider font-semibold">
                    Queued to save ({savedPicks.length})
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      onClick={applyToCloud}
                      disabled={working}
                      title="Save these to YT Music in the cloud (dispatch triage-apply)"
                      className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-green-600 hover:bg-green-500 text-white rounded-sm transition-colors disabled:opacity-40"
                    >
                      ✓ Apply
                    </button>
                    <button
                      onClick={() => exportPicks(alerts, picks)}
                      className="text-[10px] text-muted uppercase tracking-wider hover:text-white transition-colors"
                    >
                      Export ↓
                    </button>
                  </div>
                </div>
                {savedPicks.map((alert) => (
                  <div key={alert.id} className="px-5 py-3 border-b border-border-subtle flex items-center gap-3">
                    <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-secondary truncate">{alert.title}</div>
                      <div className="text-[10px] text-muted truncate">{alert.artist}</div>
                    </div>
                    <span className="text-[10px] text-muted tabular-nums font-mono">{alert.year}</span>
                    <button
                      onClick={() => unmark(alert.browseId)}
                      className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-surface hover:bg-surface-alt text-muted hover:text-white transition-colors"
                    >
                      Undo
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* New releases needing triage */}
            {pending.length > 0 && (
              <div>
                <div className="px-5 py-2 border-b border-border bg-background">
                  <span className="text-[10px] text-red-500 uppercase tracking-wider font-semibold">
                    {budget ? `Top ${top.length} in your lanes` : `New Releases (${pending.length})`}
                  </span>
                  {top.length > 0 && (
                    <button onClick={() => setShowAll(!showAll)}
                      className="ml-3 text-[10px] text-muted uppercase tracking-wider hover:text-white transition-colors">
                      {showAll ? `Top ${top.length} only` : `Show all ${pending.length}`}
                    </button>
                  )}
                </div>
                {listed.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    alert={alert}
                    lane={laneOf(alert)}
                    busy={busy.has(alert.id)}
                    onSave={() => act(alert.id, alert.browseId, "saved")}
                    onDismiss={() => act(alert.id, alert.browseId, "skipped")}
                  />
                ))}
              </div>
            )}

            {/* Empty state */}
            {pending.length === 0 && savedPicks.length === 0 && (
              <div className="px-5 py-20 text-center">
                <p className="text-muted text-xs uppercase tracking-widest">No new releases</p>
                <p className="text-muted text-[10px] uppercase tracking-wider mt-2">All caught up</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// Verification verdict from `radar verify` (Deezer catalog cross-check).
// Three states, deliberately asymmetric: a positive match is a strong confirm,
// a miss is only a weak signal (new releases lag the catalog), so "unconfirmed"
// is styled neutral — never as a warning.
function VerifyBadge({ alert }: { alert: Alert }) {
  const v = alert.verify;
  if (!v) return null;

  const config: Record<string, { label: string; cls: string; title: string }> = {
    verified: {
      label: "✓ real",
      cls: "text-green-500 border-green-900/60",
      title: "Confirmed as a real release by this artist on Deezer",
    },
    unconfirmed: {
      label: "· new?",
      cls: "text-muted border-border-strong",
      title: "Clean title but not in Deezer's catalog for this artist — usually just too new to be indexed, not a red flag",
    },
    noise: {
      label: "⚠ skip",
      cls: "text-amber-500 border-amber-900/60",
      title: "Looks like a soundtrack / deluxe / live / compilation — probably skip per original-releases-only",
    },
  };
  const c = config[v];
  if (!c) return null;

  return (
    <span
      title={c.title}
      className={`px-1.5 py-0.5 text-[10px] uppercase tracking-wider border rounded-sm tabular-nums shrink-0 ${c.cls}`}
    >
      {c.label}
    </span>
  );
}

function AlertRow({
  alert,
  busy,
  lane,
  onSave,
  onDismiss,
}: {
  alert: Alert;
  busy: boolean;
  lane?: string;
  onSave: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="px-5 py-3 border-b border-border-subtle hover:bg-background flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 group transition-colors">
      <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
      {/* phones: title + artist get the full first line, the actions wrap below */}
      <div className="min-w-0 flex-[1_1_calc(100%-1.5rem)] sm:flex-1">
        <div className="text-xs text-secondary group-hover:text-white transition-colors truncate">{alert.title}</div>
        <div className="text-[10px] text-muted truncate">
          {alert.artist}
          {alert.type === "album" ? "" : ` · ${alert.type}`}
          {lane && <span className="text-faint"> · {lane}</span>}
        </div>
      </div>
      <VerifyBadge alert={alert} />
      {alert.browseId && (
        <a
          href={`https://music.youtube.com/browse/${alert.browseId}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title="Open album in YouTube Music (new tab)"
          className="px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted hover:text-white border border-border-strong hover:border-red-500 rounded-sm shrink-0 transition-colors"
        >
          ▶ listen
        </a>
      )}
      <span className="text-[10px] text-muted tabular-nums font-mono shrink-0">{alert.year}</span>
      {busy ? (
        <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse shrink-0" />
      ) : (
        <div className="flex gap-1 shrink-0">
          <button
            onClick={onSave}
            className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-surface hover:bg-green-600 hover:text-white text-muted transition-colors"
          >
            Save
          </button>
          <button
            onClick={onDismiss}
            className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-surface hover:bg-surface-alt text-muted hover:text-white transition-colors"
          >
            Skip
          </button>
        </div>
      )}
    </div>
  );
}
