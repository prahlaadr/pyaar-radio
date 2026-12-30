"""READ-ONLY: export full live membership of every crate playlist (all parts).

Dec 15, 2026 dry run, step 2 (Crate Maker toggle "youtube music audit and add-only
backfill"). Reads only; never adds, edits or deletes. One playlist at a time with a
pause between reads (bulk read on the Pyaar Radio account).

Output (in this folder, not committed):
  membership.csv  one row per playlist entry, duplicates and unavailable kept
  playlists.json  per playlist: owner, trackCount, rows read, complete flag
"""
import csv, json, os, sys, time
from ytmusicapi import YTMusic

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
yt = YTMusic(os.path.join(ROOT, "browser.json"))

chans = json.load(open(os.path.join(ROOT, "public/data/channels.json")))
chans = chans["channels"] if isinstance(chans, dict) else chans
targets = []
for c in chans:
    if c.get("source") == "crate-maker" or c.get("recipe") in ("research", "library"):
        for n, pid in enumerate([c["playlistId"], *(c.get("parts") or [])], 1):
            targets.append((c["id"], n, pid))


def read(pid, tries=4):
    """Returns (playlist, complete). A short read is retried, but two short reads in a row
    with the same songs mean YouTube Music's count is off by a hidden entry, not that the
    read failed: stop there, still marked incomplete. (Three playlists are always one short;
    retrying each four times cost 9 of this step's 14 minutes.)"""
    last = prev = None
    for i in range(tries):
        try:
            p = yt.get_playlist(pid, limit=None)
            tracks, want = p.get("tracks", []), p.get("trackCount") or 0
            last = p
            if len(tracks) >= want:
                return p, True
            ids = [t.get("videoId") for t in tracks]
            if ids == prev:
                return p, False
            prev = ids
        except Exception as e:
            print(f"    read error ({e.__class__.__name__}), retry {i + 1}", flush=True)
        time.sleep(10 * (i + 1))
    return last, False


meta, out = [], open(os.path.join(HERE, "membership.csv"), "w", newline="", encoding="utf-8")
w = csv.writer(out)
w.writerow(["crate", "part", "playlist_id", "playlist_title", "owner", "position",
            "video_id", "set_video_id", "title", "artists", "album", "available"])
for crate, part, pid in targets:
    p, complete = read(pid)
    if p is None:
        meta.append({"crate": crate, "part": part, "playlist_id": pid, "complete": False, "error": "unreadable"})
        print(f"{crate} part {part}: UNREADABLE", flush=True)
        continue
    owner = (p.get("author") or {}).get("name") if isinstance(p.get("author"), dict) else p.get("author")
    tracks = p.get("tracks", [])
    for i, t in enumerate(tracks, 1):
        w.writerow([crate, part, pid, p.get("title"), owner, i, t.get("videoId") or "",
                    t.get("setVideoId") or "", t.get("title") or "",
                    "; ".join(a.get("name", "") for a in t.get("artists") or []),
                    (t.get("album") or {}).get("name", "") if t.get("album") else "",
                    t.get("isAvailable", True)])
    out.flush()
    meta.append({"crate": crate, "part": part, "playlist_id": pid, "title": p.get("title"),
                 "owner": owner, "privacy": p.get("privacy"), "trackCount": p.get("trackCount"),
                 "rows_read": len(tracks), "complete": complete})
    print(f"{crate} part {part}: {len(tracks)}/{p.get('trackCount')} {'ok' if complete else 'INCOMPLETE'} ({owner})", flush=True)
    time.sleep(5)
out.close()
json.dump(meta, open(os.path.join(HERE, "playlists.json"), "w"), indent=1)
print("done:", sum(m.get("rows_read", 0) for m in meta), "rows;",
      sum(1 for m in meta if not m.get("complete")), "incomplete", flush=True)
