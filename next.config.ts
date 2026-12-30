import type { NextConfig } from "next";
import { createHash } from "crypto";
import { existsSync, readFileSync } from "fs";

// Version tags for the two big downloads, so they can be cached for a year and still change
// on deploy: the DuckDB engine changes only with its package version, the masterlist with
// its content. The app requests them as "?v=<tag>" (src/lib/duckdb.ts).
const DUCKDB_V: string = JSON.parse(readFileSync("./node_modules/@duckdb/duckdb-wasm/package.json", "utf8")).version;
const PARQUET = "./public/data/masterlist.parquet";
const DATA_V = existsSync(PARQUET)
  ? createHash("md5").update(readFileSync(PARQUET)).digest("hex").slice(0, 12)
  : String(Date.now());
const FOREVER = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];
const FOREVER_PRIVATE = [{ key: "Cache-Control", value: "private, max-age=31536000, immutable" }];   // needs a login, so no shared cache may keep it

// Playlist files visitors may read (src/lib/access.ts); written by scripts/build-public-playlists.ts
const PUBLIC_PLAYLIST_IDS: string = JSON.parse(readFileSync("./public/data/public-playlists.json", "utf8"))
  .playlists.map((p: { playlistId: string }) => p.playlistId).join(",");

const nextConfig: NextConfig = {
  devIndicators: false,
  env: {
    NEXT_PUBLIC_DUCKDB_V: DUCKDB_V,
    NEXT_PUBLIC_DATA_V: DATA_V,
    PUBLIC_PLAYLIST_IDS,
  },
  async redirects() {
    // the Downtempo page became a channel (Dec 26, 2026)
    return [{ source: "/downtempo", destination: "/?tab=channels#ch=downtempo", permanent: false }];
  },
  async headers() {
    // not in dev: the files there are rebuilt in place under the same tag
    if (process.env.NODE_ENV !== "production") return [];
    return [
      { source: "/:file(duckdb-.*)", headers: FOREVER },
      // only for the logged-in owner: on a visitor's 401 it would make the browser remember the refusal
      { source: "/data/masterlist.parquet", has: [{ type: "cookie", key: "pyaar-view", value: "owner" }], headers: FOREVER_PRIVATE },
    ];
  },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        crypto: false,
      };
    }
    return config;
  },
};

export default nextConfig;
