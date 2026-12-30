#!/usr/bin/env python3
"""Throughlines: songs that turn up in several of the radio channels and aren't in
the library yet. Reads the per-channel manifests and the masterlist (no network),
writes public/data/throughlines.json for the Channels tab.

    python scripts/build_throughlines.py            # 3+ channels (default)
    python scripts/build_throughlines.py --min 4
"""
import csv, glob, json, os, re, sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFESTS = os.path.join(ROOT, "data", "channel-manifests")
MASTER = os.path.join(ROOT, "public", "data", "masterlist.csv")
OUT = os.path.join(ROOT, "public", "data", "throughlines.json")
KINDS = {"artist", "show", "label"}     # who "plays" a song: crates, NTS shows, labels


PLACEHOLDER = re.compile(r"^\s*(unknown(\s+artist)?|unidentified|id|n/?a|\?+)\s*$", re.I)   # same idea as sources/core.py


def main():
    n_min = int(sys.argv[sys.argv.index("--min") + 1]) if "--min" in sys.argv else 3
    with open(MASTER, encoding="utf-8", newline="") as f:
        library = {r.get("Video ID", "") for r in csv.DictReader(f)} - {""}
    songs = {}
    for p in sorted(glob.glob(os.path.join(MANIFESTS, "*.csv"))):
        if os.path.basename(p) == "ALL.csv": continue
        with open(p, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                vid = r.get("video_id")
                if not vid or r.get("kind") not in KINDS: continue
                # an unidentified tracklist entry matched to a real upload is not a shared song
                if PLACEHOLDER.match(r.get("artist") or ""): continue
                s = songs.setdefault(vid, {"title": r["title"], "artist": r["artist"], "album": r["album"],
                                           "duration": r["duration"], "videoId": vid, "channels": []})
                if r["channel_name"] not in s["channels"]: s["channels"].append(r["channel_name"])
    multi = [s for s in songs.values() if len(s["channels"]) >= n_min]
    fresh = sorted((s for s in multi if s["videoId"] not in library),
                   key=lambda s: (-len(s["channels"]), s["artist"].lower(), s["title"].lower()))
    out = {"updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "minChannels": n_min,
           "inLibrary": len(multi) - len(fresh), "tracks": fresh}
    try:   # leave the file alone when only the time would change (it made a commit and a deploy a day)
        old = json.load(open(OUT, encoding="utf-8"))
    except Exception:
        old = None
    if old is None or {**old, "updatedAt": ""} != {**out, "updatedAt": ""}:
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":")); f.write("\n")
    print(f"throughlines: {len(fresh)} songs in {n_min}+ channels not in the library "
          f"({len(multi) - len(fresh)} more already in it)")


if __name__ == "__main__":
    main()
