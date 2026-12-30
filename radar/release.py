"""Release detection: find new albums/singles from curated artists."""

import csv
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, UTC
from pathlib import Path

import duckdb
from ytmusicapi import YTMusic

from .verify import previous_alerts

PROJECT_DIR = Path(__file__).parent.parent
ARTISTS_PATH = PROJECT_DIR / "public" / "data" / "artists.csv"
BROWSER_AUTH_PATH = PROJECT_DIR / "browser.json"
ALERTS_JSON_PATH = PROJECT_DIR / "public" / "data" / "radar-alerts.json"
SKIPPED_PATH = Path(__file__).parent / "skipped.jsonl"

# Parallel scan. Each worker has its own YTMusic client. Kept modest because the
# same browser.json account also runs the crate/ytm sync jobs.
SCAN_WORKERS = 4
SCAN_RETRIES = 3

# Noise patterns — applied at scan time so we don't keep resurfacing comps/derivatives/holiday playlists.
# Mirrors the classes in classify_gaps.py (derivative + compilation + themed_comp). Keep in sync.
NOISE_PATTERN = re.compile(
    r"\((Instrumentals?|Karaoke|Acapella|Acoustic|Remix(es)?|Reprise|Demo|Demos|Jhankar|Stems|A cappella)\)"
    r"|Anniversary Edition|\bDeluxe Edition\b|\bExpanded Edition\b|\bRemastered\b|Bonus Edition"
    r"|\b(Greatest Hits|Best Of|The Best of|Top \d+|Number 1'?s|Hits Collection|Hit Collection|Essential|"
    r"Anthology|Retrospective|All The Hits|Singles Collection|Singles & Rarities|"
    r"20th Century Masters|Millennium Collection|FM Broadcasts|Now That's What I Call|Evergreen|Mono Singles)\b"
    r"|\b(Christmas|Eid Mubarak|Diwali|Holi|Republic Day|Independence Day|Valentine|Workout|Party Hits|"
    r"Birthday Special|Wedding|Romantic Hits|Dance Floor|Late Night|Chill Out|Road Trip|Summer Vibes|"
    r"Monsoon|Maestro Melodies|Power Workout|Top 15 Songs|Golden Hits)\b",
    re.IGNORECASE,
)


# The release-active gate: the full scan only surfaces releases from this year onward.
# This is the single knob that keeps legacy/inactive artists in the roster (e.g.
# auto-grown >=2-album artists) from producing junk alerts: a dead catalog simply
# surfaces nothing. A fixed year, not "the last N years", because a moving window
# dropped albums still waiting for triage every New Year (the owner's call, Dec 2026).
OLDEST_RELEASE_YEAR = 2024


def load_skipped_ids() -> set[str]:
    """browseIds the user skipped in triage. radar/skipped.jsonl is tracked in git,
    one JSON object per line, merge=union so local and bot appends never conflict."""
    if not SKIPPED_PATH.exists():
        return set()
    with open(SKIPPED_PATH, "r", encoding="utf-8") as f:
        return {json.loads(line)["browseId"] for line in f if line.strip()}


def is_noise(title: str) -> bool:
    return bool(NOISE_PATTERN.search(title or ""))


def load_artists(filter_name: str | None = None) -> list[str]:
    artists = []
    with open(ARTISTS_PATH, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            name = row.get("artist", "").strip()
            if name:
                if filter_name and filter_name.lower() != name.lower():
                    continue
                artists.append(name)
    return artists


def find_latest_releases(yt: YTMusic, artist_name: str) -> list[dict]:
    """Search YT Music for an artist's most recent album/EP (skips singles).
    Raises on API errors so the caller can retry and count them."""
    results = yt.search(artist_name, filter="artists", limit=5)
    if not results:
        return []

    # Find best match
    artist_result = None
    for r in results:
        if r.get("artist", "").lower() == artist_name.lower():
            artist_result = r
            break
    if not artist_result:
        artist_result = results[0]

    browse_id = artist_result.get("browseId")
    if not browse_id:
        return []

    artist_data = yt.get_artist(browse_id)
    releases = []

    # Get latest album/EP (YT Music groups both under "albums")
    # Only consider releases from OLDEST_RELEASE_YEAR on, to skip old rereleases
    # Note: ytmusicapi puts the year in the "type" field for album results
    # Walk down to the first non-noise release within the year window.
    # Without this we'd surface "Greatest Hits 2026" or "Christmas Special" as a "new release".
    album_list = artist_data.get("albums", {}).get("results", []) or []
    for latest in album_list:
        title = latest.get("title", "")
        year_str = latest.get("year", "") or latest.get("type", "")
        try:
            album_year = int(year_str) if year_str else 0
        except ValueError:
            album_year = 0
        if album_year and album_year < OLDEST_RELEASE_YEAR:
            break
        if is_noise(title):
            continue
        releases.append({
            "title": title,
            "browseId": latest.get("browseId", ""),
            "year": year_str,
            "type": "album",
            "artist_match": artist_result.get("artist", ""),
        })
        break

    # Singles section intentionally skipped — too noisy (features, remixes, loosies)

    return releases


def find_full_discography(yt: YTMusic, artist_name: str) -> list[dict]:
    """Fetch every album/EP for an artist (no year filter). Returns list of release dicts."""
    try:
        results = yt.search(artist_name, filter="artists", limit=5)
        if not results:
            return []

        artist_result = None
        for r in results:
            if r.get("artist", "").lower() == artist_name.lower():
                artist_result = r
                break
        if not artist_result:
            artist_result = results[0]

        browse_id = artist_result.get("browseId")
        if not browse_id:
            return []

        artist_data = yt.get_artist(browse_id)
        albums_section = artist_data.get("albums", {}) or {}
        all_albums = list(albums_section.get("results", []) or [])

        # If the section has its own browseId+params, fetch the full paginated list
        section_browse_id = albums_section.get("browseId")
        section_params = albums_section.get("params")
        if section_browse_id and section_params:
            try:
                full = yt.get_artist_albums(section_browse_id, section_params, limit=None)
                seen = {a.get("browseId") for a in all_albums if a.get("browseId")}
                for album in full or []:
                    bid = album.get("browseId")
                    if bid and bid not in seen:
                        all_albums.append(album)
                        seen.add(bid)
            except Exception as e:
                print(f"    WARN: paginated fetch failed for {artist_name}: {e}")

        releases = []
        for a in all_albums:
            bid = a.get("browseId", "")
            if not bid:
                continue
            title = a.get("title", "")
            if is_noise(title):
                continue
            year_str = a.get("year", "") or a.get("type", "")
            releases.append({
                "title": title,
                "browseId": bid,
                "year": year_str,
                "type": "album",
                "artist_match": artist_result.get("artist", ""),
            })
        return releases

    except Exception as e:
        print(f"    ERROR fetching discography for {artist_name}: {e}")
        return []


def check_discography(
    db: duckdb.DuckDBPyConnection,
    yt: YTMusic,
    artists: list[str],
    save: bool = False,
    min_year: int | None = None,
) -> list[dict]:
    """Audit each artist's full discography. Logs every album not in known_albums as an audit_gap alert."""
    from .db import get_known_browse_ids

    known_ids = get_known_browse_ids(db)
    now = datetime.now(UTC)
    gaps = []

    for i, artist in enumerate(artists):
        albums = find_full_discography(yt, artist)
        artist_gaps = []

        for release in albums:
            bid = release["browseId"]
            if not bid or bid in known_ids:
                continue

            if min_year is not None:
                try:
                    yr = int(release["year"]) if release["year"] else 0
                except ValueError:
                    yr = 0
                if yr and yr < min_year:
                    continue

            artist_gaps.append(release)
            gaps.append({**release, "artist": artist})

            db.execute(
                "INSERT INTO release_alerts (id, artist, title, browse_id, year, release_type, detected_at, status, source) VALUES (nextval('release_alerts_seq'), ?, ?, ?, ?, ?, ?, 'new', 'yt_music')",
                [artist, release["title"], bid, release["year"], "audit_gap", now],
            )
            db.execute(
                "INSERT OR IGNORE INTO known_albums (browse_id, title, artist, year, track_count, source, first_seen_at) VALUES (?, ?, ?, ?, 0, 'audit_scan', ?)",
                [bid, release["title"], artist, release["year"], now],
            )
            known_ids.add(bid)

            if save:
                try:
                    album_data = yt.get_album(bid)
                    playlist_id = album_data.get("audioPlaylistId")
                    if playlist_id:
                        yt.rate_playlist(playlist_id, "LIKE")
                        print(f"    ✓ Saved {release['title']}")
                        db.execute(
                            "UPDATE release_alerts SET status = 'saved' WHERE browse_id = ?",
                            [bid],
                        )
                        time.sleep(0.5)
                except Exception as e:
                    print(f"    ✗ Error saving {release['title']}: {e}")

        print(f"  [{i+1}/{len(artists)}] {artist}: {len(albums)} albums, {len(artist_gaps)} gap{'s' if len(artist_gaps) != 1 else ''}")
        time.sleep(0.5)

    return gaps


_thread = threading.local()


def _lookup_artist(artist: str):
    """Worker: YT lookups only (no DB access). Returns (releases, error)."""
    if not hasattr(_thread, "yt"):
        _thread.yt = YTMusic(str(BROWSER_AUTH_PATH))
    err = None
    for attempt in range(SCAN_RETRIES):
        try:
            releases = find_latest_releases(_thread.yt, artist)
            time.sleep(0.3)
            return releases, None
        except Exception as e:
            err = e
            time.sleep(2 ** (attempt + 1))
    return None, err


def first_detected(prev: dict | None, now: datetime) -> datetime:
    """When an album was first flagged. The cloud scan starts from an empty database every
    run, so without this every waiting album looked newly found each week."""
    try:
        return datetime.fromisoformat(prev["detectedAt"])
    except (KeyError, TypeError, ValueError):
        return now


def check_releases(
    db: duckdb.DuckDBPyConnection,
    yt: YTMusic,
    artists: list[str],
    save: bool = False,
    workers: int = SCAN_WORKERS,
) -> tuple[list[dict], int]:
    """Check all artists for new releases. Returns (new release dicts, error count).
    YT lookups run in a thread pool; all DB writes stay on this thread."""
    from .db import get_known_browse_ids

    # Skipped albums count as known, so a triage Skip never re-alerts.
    known_ids = get_known_browse_ids(db) | load_skipped_ids()
    now = datetime.now(UTC)
    previous = previous_alerts()
    new_releases = []
    errors = 0

    pool = ThreadPoolExecutor(max_workers=workers)
    results = pool.map(_lookup_artist, artists)
    for i, (artist, (releases, err)) in enumerate(zip(artists, results)):
        if err is not None:
            print(f"  [{i+1}/{len(artists)}] {artist}: ERROR {err}")
            errors += 1
            continue
        if not releases:
            print(f"  [{i+1}/{len(artists)}] {artist}: no releases found")
            continue

        for release in releases:
            bid = release["browseId"]
            if not bid:
                continue

            if bid in known_ids:
                print(f"  [{i+1}/{len(artists)}] {artist}: {release['type']} \u2713 {release['title']} ({release['year']})")
            else:
                print(f"  [{i+1}/{len(artists)}] {artist}: {release['type']} NEW — {release['title']} ({release['year']})")
                new_releases.append({**release, "artist": artist})

                # Insert into release_alerts
                db.execute(
                    "INSERT INTO release_alerts (id, artist, title, browse_id, year, release_type, detected_at, status, source) VALUES (nextval('release_alerts_seq'), ?, ?, ?, ?, ?, ?, 'new', 'yt_music')",
                    [artist, release["title"], bid, release["year"], release["type"], first_detected(previous.get(bid), now)],
                )

                # Add to known_albums so we don't alert again
                db.execute(
                    "INSERT OR IGNORE INTO known_albums (browse_id, title, artist, year, track_count, source, first_seen_at) VALUES (?, ?, ?, ?, 0, 'yt_music_scan', ?)",
                    [bid, release["title"], artist, release["year"], now],
                )
                known_ids.add(bid)

                # Auto-save to YT Music library
                if save:
                    try:
                        album_data = yt.get_album(bid)
                        playlist_id = album_data.get("audioPlaylistId")
                        if playlist_id:
                            yt.rate_playlist(playlist_id, "LIKE")
                            print(f"    \u2713 Saved to library")
                            db.execute(
                                "UPDATE release_alerts SET status = 'saved' WHERE browse_id = ?",
                                [bid],
                            )
                            time.sleep(0.5)
                    except Exception as e:
                        print(f"    \u2717 Error saving: {e}")

    pool.shutdown()
    return new_releases, errors


def export_alerts_json(db: duckdb.DuckDBPyConnection):
    """Export all non-dismissed alerts to JSON for the frontend."""
    rows = db.execute(
        "SELECT id, artist, title, browse_id, year, release_type, status, detected_at, "
        "verify_status, verify_source, verify_note, verified_at FROM release_alerts WHERE status != 'dismissed' ORDER BY detected_at DESC"
    ).fetchall()
    skipped = load_skipped_ids()
    alerts = []
    for row in rows:
        if row[3] in skipped:
            continue
        alerts.append({
            "id": row[0],
            "artist": row[1],
            "title": row[2],
            "browseId": row[3],
            "year": row[4],
            "type": row[5],
            "status": row[6],
            "detectedAt": row[7].isoformat() if row[7] else "",
            "verify": row[8] or "",
            "verifySource": row[9] or "",
            "verifyNote": row[10] or "",
            "verifiedAt": row[11].isoformat() if row[11] else "",  # lets the next scan reuse this verdict (radar/verify.py)
        })
    with open(ALERTS_JSON_PATH, "w", encoding="utf-8") as f:
        json.dump({"updatedAt": datetime.now(UTC).isoformat(), "alerts": alerts}, f, ensure_ascii=False, indent=1)
    return len(alerts)


def format_report(new_releases: list[dict], total_artists: int) -> str:
    """Format a markdown report of new releases."""
    date = datetime.now().strftime("%Y-%m-%d")
    lines = [f"# Pyaar Radar Report — {date}\n"]
    lines.append(f"Checked {total_artists} curated artists.\n")

    if not new_releases:
        lines.append("No new releases detected.\n")
        return "\n".join(lines)

    lines.append(f"## New Releases ({len(new_releases)} found)\n")
    for r in new_releases:
        lines.append(f"- **{r['artist']}** — {r['title']} ({r['year']}) [{r['type']}]")

    return "\n".join(lines)
