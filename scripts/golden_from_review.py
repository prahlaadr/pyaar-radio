#!/usr/bin/env python3
"""Turn the owner's decisions in the Notion table "Crate Review: version check" into
matcher test cases (tests/matcher_golden.csv). Read-only on Notion.

  Decision "Add this version"   -> expect same               (the matcher was too strict)
  Decision "Not the same song"  -> expect different_version  (the matcher was right to park it)
Undecided rows are skipped; rows already in the file are not added twice.

    NOTION_API_TOKEN=... python scripts/golden_from_review.py          # show what would be added
    NOTION_API_TOKEN=... python scripts/golden_from_review.py --write
Then run python tests/test_matchers.py: any failure is a matcher rule to fix.
"""
import csv, json, os, sys, time, urllib.request

DB = "4377064b-e6c8-8186-abe3-ce8370e888cf"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GOLD = os.path.join(ROOT, "tests", "matcher_golden.csv")
H = {"Authorization": "Bearer " + os.environ["NOTION_API_TOKEN"], "Notion-Version": "2022-06-28", "Content-Type": "application/json"}
EXPECT = {"Add this version": "same", "Not the same song": "different_version"}


def text(p):
    t = p["type"]
    if t in ("title", "rich_text"): return "".join(x["plain_text"] for x in p[t]).strip()
    if t == "select": return (p["select"] or {}).get("name", "")
    return ""


def rows():
    out, cur = [], None
    while True:
        body = {"page_size": 100, **({"start_cursor": cur} if cur else {})}
        time.sleep(0.35)
        r = json.load(urllib.request.urlopen(urllib.request.Request(
            f"https://api.notion.com/v1/databases/{DB}/query", data=json.dumps(body).encode(), headers=H, method="POST")))
        out += r["results"]
        if not r.get("has_more"): return out
        cur = r["next_cursor"]


def main():
    with open(GOLD, encoding="utf-8", newline="") as f:
        have = {(r["query"], r["result_title"]) for r in csv.DictReader(f)}
    new = []
    for pg in rows():
        p = pg["properties"]
        exp = EXPECT.get(text(p["Decision"]))
        song, artist, closest = text(p["Song"]), text(p["Artist"]), text(p["Closest match"])
        if not exp or not (song and artist and closest): continue
        # "Closest match" is written as "Artist - Title" by crates/audit/stage_candidates.py
        c_artist, _, c_title = closest.partition(" - ")
        row = [f"{song} - {artist}", c_title or closest, c_artist if c_title else artist, exp, f"owner decision, crate {text(p['Crate'])}"]
        if (row[0], row[1]) not in have: new.append(row); have.add((row[0], row[1]))
    for r in new: print("  +", r)
    print(f"{len(new)} new case(s)" + ("" if "--write" in sys.argv else " (dry run, add --write)"))
    if new and "--write" in sys.argv:
        with open(GOLD, "a", encoding="utf-8", newline="") as f: csv.writer(f).writerows(new)


if __name__ == "__main__":
    main()
