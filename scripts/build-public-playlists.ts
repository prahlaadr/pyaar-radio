// Build step: public/data/public-playlists.json, the playlist index visitors get instead of
// playlists/_index.json (which names every playlist). It lists the playlists behind the
// channels, plus the newest monthly one, which the terminal app plays as "this month".
// src/middleware.ts serves it, and next.config.ts reads which playlist files are public from
// it. Build output (gitignored).
import { readFileSync, writeFileSync } from "fs";
import { parseArchiveDate } from "../src/lib/playlists";

const OUT = "./public/data/public-playlists.json";
type Entry = { playlistId: string; title: string; trackCount: number };
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));

const index = read("./public/playlists/_index.json");
const all: Entry[] = index.playlists;
const channels: { playlistId?: string; parts?: string[] }[] = read("./public/data/channels.json").channels;
const ids = new Set(channels.flatMap((c) => [c.playlistId, ...(c.parts || [])]));

// same pick as load_channels() in cli/pyaar-channels
const monthKey = (p: Entry) => { const d = parseArchiveDate(p.title); return d ? d.year * 100 + d.month : 0; };
const newest = all.reduce((best, p) => (monthKey(p) > monthKey(best) ? p : best), all[0]);
if (newest && monthKey(newest)) ids.add(newest.playlistId);

const playlists = all.filter((p) => ids.has(p.playlistId));
if (!playlists.length) throw new Error("no channel playlists found: visitors would get no channels");
writeFileSync(OUT, JSON.stringify({
  account: index.account,
  playlistCount: playlists.length,
  totalTracks: playlists.reduce((n, p) => n + p.trackCount, 0),
  syncedAt: index.syncedAt,
  playlists,
}));
console.log(`build-public-playlists: ${playlists.length} of ${all.length} playlists are public`);
