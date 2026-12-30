// Build step: public/data/liked-ids.json, the Video IDs in liked.csv and nothing else.
// The Channels tab only needs to know which songs are already liked, so it reads this
// instead of the whole liked.csv. Build output (gitignored); liked.csv is not changed.
import { readFileSync, writeFileSync } from "fs";
import { parseCsv } from "./parse-csv.mjs";

const SRC = "./public/data/liked.csv";
const OUT = "./public/data/liked-ids.json";

const rows = parseCsv(readFileSync(SRC, "utf8"));
const col = rows[0]?.indexOf("Video ID") ?? -1;
if (col < 0) throw new Error("liked.csv has no Video ID column");
const ids = [...new Set(rows.slice(1).map((r) => r[col]).filter(Boolean))];
writeFileSync(OUT, JSON.stringify(ids));
console.log(`build-liked-ids: ${ids.length} liked songs`);
