// Build-time CSV → Parquet conversion for the masterlist.
//
// DuckDB parses a 9 MB CSV in the browser in ~1-3s (all_varchar, 84K rows), which
// gates every track list and the first genre pick. Parquet is columnar + typed +
// compressed, so the browser reads it in ~200-400ms. This runs in copy-data.sh
// (prebuild), so every deploy regenerates the parquet from the current CSV — it
// stays fresh with the daily sync without any CI change.
//
// Runs under Bun (bun.lock present → Vercel uses Bun) via duckdb-wasm's Node build.
import * as duckdb from "@duckdb/duckdb-wasm";
import Worker from "web-worker";
import { readFileSync, writeFileSync, existsSync } from "fs";

const DIST = "./node_modules/@duckdb/duckdb-wasm/dist";
const CSV = "./public/data/masterlist.csv";
const OUT = "./public/data/masterlist.parquet";

if (!existsSync(CSV)) {
  console.error(`build-parquet: ${CSV} not found`);
  process.exit(1);
}

const worker = new Worker(`${DIST}/duckdb-node-eh.worker.cjs`);
const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
await db.instantiate(`${DIST}/duckdb-eh.wasm`);
const conn = await db.connect();

await db.registerFileBuffer("masterlist.csv", new Uint8Array(readFileSync(CSV)));

// all_varchar keeps every column a string (the app TRY_CASTs numbers itself), so
// the parquet schema matches what read_csv produced. Preserve all columns as-is.
await conn.query(`
  COPY (
    SELECT * FROM read_csv('masterlist.csv', delim=',', quote='"', escape='"',
      header=true, all_varchar=true, strict_mode=false, null_padding=true)
  ) TO 'masterlist.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)
`);

const buf = await db.copyFileToBuffer("masterlist.parquet");
writeFileSync(OUT, buf);

const csvMB = (readFileSync(CSV).length / 1e6).toFixed(1);
const pqMB = (buf.length / 1e6).toFixed(1);
console.log(`build-parquet: masterlist.csv ${csvMB} MB → masterlist.parquet ${pqMB} MB`);

// --- First-paint helpers -------------------------------------------------------------
// The browser needs ~2 s to start DuckDB before it can run any query. These two small
// files let the page show the artist grid and start the radio without waiting for it:
//   artists.json    = the unfiltered artist grid, same SQL and order the app uses
//   radio-seed.json = 500 random playable songs by curated artists, for the first radio pick
// Both are build output (gitignored), regenerated with the parquet on every build.
try {
  const ARTISTS = "./public/data/artists.csv";
  // strip \r like src/lib/duckdb.ts does (mixed line endings break the strict parser)
  await db.registerFileBuffer("artists.csv", new Uint8Array(readFileSync(ARTISTS)).filter((b) => b !== 0x0d));
  await conn.query(`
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
  const rows = (r) => r.toArray().map((x) => x.toJSON());
  // Keep in step with buildArtistQuery() in src/lib/queries.ts (no filters)
  const artists = rows(await conn.query(`
    SELECT * FROM artists
    ORDER BY CASE COALESCE(NULLIF(pillar_v2, ''), pillar)
      WHEN 'Soullaad' THEN 1 WHEN 'Hypelaad' THEN 2 WHEN 'Perclaad' THEN 3
      WHEN 'Rowdylaad' THEN 4 WHEN 'Crowdlaad' THEN 5 WHEN 'Traplaad' THEN 6 ELSE 9 END, artist
  `));
  writeFileSync("./public/data/artists.json", JSON.stringify(artists));

  const seed = rows(await conn.query(`
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId
    FROM read_parquet('masterlist.parquet') m
    WHERE "Video ID" <> ''
      AND EXISTS (SELECT 1 FROM artists a
                  WHERE (';' || LOWER(m."Artist Name(s)") || ';') LIKE '%;' || LOWER(a.artist) || ';%')
    ORDER BY RANDOM() LIMIT 500
  `));
  writeFileSync("./public/data/radio-seed.json", JSON.stringify(seed));
  console.log(`build-parquet: artists.json ${artists.length} artists, radio-seed.json ${seed.length} songs`);
} catch (e) {
  console.warn("build-parquet: first-paint helpers failed (app falls back to DuckDB):", e?.message || e);
}

await conn.close();
await db.terminate();
worker.terminate();
