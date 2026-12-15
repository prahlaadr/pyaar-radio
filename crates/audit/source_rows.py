"""Build the audit's input rows straight from Crate Maker (no hand-made workbook).

For every standard crate toggle on the Crate Maker page, read its Inspo CSV, and keep
the rows with no clear counterpart in the crate's live playlist (membership.csv from
export_membership.py): neither the version-preserving title/artist key nor the
pipeline's cached video ID is already there. Writes rows.csv
(crate, title, artist, source), which stage_candidates.py stages.

Special builds are skipped: Ilaiyaraaja (own-songs library), Afro genre (7-CSV
union), Trivia Night (not a [sync] crate). Crates whose playlist read was
incomplete are written with source "INCOMPLETE READ" so staging parks them.

    NOTION_API_TOKEN=... python crates/audit/source_rows.py
"""
import csv, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
CRATES = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, CRATES)
from matching import key, slug  # noqa: E402
import build_from_page as bp  # noqa: E402

SKIP = {"ilaiyaraaja", "afro genre", "trivia night", "master index"}
CACHE = json.load(open(os.path.join(CRATES, "resolve_cache.json")))
chans = json.load(open(os.path.join(os.path.dirname(CRATES), "public", "data", "channels.json")))["channels"]


def channel_for(name):
    n = slug(bp.ALIAS.get(name, name))
    for c in chans:
        if c.get("source") == "crate-maker" and (slug(c["name"]) == n or slug(c["id"].replace("-", " ")) == n):
            return c["id"]
    return None


meta = {}
for m in json.load(open(os.path.join(HERE, "playlists.json"))):
    meta.setdefault(m["crate"], True)
    meta[m["crate"]] &= bool(m.get("complete"))
ids, keys = {}, {}
for r in csv.DictReader(open(os.path.join(HERE, "membership.csv"), encoding="utf-8")):
    ids.setdefault(r["crate"], set()).add(r["video_id"])
    keys.setdefault(r["crate"], set()).add(key(r["title"], r["artists"]))

out = csv.writer(open(os.path.join(HERE, "rows.csv"), "w", newline="", encoding="utf-8"))
out.writerow(["crate", "title", "artist", "source"])
total = kept = 0
for b in bp.children(bp.PAGE):
    if b["type"] != "toggle":
        continue
    name = bp.ttext(b).split(" - ")[0].strip()
    if name.lower() in SKIP or re.match(r"^(dec|nov|oct)\s+\d", name.lower()) or not name[:1].isalnum():
        continue
    cid = channel_for(name)
    rows = bp.inspo_rows(b["id"]) if cid else None
    if not cid or rows is None:
        continue
    for r in rows:
        T, A = (r.get("Title") or "").strip(), (r.get("Artist") or "").strip()
        if not T or r.get("Category", "Inspo") not in ("", "Inspo"):
            continue
        total += 1
        cached = CACHE.get(" ".join(re.sub(r"[^a-z0-9 ]", " ", A.lower()).split()) + "|"
                           + " ".join(re.sub(r"[^a-z0-9 ]", " ", T.lower()).split()))
        if key(T, A) in keys.get(cid, set()) or (cached and cached in ids.get(cid, set())):
            continue
        kept += 1
        src = r.get("Source") or r.get("Evidence") or ""
        out.writerow([cid, T, A, src if meta.get(cid, False) else "INCOMPLETE READ"])
    print(f"{name} -> {cid}: {len(rows)} rows", flush=True)
print(f"{total} Inspo rows; {kept} with no clear counterpart -> rows.csv", flush=True)
