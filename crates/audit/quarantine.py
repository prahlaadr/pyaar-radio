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

Duplicates are a different job: the same song sitting twice in one playlist. A quarantine row
removes every copy of a video id and then denylists it, which would delete the song. Use:

    python crates/audit/quarantine.py --dedupe                     # plan, from the snapshots (offline)
    python crates/audit/quarantine.py --dedupe --channel soulection --yes   # remove the extra copies

It keeps the first copy of each song, removes only the later ones, writes no quarantine
row (so nothing is denylisted), and checks afterwards that every song is still there once.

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


def dedupe():
    """Remove the extra copies of songs that appear more than once in one playlist."""
    import json
    channels = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
    only = sys.argv[sys.argv.index("--channel") + 1] if "--channel" in sys.argv else None
    plan = []                                    # (channel id, playlist id, extra copies, distinct songs)
    for c in channels:
        if not c.get("playlistId") or (only and c["id"] != only): continue
        for pid in [c["playlistId"], *(c.get("parts") or [])]:
            snap = os.path.join(ROOT, "public", "playlists", f"{pid}.json")
            if not os.path.exists(snap): continue
            n = Counter(t.get("videoId") for t in json.load(open(snap)).get("tracks", []) if t.get("videoId"))
            extra = sum(v - 1 for v in n.values() if v > 1)
            if extra: plan.append((c["id"], pid, extra, len(n)))
    if not plan:
        print("no duplicate copies in the snapshots"); return
    for cid, pid, extra, distinct in sorted(plan, key=lambda x: -x[2]):
        print(f"  {cid:28} {pid}: {extra} extra copies ({distinct} distinct songs stay)")
    print(f"{sum(x[2] for x in plan)} extra copies in {len(plan)} playlists")
    if "--yes" not in sys.argv:
        print("Plan only (from snapshots). Add --yes, with --channel, to remove them (one YouTube Music writer at a time)."); return
    if not only:
        print("--yes needs --channel <id>: one channel at a time, so each can be checked."); sys.exit(1)

    from ytmusicapi import YTMusic
    yt = YTMusic(os.path.join(ROOT, "browser.json"))
    for cid, pid, _, _ in plan:
        live = yt.get_playlist(pid, limit=None).get("tracks", [])
        seen, extras = set(), []
        for t in live:                            # playlist order: the first copy is the one that stays
            v = t.get("videoId")
            if not v: continue
            if v in seen and t.get("setVideoId"): extras.append({"videoId": v, "setVideoId": t["setVideoId"]})
            seen.add(v)
        if not extras:
            print(f"  {cid} {pid}: no duplicates live (the snapshot was stale)"); continue
        for i in range(0, len(extras), 100):      # 100 per request
            yt.remove_playlist_items(pid, extras[i:i + 100]); time.sleep(2)
        after = [t.get("videoId") for t in yt.get_playlist(pid, limit=None).get("tracks", []) if t.get("videoId")]
        lost = seen - set(after)
        left = len(after) - len(set(after))
        print(f"  {cid} {pid}: removed {len(extras)} extra copies; {len(set(after))} songs remain"
              + (f"; !! {len(lost)} SONGS MISSING: {sorted(lost)[:5]}" if lost else "")
              + (f"; {left} duplicates still present" if left else ""))
        if lost: sys.exit(1)


def main():
    if "--dedupe" in sys.argv:
        return dedupe()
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
