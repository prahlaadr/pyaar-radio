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
import { readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from "fs";

const DIST = "./node_modules/@duckdb/duckdb-wasm/dist";
const CSV = "./public/data/masterlist.csv";
const OUT = "./public/data/masterlist.parquet";

if (!existsSync(CSV)) {
  console.error(`build-parquet: ${CSV} not found`);
  process.exit(1);
}

// Under Bun/Node, DuckDB writes COPY output to real files in the working directory
// (tmp_masterlist.parquet, renamed to masterlist.parquet), and a masterlist.parquet left
// there by an earlier build is NOT replaced: the build then ships that stale copy. Clear
// both before and after. (Vercel builds start clean, so this only bit local builds.)
const scratch = () => { for (const f of ["./masterlist.parquet", "./tmp_masterlist.parquet"]) rmSync(f, { force: true }); };
scratch();

const worker = new Worker(`${DIST}/duckdb-node-eh.worker.cjs`);
const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
await db.instantiate(`${DIST}/duckdb-eh.wasm`);
const conn = await db.connect();

const rows = (r) => r.toArray().map((x) => x.toJSON());

// artists.json = the unfiltered artist grid, same SQL and order the app uses. The page reads
// and filters this instead of starting DuckDB (src/lib/artist-filter.ts). Written first, so a
// failed parquet build does not take it down too. Build output (gitignored), like the parquet
// and radio-seed.json below.
rmSync("./public/data/artists.json", { force: true });
try {
  // strip \r like src/lib/duckdb.ts does (mixed line endings break the strict parser)
  await db.registerFileBuffer("artists.csv", new Uint8Array(readFileSync("./public/data/artists.csv")).filter((b) => b !== 0x0d));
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
  // Keep in step with buildArtistQuery() in src/lib/queries.ts (no filters)
  const artists = rows(await conn.query(`
    SELECT * FROM artists
    ORDER BY CASE COALESCE(NULLIF(pillar_v2, ''), pillar)
      WHEN 'Soullaad' THEN 1 WHEN 'Hypelaad' THEN 2 WHEN 'Perclaad' THEN 3
      WHEN 'Rowdylaad' THEN 4 WHEN 'Crowdlaad' THEN 5 WHEN 'Traplaad' THEN 6 ELSE 9 END, artist
  `));
  writeFileSync("./public/data/artists.json", JSON.stringify(artists));
  console.log(`build-parquet: artists.json ${artists.length} artists`);
} catch (e) {
  console.warn("build-parquet: artists.json failed (the grid falls back to DuckDB):", e?.message || e);
}

await db.registerFileBuffer("masterlist.csv", new Uint8Array(readFileSync(CSV)));

// all_varchar keeps every column a string (the app TRY_CASTs numbers itself), so
// the parquet schema matches what read_csv produced. Preserve all columns as-is.
// Bandcamp track IDs live in their own file (scripts/resolve_bandcamp_ids.py), keyed by
// lowercased "track:::artists", and become the "Bandcamp ID" column here. The row number
// keeps the CSV's row order through the join.
const BC = "./public/data/bandcamp-ids.json";
const bcIds = existsSync(BC) ? JSON.parse(readFileSync(BC, "utf8")) : {};
const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
const bcCsv = "k,id\n" + Object.entries(bcIds).map(([k, v]) => `${q(k)},${q(v.id)}`).join("\n") + "\n";
await db.registerFileBuffer("bandcamp.csv", new TextEncoder().encode(bcCsv));

// Track numbers. The masterlist has no album position, so albums used to list A to Z. The
// saved-album files (albums/*.json) hold each album's songs in order: number them here and
// add a "Track No" column, matched on album + Video ID, or album + song title when the
// library row is a different upload of the same song. First album file wins on duplicates.
const byVid = new Map(), byTitle = new Map();
if (existsSync("./albums")) {
  for (const f of readdirSync("./albums")) {
    if (!f.endsWith(".json") || f.startsWith("_")) continue;
    let al;
    try { al = JSON.parse(readFileSync(`./albums/${f}`, "utf8")); } catch { continue; }
    const album = String(al.title || "").trim().toLowerCase();
    (al.tracks || []).forEach((t, i) => {
      const kv = `${album}\u0001${t.videoId || ""}`, kt = `${album}\u0001${String(t.title || "").trim().toLowerCase()}`;
      if (t.videoId && !byVid.has(kv)) byVid.set(kv, i + 1);
      if (t.title && !byTitle.has(kt)) byTitle.set(kt, i + 1);
    });
  }
}
const numCsv = (m) => "album,k,n\n" + [...m].map(([k, n]) => { const [a, x] = k.split("\u0001"); return `${q(a)},${q(x)},${n}`; }).join("\n") + "\n";
await db.registerFileBuffer("tn_vid.csv", new TextEncoder().encode(numCsv(byVid)));
await db.registerFileBuffer("tn_title.csv", new TextEncoder().encode(numCsv(byTitle)));
const tnCsv = (f) => `read_csv('${f}', delim=',', quote='"', escape='"', header=true, all_varchar=true)`;

await conn.query(`
  COPY (
    SELECT m.* EXCLUDE (rn), COALESCE(b.id, '') AS "Bandcamp ID", COALESCE(tv.n, tt.n, '') AS "Track No"
    FROM (
      SELECT *, row_number() OVER () AS rn
      FROM read_csv('masterlist.csv', delim=',', quote='"', escape='"',
        header=true, all_varchar=true, strict_mode=false, null_padding=true)
    ) m
    LEFT JOIN read_csv('bandcamp.csv', delim=',', quote='"', escape='"', header=true, all_varchar=true) b
      ON b.k = LOWER(TRIM(m."Track Name")) || ':::' || LOWER(TRIM(m."Artist Name(s)"))
    LEFT JOIN ${tnCsv("tn_vid.csv")} tv
      ON m."Video ID" <> '' AND tv.k = m."Video ID" AND tv.album = LOWER(TRIM(m."Album Name"))
    LEFT JOIN ${tnCsv("tn_title.csv")} tt
      ON tt.k = LOWER(TRIM(m."Track Name")) AND tt.album = LOWER(TRIM(m."Album Name"))
    ORDER BY m.rn
  ) TO 'masterlist.parquet' (FORMAT PARQUET, COMPRESSION ZSTD)
`);

const buf = await db.copyFileToBuffer("masterlist.parquet");
writeFileSync(OUT, buf);

const csvMB = (readFileSync(CSV).length / 1e6).toFixed(1);
const pqMB = (buf.length / 1e6).toFixed(1);
console.log(`build-parquet: masterlist.csv ${csvMB} MB → masterlist.parquet ${pqMB} MB`);

// radio-seed.json = 500 random playable songs by curated artists, for the first radio pick,
// so the radio starts while the library is still loading.
try {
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
  console.log(`build-parquet: radio-seed.json ${seed.length} songs`);
} catch (e) {
  console.warn("build-parquet: radio-seed.json failed (the radio waits for DuckDB):", e?.message || e);
}

await conn.close();
await db.terminate();
worker.terminate();
scratch();
