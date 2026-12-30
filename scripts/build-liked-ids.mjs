// Build step: public/data/liked-ids.json, the Video IDs in liked.csv and nothing else.
// The Channels tab only needs to know which songs are already liked, so it reads this
// instead of the whole liked.csv. Build output (gitignored); liked.csv is not changed.
import { readFileSync, writeFileSync } from "fs";

const SRC = "./public/data/liked.csv";
const OUT = "./public/data/liked-ids.json";

const text = readFileSync(SRC, "utf8");
const rows = [];
let row = [], cell = "", quoted = false;
for (let i = 0; i < text.length; i++) {
  const c = text[i];
  if (quoted) {
    if (c !== '"') cell += c;
    else if (text[i + 1] === '"') { cell += '"'; i++; }
    else quoted = false;
  } else if (c === '"') quoted = true;
  else if (c === ",") { row.push(cell); cell = ""; }
  else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
  else if (c !== "\r") cell += c;
}
if (cell || row.length) { row.push(cell); rows.push(row); }

const col = rows[0]?.indexOf("Video ID") ?? -1;
if (col < 0) throw new Error("liked.csv has no Video ID column");
const ids = [...new Set(rows.slice(1).map((r) => r[col]).filter(Boolean))];
writeFileSync(OUT, JSON.stringify(ids));
console.log(`build-liked-ids: ${ids.length} liked songs`);
