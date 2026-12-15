#!/usr/bin/env python3
"""
Two-way sync between ilaiyaraaja.csv and the "[sync][Ilaiyaraaja]" YTM playlist.

Additive union, never removes: tracks in the CSV but not the playlist get added to
the playlist; tracks in the playlist but not the CSV get appended to the CSV. So the
collection grows whether you add songs to the playlist OR to the CSV. Idempotent.

The CSV already carries Video IDs (Track Name,Film,Video ID), so no YTM search is
needed, every CSV track resolves exactly.

Deps: ytmusicapi, browser.json in CWD (run from pyaar-radio).
Usage (from ~/Projects/01-web-apps/pyaar-radio):  python .../ilaiyaraaja_sync.py
"""
import csv, os
from ytmusicapi import YTMusic

CSV = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data", "ilaiyaraaja.csv")
TITLE = "[sync][Ilaiyaraaja]"

yt = YTMusic("browser.json")

# CSV -> ordered unique video ids
rows = list(csv.DictReader(open(CSV, encoding="utf-8")))
csv_ids, seen = [], set()
for r in rows:
    v = (r.get("Video ID") or "").strip()
    if v and v not in seen:
        seen.add(v); csv_ids.append(v)

# find or create the playlist
pid = None
for p in yt.get_library_playlists(limit=200):
    if p.get("title") in (TITLE, TITLE + " [radio]"):
        pid = p.get("playlistId"); break
created = False
if not pid:
    pid = yt.create_playlist(TITLE + " [radio]", "Ilaiyaraaja songs - two-way sync with ilaiyaraaja.csv")
    created = True

# current playlist contents
pl_tracks = [] if created else (yt.get_playlist(pid, limit=None).get("tracks") or [])
pl_ids = {t["videoId"] for t in pl_tracks if t.get("videoId")}

# CSV -> playlist
to_pl = [v for v in csv_ids if v not in pl_ids]
for b in range(0, len(to_pl), 100):
    yt.add_playlist_items(pid, to_pl[b:b+100], duplicates=False)

# playlist -> CSV
to_csv = [t for t in pl_tracks if t.get("videoId") and t["videoId"] not in seen]
if to_csv:
    with open(CSV, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        for t in to_csv:
            album = (t.get("album") or {}).get("name", "") if t.get("album") else ""
            w.writerow([t.get("title", ""), album, t["videoId"]])

print(f"{TITLE} id={pid} created={created}")
print(f"CSV tracks={len(csv_ids)}  added to playlist={len(to_pl)}  appended to CSV={len(to_csv)}")
