import type { ArtistFilters } from "./types";

// The artist grid without the database: artists.json (written at build time by
// scripts/build-parquet.mjs, already in the grid's order) filtered in plain JavaScript, so
// a visit only starts DuckDB when something needs the song library.

export type ArtistRow = {
  artist: string;
  aliases: string | null;
  channel: string;
  samay: string;
  desi: string;
  vibes: string;
  bpm_low: number;
  bpm_high: number;
  pillar: string | null;
  pillar_v2: string | null;
  zone: string | null;
  desi_bool: string | null;
};

let rowsPromise: Promise<ArtistRow[] | null> | null = null;

// null when the file is missing or unreadable: the caller then asks DuckDB instead.
export function loadArtistRows(): Promise<ArtistRow[] | null> {
  if (!rowsPromise) {
    rowsPromise = fetch("/data/artists.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((rows) => (Array.isArray(rows) && rows.length > 0 ? rows : null))
      .catch(() => null)
      .then((rows) => { if (!rows) rowsPromise = null; return rows; });
  }
  return rowsPromise;
}

// Keep in step with buildArtistQuery() in queries.ts, which is the fallback and must give
// the same artists. Comparisons with a missing BPM are false there, so they are here too.
export function filterArtistRows(rows: ArtistRow[], f: ArtistFilters): ArtistRow[] {
  const vibes = f.vibes.map((v) => v.toLowerCase());
  const pillars = (f.pillars || []).map((p) => p.toLowerCase());
  const min = f.bpmMin > 0 ? f.bpmMin : 0;
  const max = f.bpmMax < 300 ? f.bpmMax : 999;
  const ranges: [number, number][] = [[min, max]];
  if (f.halfTime) ranges.push([Math.round(min / 2), Math.round(max / 2)], [min * 2, max * 2]);

  return rows.filter((r) => {
    if (f.channels.length > 0 && !(f.channels as string[]).includes(r.channel)) return false;
    if (f.samay && !(r.samay || "").includes(f.samay)) return false;
    if (f.desi && !(r.desi_bool ? r.desi_bool === "true" : r.desi === "Desi")) return false;
    if (vibes.length > 0) {
      const has = (r.vibes || "").toLowerCase().split("|");
      if (!vibes.some((v) => has.includes(v))) return false;
    }
    if (pillars.length > 0) {
      const has = (r.pillar_v2 || r.pillar || "").toLowerCase();
      if (!pillars.some((p) => has.includes(p))) return false;
    }
    if (f.bpmMin > 0 || f.bpmMax < 300) {
      const lo = r.bpm_low, hi = r.bpm_high;
      if (f.halfTime) {
        if (lo == null || hi == null || !ranges.some(([a, b]) => hi >= a && lo <= b)) return false;
      } else {
        if (f.bpmMin > 0 && (hi == null || hi < min)) return false;
        if (f.bpmMax < 300 && (lo == null || lo > max)) return false;
      }
    }
    return true;
  });
}
