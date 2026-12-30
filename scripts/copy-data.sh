#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
OUT_DIR="$PROJECT_DIR/public/data"
DUCKDB_DIST="$PROJECT_DIR/node_modules/@duckdb/duckdb-wasm/dist"

# Data lives in public/data/ in the repo — no copy needed
if [ -f "$OUT_DIR/artists.csv" ]; then
  echo "Data files present in public/data/"
else
  echo "ERROR: No data files found in public/data/"
  exit 1
fi

# Build the masterlist Parquet (columnar → ~5-10x faster browser load than CSV).
# Regenerated on every build/dev so it stays fresh with the daily masterlist sync.
echo "Building masterlist.parquet..."
bun "$SCRIPT_DIR/build-parquet.mjs" || echo "WARN: parquet build failed — app will fall back to CSV"

# The liked songs' Video IDs only, for the Channels tab
rm -f "$OUT_DIR/liked-ids.json"
bun "$SCRIPT_DIR/build-liked-ids.mjs" || echo "WARN: liked-ids build failed: Channels will read liked.csv"

# Which playlists visitors may read, and the Tamil channel. No fallback: without it the channels would be empty for them
bun "$SCRIPT_DIR/build-public-data.ts"

# The terminal radio's installer and program, served to anyone at /cli/ (cli/README.md)
mkdir -p "$PROJECT_DIR/public/cli"
cp "$PROJECT_DIR/cli/install.sh" "$PROJECT_DIR/cli/pyaar-channels" "$PROJECT_DIR/public/cli/"

# Copy DuckDB WASM files
cp "$DUCKDB_DIST/duckdb-mvp.wasm" "$PROJECT_DIR/public/"
cp "$DUCKDB_DIST/duckdb-eh.wasm" "$PROJECT_DIR/public/"
cp "$DUCKDB_DIST/duckdb-browser-mvp.worker.js" "$PROJECT_DIR/public/"
cp "$DUCKDB_DIST/duckdb-browser-eh.worker.js" "$PROJECT_DIR/public/"

echo "Data + WASM files copied"
