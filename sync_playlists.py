#!/usr/bin/env python3
"""
Sync all YouTube Music playlists to local JSON files for analytics.
Saves each playlist's tracks separately from the masterlist.
Incremental: only re-fetches playlists whose track count changed.

Output:
  playlists/
    _index.json          # Metadata index for all playlists
    <playlist_id>.json   # Tracks for each playlist

Usage:
    python sync_playlists.py         # Sync all playlists (incremental)
    python sync_playlists.py --full  # Force re-fetch all playlists
    python sync_playlists.py --dry   # Dry run
"""

import argparse
import json
import sys
import time
from datetime import datetime, UTC
from pathlib import Path

from ytmusicapi import YTMusic

PROJECT_DIR = Path(__file__).parent
BROWSER_AUTH_PATH = PROJECT_DIR / "browser.json"
PLAYLISTS_DIR = PROJECT_DIR / "public" / "playlists"


def get_ytmusic() -> YTMusic:
    if not BROWSER_AUTH_PATH.exists():
        print("ERROR: No browser.json found.")
        sys.exit(1)
    return YTMusic(str(BROWSER_AUTH_PATH))


def load_existing_index() -> dict[str, tuple]:
    """Load existing _index.json and return {playlistId: (libCount, trackCount)}."""
    index_path = PLAYLISTS_DIR / "_index.json"
    if not index_path.exists():
        return {}
    try:
        with open(index_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        # libCount = the count the library reported when the snapshot was taken; trackCount = songs
        # kept in the snapshot (a few without a video id are dropped, so the two can differ)
        return {p["playlistId"]: (p.get("libCount", p["trackCount"]), p["trackCount"]) for p in data.get("playlists", [])}
    except (json.JSONDecodeError, KeyError):
        return {}


def _as_int(count):
    """The library reports a count as 3626, "3,626" or None."""
    try:
        return int(str(count).replace(",", ""))
    except (TypeError, ValueError):
        return None


def _looks_short(got: int, expected) -> bool:
    """True when a read returned clearly fewer songs than the library says the playlist has.
    A few songs without a video id are dropped on purpose, so allow 10%."""
    if expected is None:
        return False
    return expected >= 10 and got < 0.9 * expected


def fetch_playlist_tracks(yt: YTMusic, playlist_id: str) -> list[dict]:
    try:
        result = yt.get_playlist(playlist_id, limit=None)
    except Exception as e:
        print(f"    Error: {e}")
        return []

    tracks = result.get("tracks", [])
    clean = []
    for t in tracks:
        video_id = t.get("videoId", "")
        if not video_id:
            continue
        artists = t.get("artists") or []
        artist_name = ";".join(a["name"] for a in artists if a.get("name"))
        album = t.get("album")
        album_name = album.get("name", "") if album else ""
        clean.append({
            "title": t.get("title", ""),
            "artist": artist_name,
            "album": album_name,
            "videoId": video_id,
            "duration": t.get("duration", ""),
        })
    return clean


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry", "-d", action="store_true")
    parser.add_argument("--full", "-f", action="store_true", help="Force re-fetch all playlists")
    args = parser.parse_args()

    print("=" * 60)
    print("PLAYLIST SYNC — ALL YOUTUBE MUSIC PLAYLISTS")
    print("=" * 60)

    print("\nConnecting to YouTube Music...")
    yt = get_ytmusic()
    account = yt.get_account_info()
    print(f"Account: {account.get('accountName')}")

    print("\nFetching playlist list...")
    playlists = yt.get_library_playlists(limit=500)
    playlists = [p for p in playlists if p["playlistId"] != "LM"]
    print(f"Found {len(playlists)} playlists (excluding Liked Music)")

    if args.dry:
        for p in playlists:
            print(f"  {p['title']} — {p.get('count', '?')} songs")
        print(f"\n[DRY RUN] Would sync {len(playlists)} playlists.")
        return

    PLAYLISTS_DIR.mkdir(exist_ok=True)

    # Load existing index for incremental sync
    existing_counts = load_existing_index() if not args.full else {}
    now = datetime.now(UTC).isoformat().replace("+00:00", "Z")

    index = []
    short_reads = []      # playlists whose read came back short and kept their old snapshot
    total_tracks = 0
    fetched = 0
    skipped = 0

    for i, p in enumerate(playlists, 1):
        pid = p["playlistId"]
        title = p["title"]
        count = p.get("count", None)

        # Incremental: skip if the library's song count is unchanged and the file exists.
        # The library reports the count as text ("4,381"), so compare as numbers. A playlist
        # whose songs changed but whose count did not is caught by the weekly --full run.
        lib = _as_int(count)
        if (
            not args.full
            and pid in existing_counts
            and lib is not None
            and existing_counts[pid][0] == lib
            and (PLAYLISTS_DIR / f"{pid}.json").exists()
        ):
            kept_n = existing_counts[pid][1]
            index.append({"playlistId": pid, "title": title, "trackCount": kept_n, "libCount": lib})
            total_tracks += kept_n
            skipped += 1
            continue

        print(f"  [{i}/{len(playlists)}] {title} ({count or '?'} songs)...", end=" ", flush=True)

        tracks = fetch_playlist_tracks(yt, pid)

        # A failed read must never replace a good snapshot. YouTube Music sometimes errors
        # (0 songs back) or returns only the first page (100). On Dec 19, 2026 that wrote an
        # empty Soup To Nuts and a 100-song Cumulative over snapshots of 3,624 and 3,434,
        # and both radio channels went empty. `count` is what the library itself reports.
        snap_path = PLAYLISTS_DIR / f"{pid}.json"
        expected = lib
        if _looks_short(len(tracks), expected):
            time.sleep(5)
            retry = fetch_playlist_tracks(yt, pid)
            if len(retry) > len(tracks):
                tracks = retry
        if _looks_short(len(tracks), expected) and snap_path.exists():
            try:
                kept = json.load(open(snap_path, encoding="utf-8"))
            except Exception:
                kept = None
            if kept and len(kept.get("tracks", [])) > len(tracks):
                n_old = len(kept["tracks"])
                print(f"got {len(tracks)} of {expected}: KEEPING the previous snapshot ({n_old} songs)")
                short_reads.append(f"{title}: got {len(tracks)} of {expected}, kept {n_old}")
                index.append({"playlistId": pid, "title": title, "trackCount": n_old})   # no libCount: read again next run
                total_tracks += n_old
                continue

        total_tracks += len(tracks)
        fetched += 1
        print(f"got {len(tracks)}")

        playlist_data = {
            "playlistId": pid,
            "title": title,
            "trackCount": len(tracks),
            "syncedAt": now,
            "tracks": tracks,
        }
        with open(PLAYLISTS_DIR / f"{pid}.json", "w", encoding="utf-8") as f:
            json.dump(playlist_data, f, ensure_ascii=False, indent=1)

        index.append({"playlistId": pid, "title": title, "trackCount": len(tracks),
                      **({"libCount": lib} if lib is not None else {})})

    index_data = {
        "account": account.get("accountName", ""),
        "playlistCount": len(index),
        "totalTracks": total_tracks,
        "syncedAt": now,
        "playlists": index,
    }
    with open(PLAYLISTS_DIR / "_index.json", "w", encoding="utf-8") as f:
        json.dump(index_data, f, ensure_ascii=False, indent=1)

    print(f"\n{'=' * 60}")
    print("SUMMARY")
    print("=" * 60)
    print(f"Playlists total:    {len(index)}")
    print(f"Fetched (changed):  {fetched}")
    print(f"Skipped (unchanged):{skipped}")
    print(f"Total tracks:       {total_tracks}")
    print(f"Saved to:           {PLAYLISTS_DIR}/")
    if short_reads:
        print(f"Short reads (previous snapshot kept): {len(short_reads)}")
        for line in short_reads:
            print(f"  ! {line}")
    print("\nPlaylist sync complete!")


if __name__ == "__main__":
    main()
