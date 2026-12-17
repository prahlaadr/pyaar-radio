#!/usr/bin/env python3
"""Fill in the missing YouTube "Video ID" for masterlist songs, offline.

About a third of masterlist.csv (older rows) has no Video ID and no Soundcloud ID. The app
can still play those songs, but only by searching YouTube at the moment you press play
(/api/search-yt): about a second slower, and it takes the first result, which can be a
different version. This script looks each song up once on YouTube Music with the same
match gate the channel sources use (sources/core.py: match_song), and writes the ID into
the CSV only when the title, the artist and the version all match.

    python scripts/resolve_video_ids.py                 # dry run, 200 songs, prints what it would write
    python scripts/resolve_video_ids.py --limit 1000    # dry run, more songs
    python scripts/resolve_video_ids.py --apply         # write the matches into masterlist.csv

Read-only on YouTube Music (search only, nothing is liked or added). Needs browser.json
(the same auth as the sync scripts). Songs that find no confident match are remembered in
data/video-id-misses.json and not searched again for 90 days (--retry-misses overrides).
Order: liked songs first, then songs in the most playlists, so the songs most likely to be
played get fixed first.
"""
import argparse, csv, json, os, sys, time
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources"))
MASTERLIST = os.path.join(ROOT, "public", "data", "masterlist.csv")
MISSES = os.path.join(ROOT, "data", "video-id-misses.json")
RETRY_AFTER_DAYS = 90


def song_key(row):
    return f"{row.get('Track Name', '').strip().lower()}:::{row.get('Artist Name(s)', '').strip().lower()}"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--apply", action="store_true", help="write matches into masterlist.csv (default: dry run)")
    ap.add_argument("--limit", type=int, default=200, help="songs to look up this run (default 200)")
    ap.add_argument("--sleep", type=float, default=0.4, help="seconds between lookups (default 0.4)")
    ap.add_argument("--retry-misses", action="store_true", help="also retry songs that missed in the last 90 days")
    args = ap.parse_args()

    from core import AUTH, match_song          # sources/core.py
    from ytmusicapi import YTMusic
    if not os.path.exists(AUTH):
        sys.exit(f"ERROR: {AUTH} not found (YouTube Music auth, see CLAUDE.md 'Refreshing auth')")
    yt = YTMusic(AUTH)

    with open(MASTERLIST, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        fieldnames = list(reader.fieldnames or [])

    misses = {}
    if os.path.exists(MISSES):
        with open(MISSES, encoding="utf-8") as f:
            misses = json.load(f)
    cutoff = (date.today() - timedelta(days=RETRY_AFTER_DAYS)).isoformat()

    todo = [r for r in rows
            if not (r.get("Video ID") or "").strip() and not (r.get("Soundcloud ID") or "").strip()
            and (r.get("Track Name") or "").strip() and (r.get("Artist Name(s)") or "").strip()
            and (args.retry_misses or misses.get(song_key(r), "") < cutoff)]
    missing_total = len(todo)
    todo.sort(key=lambda r: ((r.get("Liked") or "").lower() != "yes", -int(r.get("Playlist Count") or 0)))
    todo = todo[:args.limit]
    print(f"{missing_total} songs without an ID are due a lookup; looking up {len(todo)} "
          f"({'APPLY' if args.apply else 'dry run'})")

    found = missed = errors = 0
    for i, r in enumerate(todo, 1):
        title = r["Track Name"].strip()
        artist = r["Artist Name(s)"].split(";")[0].strip()
        # artist first: split_parts() splits on the first " - ", and titles often contain one
        q = f"{artist} - {title}"
        try:
            m = match_song(yt, q)
        except Exception as e:                        # network blip / rate limit: leave it for the next run
            errors += 1
            print(f"  [{i}] ERROR {q}: {str(e)[:80]}")
            if errors >= 10:
                print("10 errors, stopping early")
                break
            time.sleep(5)
            continue
        # single = fuzzy or one-word match the gate would park for review: never auto-written
        if m and not m.get("version_mismatch") and not m.get("single"):
            found += 1
            r["Video ID"] = m["videoId"]
            print(f"  [{i}] OK   {q}  ->  {m['videoId']}  ({m['artist']} / {m['title']})")
        else:
            missed += 1
            misses[song_key(r)] = date.today().isoformat()
            why = "different version" if m and m.get("version_mismatch") else "low confidence" if m else "no match"
            print(f"  [{i}] MISS {q}  ({why})")
        time.sleep(args.sleep)

    print(f"\nmatched {found}, missed {missed}, errors {errors}, "
          f"still without an ID after this run: {missing_total - found}")
    if not args.apply:
        print("dry run: nothing written (use --apply)")
        return
    if found:
        # same writer settings as sync_liked.py, so the rest of the file is byte-identical
        with open(MASTERLIST, "w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)
    os.makedirs(os.path.dirname(MISSES), exist_ok=True)
    with open(MISSES, "w", encoding="utf-8") as f:
        json.dump(misses, f, ensure_ascii=False, indent=0, sort_keys=True)
    print(f"wrote {found} IDs to {os.path.relpath(MASTERLIST, ROOT)}, {len(misses)} misses to {os.path.relpath(MISSES, ROOT)}")


if __name__ == "__main__":
    main()
