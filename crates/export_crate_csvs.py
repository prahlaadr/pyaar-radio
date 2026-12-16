#!/usr/bin/env python3
"""Copy every crate's CSVs off the Crate Maker page into a folder (a private data repo),
so the evidence behind each crate is versioned outside Notion. Read-only on Notion.

Notion keeps one file block per crate list and merge_inbox.py replaces it on every merge,
so the page itself has no history. This writes:

    <out>/<crate-slug>/their-songs.csv
    <out>/<crate-slug>/inspo.csv
    <out>/index.json      crate, list, rows, file name, exported date

    NOTION_API_TOKEN=... python crates/export_crate_csvs.py --out ~/Projects/01-web-apps/pyaar-crate-data
Held show toggles and non-crate toggles are skipped. Commit the folder after each run.
"""
import csv, io, json, os, re, sys, urllib.request
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import merge_inbox as mi   # children(), text(), find_file(), HOLD, PAGE


def main():
    out = os.path.expanduser(sys.argv[sys.argv.index("--out") + 1])
    os.makedirs(out, exist_ok=True)
    index = []
    for tog in mi.children(mi.PAGE):
        if tog["type"] != "toggle": continue
        name = mi.crate_name(mi.text(tog))
        if name.lower() in mi.HOLD: continue
        subs = [k for k in mi.children(tog["id"]) if k["type"] == "toggle"]
        for sub in subs:
            label = mi.text(sub).lower()
            kind = "their-songs" if label.startswith("their songs") else "inspo" if label.startswith("inspo") else None
            if not kind: continue
            _, url, fname = mi.find_file(sub)
            if not url or not (fname or "").lower().endswith(".csv"): continue
            data = urllib.request.urlopen(url).read().decode("utf-8", "replace")
            slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
            os.makedirs(os.path.join(out, slug), exist_ok=True)
            with open(os.path.join(out, slug, f"{kind}.csv"), "w", encoding="utf-8", newline="") as f: f.write(data)
            n = max(0, sum(1 for _ in csv.reader(io.StringIO(data))) - 1)
            index.append({"crate": name, "list": kind, "rows": n, "file": fname, "exported": date.today().isoformat()})
            print(f"  {name} / {kind}: {n} rows", flush=True)
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, indent=1, ensure_ascii=False); f.write("\n")
    print(f"exported {len(index)} lists from {len({i['crate'] for i in index})} crates -> {out}")


if __name__ == "__main__":
    main()
