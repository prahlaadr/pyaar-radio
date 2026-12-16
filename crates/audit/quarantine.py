#!/usr/bin/env python3
"""The one removal path. Playlists are add-only everywhere else; a song leaves a radio
playlist only through data/quarantine.csv, and only after the owner approves the row.

    status   meaning
    proposed an agent thinks the song is wrong (wrong version, wrong artist, duplicate)
    approved the owner agreed: remove it (nothing else ever sets this)
    removed  this tool removed it and verified it is gone
    kept     the owner looked and wants it to stay

    python crates/audit/quarantine.py                  # report: what is proposed / approved
    python crates/audit/quarantine.py --apply          # dry run of the approved removals
    python crates/audit/quarantine.py --apply --yes    # remove approved rows, verify, mark removed

Approved and removed rows are also a denylist: sources/core.py and crates/inspo_to_ytm.py
never add those video ids to that playlist again. Reason and evidence are required on
every row (evidence = the source tracklist or release page that shows the mismatch).
"""
import csv, os, sys, time
from collections import Counter
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PATH = os.path.join(ROOT, "data", "quarantine.csv")
FIELDS = ["channel", "playlist_id", "video_id", "title", "artist", "reason", "evidence", "status", "decided_on"]
STATUSES = {"proposed", "approved", "removed", "kept"}


def load():
    with open(PATH, encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def save(rows):
    with open(PATH, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS); w.writeheader(); w.writerows(rows)


def problems(rows):
    out = []
    for i, r in enumerate(rows, 2):
        s = (r.get("status") or "").strip().lower()
        if s not in STATUSES: out.append(f"line {i}: status {r.get('status')!r} is not one of {sorted(STATUSES)}")
        if not (r.get("playlist_id") and r.get("video_id")): out.append(f"line {i}: playlist_id and video_id are required")
        if s in ("approved", "removed") and not (r.get("reason") and r.get("evidence")):
            out.append(f"line {i}: an approved removal needs a reason and evidence")
    return out


def main():
    rows = load()
    bad = problems(rows)
    if bad:
        print("\n".join(bad)); sys.exit(1)
    print("quarantine:", dict(Counter(r["status"].strip().lower() for r in rows)) or "empty")
    todo = [r for r in rows if r["status"].strip().lower() == "approved"]
    if "--apply" not in sys.argv:
        for r in todo: print(f"  approved, not yet removed: {r['channel']}: {r['artist']} - {r['title']} ({r['video_id']})")
        return
    if not todo:
        print("nothing approved to remove"); return
    if "--yes" not in sys.argv:
        for r in todo: print(f"  would remove from {r['playlist_id']} ({r['channel']}): {r['artist']} - {r['title']} [{r['reason']}]")
        print("Dry run. Add --yes to remove these (one YouTube Music writer at a time)."); return

    from ytmusicapi import YTMusic
    yt = YTMusic(os.path.join(ROOT, "browser.json"))
    by_pl = {}
    for r in todo: by_pl.setdefault(r["playlist_id"], []).append(r)
    for pid, items in by_pl.items():
        live = yt.get_playlist(pid, limit=None).get("tracks", [])
        want = {r["video_id"] for r in items}
        hits = [{"videoId": t["videoId"], "setVideoId": t["setVideoId"]} for t in live
                if t.get("videoId") in want and t.get("setVideoId")]
        if hits:
            yt.remove_playlist_items(pid, hits); time.sleep(2)
        still = {t.get("videoId") for t in yt.get_playlist(pid, limit=None).get("tracks", [])}
        for r in items:
            if r["video_id"] in still:
                print(f"  NOT removed (still in playlist): {r['artist']} - {r['title']}")
            else:
                r["status"] = "removed"; r["decided_on"] = r.get("decided_on") or date.today().isoformat()
                print(f"  removed: {r['channel']}: {r['artist']} - {r['title']}")
        save(rows)


if __name__ == "__main__":
    main()
