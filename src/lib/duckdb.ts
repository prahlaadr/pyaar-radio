import type * as duckdb from "@duckdb/duckdb-wasm";

let db: duckdb.AsyncDuckDB | null = null;
let conn: duckdb.AsyncDuckDBConnection | null = null;
// Nothing here runs until the first query (or warmMasterlist()): the engine and the library
// are by far the biggest downloads on the site, and Channels, NTS, SoundCloud, TV and Liked
// work without them. The artist grid reads artists.json instead (src/lib/artist-filter.ts).
//
// Two-phase init: artists.csv first (the grid's fallback, see `queryArtists()`), then the
// masterlist (plus tamil/ilaiyaraaja). Any query that touches those tables must await
// `masterlistPromise` (see `query()` / `ensureMasterlist()`).
let artistsPromise: Promise<void> | null = null;
let masterlistPromise: Promise<void> | null = null;

// Phase 1 — instantiate DuckDB and load only artists.csv (44 KB). Unblocks the
// browse grid without waiting on the masterlist.
async function initArtists() {
  const duckdb = await import("@duckdb/duckdb-wasm");
  // Local WASM files copied by scripts/copy-data.sh. "?v=" is the DuckDB package version:
  // next.config.ts serves these with a one-year cache, and the tag changes on upgrade.
  const v = `?v=${process.env.NEXT_PUBLIC_DUCKDB_V}`;
  const MANUAL_BUNDLES: duckdb.DuckDBBundles = {
    mvp: {
      mainModule: `/duckdb-mvp.wasm${v}`,
      mainWorker: `/duckdb-browser-mvp.worker.js${v}`,
    },
    eh: {
      mainModule: `/duckdb-eh.wasm${v}`,
      mainWorker: `/duckdb-browser-eh.worker.js${v}`,
    },
  };

  const bundle = await duckdb.selectBundle(MANUAL_BUNDLES);
  const worker = new Worker(bundle.mainWorker!);
  const logger = new duckdb.ConsoleLogger();
  db = new duckdb.AsyncDuckDB(logger, worker);
  // A worker script that fails to download only fires "error"; without this, instantiate()
  // would wait forever instead of failing and being retried.
  const workerFailed = new Promise<never>((_, reject) => {
    worker.addEventListener("error", () => reject(new Error("the DuckDB worker did not load")), { once: true });
  });
  await Promise.race([db.instantiate(bundle.mainModule, bundle.pthreadWorker), workerFailed]);

  const artistsResp = await fetch("/data/artists.csv");
  const artistsBufRaw = new Uint8Array(await artistsResp.arrayBuffer());
  // Normalize line endings to \n — mixed \r\n and \n breaks DuckDB's strict parser
  const artistsBuf = artistsBufRaw.filter((b) => b !== 0x0d);
  await db.registerFileBuffer("artists.csv", artistsBuf);

  conn = await db.connect();

  await conn.query(`
    -- SELECT * so any new artists.csv column is automatically available (no schema
    -- edit needed here — a forgotten column otherwise causes a silent Binder Error).
    -- REPLACE only casts BPM to INT and null-coalesces text columns to ''.
    CREATE TABLE artists AS
    SELECT * REPLACE (
      TRY_CAST(bpm_low AS INT) AS bpm_low,
      TRY_CAST(bpm_high AS INT) AS bpm_high,
      COALESCE(pillar, '') AS pillar,
      COALESCE(pillar_v2, '') AS pillar_v2,
      COALESCE(zone, '') AS zone,
      COALESCE(desi_bool, '') AS desi_bool
    )
    FROM read_csv('artists.csv', delim=',', header=true, all_varchar=true, strict_mode=false, null_padding=true)
  `);
}

// Phase 2 — load the masterlist (+ tamil/ilaiyaraaja) in the background. Requires
// phase 1 to have created `conn`.
async function initMasterlist() {
  await artistsPromise;
  const c = conn!;

  // Parquet (columnar, typed, ZSTD) parses ~5-10x faster than the 9.7 MB CSV.
  // Built at prebuild time by scripts/build-parquet.mjs (see copy-data.sh). Fall
  // back to the CSV if the parquet is missing so a build glitch can't blank the app.
  let masterlistFrom: string;
  // "?v=" is a hash of the file (next.config.ts): cached for a year, new tag on every data change.
  const pqResp = await fetch(`/data/masterlist.parquet?v=${process.env.NEXT_PUBLIC_DATA_V}`).catch(() => null);
  if (pqResp?.ok) {
    await db!.registerFileBuffer("masterlist.parquet", new Uint8Array(await pqResp.arrayBuffer()));
    masterlistFrom = `read_parquet('masterlist.parquet')`;
  } else {
    const csvResp = await fetch("/data/masterlist.csv");
    await db!.registerFileBuffer("masterlist.csv", new Uint8Array(await csvResp.arrayBuffer()));
    masterlistFrom = `read_csv('masterlist.csv', delim=',', quote='"', escape='"', header=true, all_varchar=true, strict_mode=false, null_padding=true)`;
  }

  // Tamil CSV — non-blocking so failures don't break the main app
  try {
    const tamilResp = await fetch("/data/tamil.csv");
    if (tamilResp.ok) {
      const tamilBuf = new Uint8Array(await tamilResp.arrayBuffer());
      await db!.registerFileBuffer("tamil.csv", tamilBuf);
    }
  } catch {
    console.warn("Failed to fetch tamil.csv");
  }

  // Ilaiyaraaja CSV — non-blocking
  try {
    const irResp = await fetch("/data/ilaiyaraaja.csv");
    if (irResp.ok) {
      const irBuf = new Uint8Array(await irResp.arrayBuffer());
      await db!.registerFileBuffer("ilaiyaraaja.csv", irBuf);
    }
  } catch {
    console.warn("Failed to fetch ilaiyaraaja.csv");
  }

  // Compute the lowercase-artist match column in the same pass as the load
  // (one scan, vs a separate ALTER + full-table UPDATE rewrite).
  await c.query(`
    CREATE TABLE masterlist AS
    SELECT *, ';' || LOWER("Artist Name(s)") || ';' AS _artists_lower
    FROM ${masterlistFrom}
  `);
  // Ensure Bandcamp ID column exists (may be missing from CSV)
  try {
    await c.query(`ALTER TABLE masterlist ADD COLUMN "Bandcamp ID" VARCHAR DEFAULT ''`);
  } catch { /* column already exists */ }
  // Ensure Liked Position column exists (added 2026-04 for ♥ Liked recency sort).
  // Empty until next sync runs and backfills.
  try {
    await c.query(`ALTER TABLE masterlist ADD COLUMN "Liked Position" VARCHAR DEFAULT ''`);
  } catch { /* column already exists */ }
  // Spotify-export hydration columns (added 2026-04-27). First Liked At is the
  // true date-liked timestamp (beats Liked Position which has YT Music's API
  // alphabetical-bulk quirk for older tracks). Audio features power DJ-style
  // sort modes (Energy / Valence / Danceability).
  for (const col of [
    "First Liked At", "Danceability", "Energy", "Loudness", "Mode",
    "Speechiness", "Acousticness", "Liveness", "Valence", "Time Signature",
    "Spotify URI",
    "Track No",   // album position, added by scripts/build-parquet.mjs (absent on the CSV fallback)
  ]) {
    try {
      await c.query(`ALTER TABLE masterlist ADD COLUMN "${col}" VARCHAR DEFAULT ''`);
    } catch { /* column already exists */ }
  }
  try {
    // Explicit params instead of read_csv_auto — auto-sniffing fails on CSVs with
    // embedded escaped quotes ("foo ""bar"" baz") on DuckDB WASM.
    await c.query(`
      CREATE TABLE tamil AS SELECT * FROM read_csv('tamil.csv', delim=',', quote='"', escape='"', header=true, all_varchar=true, strict_mode=false, null_padding=true)
    `);
  } catch (e) {
    console.warn("Failed to load tamil.csv:", e);
    await c.query(`CREATE TABLE tamil (
      "Track Name" VARCHAR, "Artist" VARCHAR, "Album" VARCHAR,
      "Tempo" VARCHAR, "Duration" VARCHAR, "Video ID" VARCHAR
    )`);
  }
  try {
    await c.query(`
      CREATE TABLE ilaiyaraaja AS SELECT * FROM read_csv('ilaiyaraaja.csv', delim=',', quote='"', escape='"', header=true, all_varchar=true, strict_mode=false, null_padding=true)
    `);
  } catch (e) {
    console.warn("Failed to load ilaiyaraaja.csv:", e);
    await c.query(`CREATE TABLE ilaiyaraaja (
      "Track Name" VARCHAR, "Film" VARCHAR, "Video ID" VARCHAR
    )`);
  }
}

// True once the masterlist table can be queried. Until then the page can still show the
// artist grid (artists.json) and start the radio (radio-seed.json), both written at build
// time by scripts/build-parquet.mjs.
let masterlistReady = false;
export function isMasterlistReady(): boolean {
  return masterlistReady;
}

function start() {
  if (artistsPromise) return;
  artistsPromise = initArtists();
  masterlistPromise = artistsPromise.then(initMasterlist).then(() => { masterlistReady = true; });
  // A failed load (connection dropped) must not stick: forget it, so the next query tries again.
  masterlistPromise.catch(() => {
    db?.terminate().catch(() => {});
    db = conn = artistsPromise = masterlistPromise = null;
  });
}

// Start loading the library without waiting for it, when a query is likely soon.
export function warmMasterlist(): void {
  start();
}

// Resolves once artists.csv is loaded (phase 1). The masterlist (phase 2) follows in the
// background.
export async function getConnection(): Promise<duckdb.AsyncDuckDBConnection> {
  start();
  await artistsPromise;
  return conn!;
}

// Resolves once the masterlist/tamil/ilaiyaraaja tables exist (phase 2). Any query
// that reads those tables must go through this (or through `query()`, which does).
export async function ensureMasterlist(): Promise<duckdb.AsyncDuckDBConnection> {
  start();
  await masterlistPromise;
  return conn!;
}

// Full-fidelity query — waits for the masterlist so any table is safe to reference.
// This is the safe default for every track-level query.
export async function query<T = Record<string, unknown>>(
  sql: string
): Promise<T[]> {
  const c = await ensureMasterlist();
  const result = await c.query(sql);
  return result.toArray().map((row) => row.toJSON() as T);
}

// Artists-only query, waits only for phase 1. The browse grid uses it when artists.json is
// missing. Never reference masterlist/tamil/ilaiyaraaja here.
export async function queryArtists<T = Record<string, unknown>>(
  sql: string
): Promise<T[]> {
  const c = await getConnection();
  const result = await c.query(sql);
  return result.toArray().map((row) => row.toJSON() as T);
}

export async function fetchSetlistManifest(): Promise<
  { id: string; name: string; file: string; trackCount: number }[]
> {
  try {
    const resp = await fetch("/data/setlists.json");
    if (!resp.ok) return [];
    return await resp.json();
  } catch {
    return [];
  }
}

export async function fetchSetlistCSV(
  file: string
): Promise<{ track: string; artist: string; bpm: string; key: string; duration: string }[]> {
  const resp = await fetch(`/data/${file}`);
  if (!resp.ok) throw new Error(`Failed to fetch ${file}`);
  const text = await resp.text();
  const lines = text.trim().split("\n");
  if (lines.length < 2) return [];

  // Skip header row, parse CSV
  const results: { track: string; artist: string; bpm: string; key: string; duration: string }[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i]);
    // Position,Track Name,Artist,BPM,Key,Duration
    if (cols.length >= 3) {
      results.push({
        track: cols[1] || "",
        artist: cols[2] || "",
        bpm: cols[3] || "",
        key: cols[4] || "",
        duration: cols[5] || "",
      });
    }
  }
  return results;
}

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}
