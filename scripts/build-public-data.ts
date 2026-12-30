// Build step for what visitors may see. Both files are build output (gitignored).
//
// public/data/public-playlists.json: the playlist index visitors get instead of
// playlists/_index.json, which names every playlist. It lists the playlists behind the
// channels and the monthly ones ("Dec 26", "Mirch 23"); the rest stay private.
// src/middleware.ts serves it, and next.config.ts reads which playlist files are public from it.
//
// public/data/tamil-channel.json: the songs of the /tamil page as a channel.
import { readFileSync, writeFileSync } from "fs";
import { parseArchiveDate } from "../src/lib/playlists";
import { parseCsv } from "./parse-csv.mjs";

type Entry = { playlistId: string; title: string; trackCount: number };
const read = (f: string) => readFileSync(f, "utf8");

const index = JSON.parse(read("./public/playlists/_index.json"));
const all: Entry[] = index.playlists;
const channels: { playlistId?: string; parts?: string[] }[] = JSON.parse(read("./public/data/channels.json")).channels;
const ids = new Set(channels.flatMap((c) => [c.playlistId, ...(c.parts || [])]));
const playlists = all.filter((p) => ids.has(p.playlistId) || parseArchiveDate(p.title));
if (!playlists.length) throw new Error("no channel playlists found: visitors would get no channels");
writeFileSync("./public/data/public-playlists.json", JSON.stringify({
  account: index.account,
  playlistCount: playlists.length,
  totalTracks: playlists.reduce((n, p) => n + p.trackCount, 0),
  syncedAt: index.syncedAt,
  playlists,
}));
console.log(`build-public-data: ${playlists.length} of ${all.length} playlists are public`);

const [header, ...rows] = parseCsv(read("./public/data/tamil.csv")) as string[][];
const col = (name: string) => {
  const i = header.indexOf(name);
  if (i < 0) throw new Error(`tamil.csv has no ${name} column`);
  return i;
};
const [title, artist, album, duration, videoId] = ["Track Name", "Artist", "Album", "Duration", "Video ID"].map(col);
const tracks = rows.filter((r) => r[videoId]).map((r) => ({
  title: r[title], artist: r[artist].split(",").join(", "), album: r[album], videoId: r[videoId], duration: r[duration],
}));
writeFileSync("./public/data/tamil-channel.json", JSON.stringify({ tracks }));
console.log(`build-public-data: ${tracks.length} songs in the Tamil channel`);
