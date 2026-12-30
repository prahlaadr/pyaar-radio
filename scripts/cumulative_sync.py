#!/usr/bin/env python3
"""Keep the "Cumulative" playlist (Pyaar Records channel) = every song from every
monthly playlist ("Feb 26", "Mirch 26", "Jooli '25", ...). Add-only: songs already in
Cumulative (same video id, or same version-preserving title + artist) are skipped, and
nothing is ever removed (Cumulative also holds older songs that aren't in a monthly).

Reads the committed snapshots (public/playlists/*.json, refreshed by sync-masterlist),
then does a fresh complete read of Cumulative before adding; every add's response is
checked and the playlist re-read to confirm it grew.

    python scripts/cumulative_sync.py           # plan
    python scripts/cumulative_sync.py --apply
"""
import json, os, re, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "crates", "audit"))
from matching import key  # noqa: E402

CUMULATIVE = "PL6LTKg9AoNs0y7sqfNgZfuOZRsgYdQ3HX"
MONTH_RE = re.compile(r"^([A-Za-z]+)\s*['‘’]?(\d{2})\s*$")   # same idea as sync_monthly_playlists.py
APPLY = "--apply" in sys.argv


def monthly_tracks():
    idx = json.load(open(os.path.join(ROOT, "public", "playlists", "_index.json")))
    idx = idx.get("playlists", idx) if isinstance(idx, dict) else idx
    out, seen = [], set()
    for p in idx:
        if p["playlistId"] == CUMULATIVE or not MONTH_RE.match((p.get("title") or "").strip()):
            continue
        f = os.path.join(ROOT, "public", "playlists", f"{p['playlistId']}.json")
        if not os.path.exists(f):
            continue
        for t in json.load(open(f)).get("tracks", []):
            v = t.get("videoId")
            if v and v not in seen:
                seen.add(v); out.append(t)
    return out


def main():
    from ytmusicapi import YTMusic
    yt = YTMusic(os.path.join(ROOT, "browser.json"))

    def read():
        prev = None
        for i in range(4):
            p = yt.get_playlist(CUMULATIVE, limit=None)
            tr = p.get("tracks", [])
            ids = [t.get("videoId") for t in tr]
            if len(tr) >= (p.get("trackCount") or 0) or (prev is not None and len(ids) == len(prev)):
                return tr          # complete, or the same short count twice (a hidden deleted entry)
            prev = ids; time.sleep(8 * (i + 1))
        return None

    live = read()
    if live is None:
        print("Cumulative read incomplete; nothing added"); return
    ids = {t.get("videoId") for t in live}
    keys = {key(t.get("title", ""), "; ".join(a.get("name", "") for a in t.get("artists") or [])) for t in live}
    todo = [t for t in monthly_tracks()
            if t["videoId"] not in ids and key(t.get("title", ""), t.get("artist", "")) not in keys]
    print(f"Cumulative {len(live)} songs; {len(todo)} monthly songs missing", flush=True)
    if not APPLY or not todo:
        return
    ok = lambda r: (r.get("status") if isinstance(r, dict) else r) == "STATUS_SUCCEEDED"
    added = 0
    for b in range(0, len(todo), 50):
        chunk = [t["videoId"] for t in todo[b:b + 50]]
        try:
            good = ok(yt.add_playlist_items(CUMULATIVE, chunk, duplicates=True))
        except Exception:
            good = False
        if good:
            added += len(chunk)
        else:
            for v in chunk:
                try:
                    if ok(yt.add_playlist_items(CUMULATIVE, [v], duplicates=True)): added += 1
                except Exception:
                    pass
                time.sleep(0.5)
        time.sleep(1)
    time.sleep(5)
    after = read() or []
    print(f"added {added}; Cumulative {len(live)} -> {len(after)}", flush=True)


if __name__ == "__main__":
    main()
