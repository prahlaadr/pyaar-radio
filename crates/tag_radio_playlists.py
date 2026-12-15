"""Tag every YouTube Music playlist that feeds a radio channel with " [radio]".

Reads public/data/channels.json (playlistId + parts) and renames any playlist whose
title doesn't already end with " [radio]", so searching "[radio]" in YouTube Music
lists every playlist behind radio.pyaarproject.org's channels. Idempotent; only the
title changes (same playlist id, songs, privacy). The pipeline code finds playlists
by either the tagged or the old title, and creates new ones already tagged.

    python crates/tag_radio_playlists.py          # plan
    python crates/tag_radio_playlists.py --apply  # rename + verify
"""
import json, os, sys, time
from ytmusicapi import YTMusic

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TAG = " [radio]"
APPLY = "--apply" in sys.argv
yt = YTMusic(os.path.join(ROOT, "browser.json"))
chans = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
pids = [p for c in chans if c.get("playlistId") for p in [c["playlistId"], *(c.get("parts") or [])]]

changed = 0
for pid in dict.fromkeys(pids):
    title = (yt.get_playlist(pid, limit=1).get("title") or "").strip()
    if not title or title.endswith(TAG.strip()):
        continue
    new = title + TAG
    print(f"{title!r} -> {new!r}", flush=True)
    if APPLY:
        yt.edit_playlist(pid, title=new)
        time.sleep(1.5)
        got = yt.get_playlist(pid, limit=1).get("title")
        if got != new:
            print(f"   !! verify failed, title is now {got!r}", flush=True)
        changed += 1
print(f"{'renamed' if APPLY else 'would rename'} {changed if APPLY else 'the above'}", flush=True)
