#!/usr/bin/env python3
"""
Sync monthly archive playlists from YT Music to a target folder.

For each month/year playlist, ensures the target has every track in the best
available quality: Soulseek FLAC/320 first, yt-dlp MP3 fallback.

Default target: V3 PYAAR.Radio/Monthlys/ (master archive, post-2026-06-01
reorg). Path resolved from ~/.config/pyaar-sync/drives.json — never hardcoded.

Usage:
    python3 sync_usb.py                              # Sync all archive playlists to V3 Monthlys
    python3 sync_usb.py --months "March 26" "Feb 26" # Sync specific months
    python3 sync_usb.py --dry                        # Preview only
    python3 sync_usb.py --usb /custom/path           # Override target
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PROJECT_DIR = Path(__file__).parent
PLAYLISTS_DIR = PROJECT_DIR / "public" / "playlists"
INDEX_PATH = PLAYLISTS_DIR / "_index.json"

# YouTube now 403s plain yt-dlp, so downloads need a cookies file. Exported from
# Chrome to a keychain-independent path so launchd jobs can read it headlessly:
#   yt-dlp --cookies-from-browser chrome --cookies <path> --skip-download <url>
COOKIES_PATH = Path.home() / ".config" / "pyaar-radio" / "yt-cookies.txt"

# Make pyaar_drives importable
sys.path.insert(0, str(PROJECT_DIR))
from pyaar_drives import get_write_root  # noqa: E402


def default_target() -> tuple[str | None, str | None]:
    """Resolve default sync target: V3 PYAAR.Radio/Monthlys when V3 mounted,
    V1 PYAAR.Radio/Monthlys as staging fallback when V3 isn't.

    Returns (path_string, role) or (None, None) if neither drive available.
    Role is 'v3' (canonical) or 'v1' (staged — uplift later).
    """
    try:
        root, role = get_write_root()
    except RuntimeError:
        return None, None
    return str(root / "PYAAR.Radio" / "Monthlys"), role
SOULSEEK_DIR = Path.home() / "Documents/Projects/03-music-audio/soulseek"
BATCH_GRAB = SOULSEEK_DIR / "slskd" / "batch_grab.py"
COMPLETE_DIR = SOULSEEK_DIR / "downloads" / "complete"

# Month name → number mapping (including creative spellings)
MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
    "mirch": 3, "feeb": 2, "febyouary": 2, "jooli": 7, "joon": 6,
    "apreel": 4, "aprul": 4, "agust": 8, "ock": 10, "okt": 10,
    "sept": 9, "simptember": 9, "decembrrr": 12, "novemburr": 11, "mai": 5,
    "juun": 6, "deck": 12, "murch": 3, "march": 3, "june": 6,
    "july": 7, "august": 8, "april": 4, "november": 11, "september": 9,
    "october": 10, "february": 2, "january": 1, "december": 12,
}

MONTH_RE = re.compile(r"^(\w+)\s*['‘’]?(\d{2})\b", re.IGNORECASE)
MONTH_NAMES = {
    1: "January", 2: "February", 3: "March", 4: "April", 5: "May", 6: "June",
    7: "July", 8: "August", 9: "September", 10: "October", 11: "November", 12: "December",
}


def parse_archive_date(title):
    """Parse month/year from playlist title. Returns (year, month) or None."""
    m = MONTH_RE.match(title.strip())
    if not m:
        return None
    month_key = m.group(1).lower()
    month = MONTH_MAP.get(month_key)
    if not month:
        return None
    year = int(m.group(2)) + 2000
    return (year, month)


def get_archive_playlists(index_path, filter_months=None):
    """Get all archive (month/year) playlists, sorted newest first."""
    with open(index_path) as f:
        data = json.load(f)

    playlists = []
    for p in data["playlists"]:
        date = parse_archive_date(p["title"])
        if date:
            playlists.append({
                "playlistId": p["playlistId"],
                "title": p["title"].strip(),
                "trackCount": p["trackCount"],
                "year": date[0],
                "month": date[1],
            })

    # Filter if specific months requested
    if filter_months:
        filter_set = set(m.lower() for m in filter_months)
        playlists = [p for p in playlists if p["title"].lower() in filter_set]

    playlists.sort(key=lambda p: (p["year"], p["month"]), reverse=True)
    return playlists


def get_usb_folder(usb_base, year, month, title, flat=False):
    """Get or create the target folder for a playlist.

    `flat=True` uses the simple YYYY-MM (Month) format for every year — the
    V3 PYAAR.Radio/Monthlys convention (also V1's old layout). The non-flat
    branch is legacy for the old PRAHLOUD/Lexar drive layout."""
    if flat:
        return Path(usb_base) / f"{year}-{month:02d} ({MONTH_NAMES[month]})"
    if year >= 2026:
        # Legacy PRAHLOUD format: 2026/March 26
        folder = Path(usb_base) / str(year) / title
    elif year == 2025:
        # Legacy PRAHLOUD: 2025 lives under prahloud 2025/
        folder = Path(usb_base) / "prahloud 2025" / f"{year}-{month:02d} ({MONTH_NAMES[month]})"
    else:
        # Legacy PRAHLOUD: pre-2025 top-level
        folder = Path(usb_base) / f"{year}-{month:02d} ({MONTH_NAMES[month]})"

    return folder


def get_existing_tracks(folder):
    """Get map of normalized stem → full filepath for tracks on USB."""
    if not folder.exists():
        return {}
    result = {}
    for f in os.listdir(folder):
        fp = folder / f
        if fp.is_file():
            result[normalize(Path(f).stem)] = fp
    return result


# Quality tiers (higher = better)
QUALITY_FLAC = 3      # FLAC/ALAC/WAV/AIFF — lossless
QUALITY_320 = 2       # 320kbps+ MP3/AAC
QUALITY_LOW = 1       # anything below 320kbps
QUALITY_UNKNOWN = 0


def check_quality(filepath):
    """Check audio quality of a file. Returns (tier, details_string)."""
    try:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries",
             "format=format_name,bit_rate", "-of", "csv=p=0", str(filepath)],
            capture_output=True, text=True, timeout=10
        )
        parts = r.stdout.strip().split(",")
        if len(parts) < 2:
            return QUALITY_UNKNOWN, "unknown"

        fmt = parts[0].lower()
        bitrate = int(parts[1]) // 1000 if parts[1].isdigit() else 0

        if "flac" in fmt or "alac" in fmt or "wav" in fmt or "aiff" in fmt:
            return QUALITY_FLAC, f"lossless ({fmt})"
        elif bitrate >= 310:
            return QUALITY_320, f"{bitrate}kbps {fmt}"
        elif bitrate > 0:
            return QUALITY_LOW, f"{bitrate}kbps {fmt}"
        else:
            # m4a/aac from yt-dlp often don't report bitrate cleanly
            ext = Path(filepath).suffix.lower()
            if ext in (".m4a", ".aac", ".opus", ".webm"):
                return QUALITY_LOW, f"lossy ({ext})"
            return QUALITY_UNKNOWN, "unknown"
    except Exception:
        return QUALITY_UNKNOWN, "error"


def normalize(s):
    """Normalize string for fuzzy matching — strip punctuation, collapse whitespace."""
    s = s.lower()
    # Normalize unicode punctuation (fullwidth chars, smart quotes, etc.)
    for old, new in [("？", "?"), ("⧸", "/"), ("\u2019", "'"), ("\u2018", "'"), ("\u201c", '"'), ("\u201d", '"')]:
        s = s.replace(old, new)
    # Strip common punctuation
    s = re.sub(r"[^\w\s]", "", s)
    return " ".join(s.split())


def find_track_on_usb(track, existing):
    """Find a track on USB. Returns filepath if found, None if missing.
    existing is a dict of {normalized_stem: filepath}."""
    title_norm = normalize(track["title"])
    artist_norm = normalize(track["artist"].split(";")[0])
    title_words = [w for w in title_norm.split() if len(w) > 2]

    for f_norm, filepath in existing.items():
        # Direct substring match
        if title_norm[:15] in f_norm or (len(artist_norm) > 3 and artist_norm[:10] in f_norm):
            return filepath
        # Word-based match — if 2+ significant title words appear in filename
        if title_words and sum(1 for w in title_words if w in f_norm) >= min(2, len(title_words)):
            return filepath
    return None


def clean_query(artist, title):
    """Build a Soulseek search query from artist + title."""
    artist = artist.split(";")[0].strip()
    title = re.sub(r"\s*\(feat\..*?\)", "", title)
    title = re.sub(r"\s*\[.*?\]", "", title)
    for ch in ["/", "\\", '"', "'", "?", "!"]:
        artist = artist.replace(ch, " ")
        title = title.replace(ch, " ")
    return f"{artist} {title}".strip()


def copy_as_320(src, dest_folder, filename):
    """Copy audio file to dest. If FLAC/lossless, convert to 320kbps MP3 to save space."""
    src = Path(src)
    ext = src.suffix.lower()

    if ext in (".flac", ".alac", ".wav", ".aiff"):
        # Convert to 320kbps MP3
        mp3_name = Path(filename).stem + ".mp3"
        dest = dest_folder / mp3_name
        try:
            subprocess.run([
                "ffmpeg", "-i", str(src), "-ab", "320k", "-map_metadata", "0",
                "-y", str(dest)
            ], capture_output=True, timeout=60)
            if dest.exists() and dest.stat().st_size > 0:
                return dest
        except Exception:
            pass
        # Fallback: copy as-is if conversion fails
        dest = dest_folder / filename
        shutil.copy2(src, dest)
        return dest
    else:
        dest = dest_folder / filename
        shutil.copy2(src, dest)
        return dest


def download_soulseek(queries):
    """Run batch_grab.py for a list of queries. Returns set of new files.

    Soulseek can be slow for obscure tracks. If the batch times out or errors,
    we keep going (yt-dlp fallback in sync_playlist handles whatever Soulseek
    missed) — don't let a stuck search crash the whole sync.
    """
    if not queries or not BATCH_GRAB.exists():
        return set()

    before = set(os.listdir(COMPLETE_DIR)) if COMPLETE_DIR.exists() else set()

    # Kill stale nicotine
    subprocess.run(["pkill", "-f", "nicotine"], capture_output=True)
    import time; time.sleep(2)

    cmd = [sys.executable, "-u", str(BATCH_GRAB)] + queries
    print(f"  Soulseek: searching {len(queries)} tracks (60s timeout)...")
    try:
        # 60s is a deliberate small budget — we'd rather give up on Soulseek
        # quickly and let yt-dlp handle it than block the whole sync. Use
        # --no-soulseek (or PYAAR_NO_SOULSEEK=1) to skip Soulseek entirely.
        subprocess.run(cmd, timeout=60, capture_output=True)
    except subprocess.TimeoutExpired:
        print("  Soulseek timed out (>60s) — yt-dlp fallback will pick up the rest")
        # Kill the stuck nicotine so it doesn't tie up resources
        subprocess.run(["pkill", "-f", "nicotine"], capture_output=True)
    except Exception as e:
        print(f"  Soulseek failed: {e} — yt-dlp fallback will pick up the rest")
        subprocess.run(["pkill", "-f", "nicotine"], capture_output=True)

    after = set(os.listdir(COMPLETE_DIR)) if COMPLETE_DIR.exists() else set()
    return after - before


def download_ytdlp(video_id, name, dest_folder):
    """Download a track via yt-dlp as MP3."""
    safe_name = name.replace("/", "-").replace("$", "S")[:80]
    dest = dest_folder / f"{safe_name}.mp3"

    if dest.exists():
        return True

    with tempfile.TemporaryDirectory() as tmpdir:
        outpath = os.path.join(tmpdir, f"{safe_name}.mp3")
        # YouTube 403s plain yt-dlp; pass the cookies file (and -f bestaudio,
        # which the cookie'd formats require) when it exists.
        cmd = ["yt-dlp", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
        if COOKIES_PATH.exists():
            cmd += ["--cookies", str(COOKIES_PATH), "-f", "bestaudio"]
        cmd += ["-o", outpath, f"https://music.youtube.com/watch?v={video_id}"]
        # A single slow/stuck download must not crash the whole sync — catch the
        # timeout (and any subprocess error) and report the track as failed so
        # the loop moves on to the next track and the remaining months still run.
        try:
            subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        except (subprocess.TimeoutExpired, OSError):
            return False

        if os.path.exists(outpath):
            shutil.copy2(outpath, dest)
            return True
    return False


def sync_playlist(playlist, usb_base, dry_run=False, flat=False, no_soulseek=False, missing_only=False):
    """Sync a single playlist to USB. Returns (downloaded, upgraded, failed, skipped) counts."""
    playlist_path = PLAYLISTS_DIR / f"{playlist['playlistId']}.json"
    if not playlist_path.exists():
        print(f"  Playlist JSON not found: {playlist_path}")
        return 0, 0, 0, 0

    with open(playlist_path) as f:
        data = json.load(f)

    folder = get_usb_folder(usb_base, playlist["year"], playlist["month"], playlist["title"], flat=flat)
    existing = get_existing_tracks(folder)

    # Categorize tracks: missing, upgradeable, or good
    missing = []       # not on USB at all
    upgradeable = []   # on USB but low quality
    good = 0           # on USB and already HQ

    for t in data["tracks"]:
        match = find_track_on_usb(t, existing)
        if match is None:
            missing.append((t, None))
        else:
            quality, desc = check_quality(match)
            if quality >= QUALITY_320:
                good += 1
            else:
                upgradeable.append((t, match, quality, desc))

    if missing_only and upgradeable:
        print(f"  (missing-only: leaving {len(upgradeable)} existing lower-quality track(s) untouched)")
        upgradeable = []

    need_download = missing + [(t, old_path) for t, old_path, q, d in upgradeable]

    if not need_download and not upgradeable:
        print(f"  All {len(data['tracks'])} tracks present and HQ")
        return 0, 0, 0, good

    status_parts = []
    if missing:
        status_parts.append(f"{len(missing)} missing")
    if upgradeable:
        status_parts.append(f"{len(upgradeable)} upgradeable")
    print(f"  {' + '.join(status_parts)} of {len(data['tracks'])} tracks ({good} already HQ)")

    if dry_run:
        for t, _ in missing:
            print(f"    [NEW] {t['artist'].split(';')[0]} - {t['title']}")
        for t, old_path, q, desc in upgradeable:
            print(f"    [UPGRADE {desc}] {t['artist'].split(';')[0]} - {t['title']}")
        return 0, 0, 0, good

    # Create folder
    folder.mkdir(parents=True, exist_ok=True)

    # Collect all tracks that need Soulseek attempts
    all_needed = [(t, old_path) for t, old_path in missing] + [(t, old_path) for t, old_path, q, d in upgradeable]
    if no_soulseek:
        print("  (skipping Soulseek per --no-soulseek; yt-dlp will handle everything)")
        new_files = set()
    else:
        queries = [clean_query(t["artist"], t["title"]) for t, _ in all_needed]
        new_files = download_soulseek(queries)

    # Process results
    downloaded = 0
    upgraded = 0
    still_needed = []

    for t, old_path in all_needed:
        title_lower = t["title"].lower()
        artist_lower = t["artist"].split(";")[0].lower()
        copied = False

        for f in new_files:
            if title_lower[:12] in f.lower() or (len(artist_lower) > 3 and artist_lower[:8] in f.lower()):
                src = COMPLETE_DIR / f
                if src.exists():
                    # Check that the new file is actually better
                    new_quality, new_desc = check_quality(src)
                    if old_path and new_quality > QUALITY_LOW:
                        # Upgrade: remove old, copy new as 320 MP3
                        if old_path.exists():
                            old_path.unlink()
                        dest = copy_as_320(src, folder, f)
                        upgraded += 1
                        print(f"    UPGRADED: {dest.name} ({new_desc} → 320mp3)")
                    elif not old_path:
                        # New track
                        dest = copy_as_320(src, folder, f)
                        downloaded += 1
                        print(f"    Soulseek: {dest.name}")
                    copied = True
                    break

        if not copied:
            still_needed.append((t, old_path))

    # yt-dlp fallback — only for missing tracks (not upgrades, yt-dlp is lossy)
    failed = 0
    for t, old_path in still_needed:
        if old_path:
            # Already has a file, just not HQ — skip yt-dlp (won't improve quality)
            continue

        if not t.get("videoId"):
            failed += 1
            print(f"    SKIP (no videoId): {t['artist']} - {t['title']}")
            continue

        name = f"{t['artist'].split(';')[0]} - {t['title']}"
        print(f"    yt-dlp: {name}...", end=" ", flush=True)
        if download_ytdlp(t["videoId"], name, folder):
            downloaded += 1
            print("OK")
        else:
            failed += 1
            print("FAIL")

    return downloaded, upgraded, failed, good


def main():
    parser = argparse.ArgumentParser(description="Sync monthly archive playlists from YT Music")
    parser.add_argument("--months", nargs="*", help="Specific months to sync (e.g. 'March 26' 'Feb 26')")
    parser.add_argument("--dry", action="store_true", help="Preview only, don't download")
    parser.add_argument("--usb", default=None,
                        help="Override target folder (default: V3 PYAAR.Radio/Monthlys)")
    parser.add_argument("--flat", action="store_true",
                        help="Flat YYYY-MM (Month) layout for every year (V3 Monthlys convention)")
    parser.add_argument("--no-soulseek", action="store_true",
                        help="Skip Soulseek entirely; use yt-dlp only. Useful when Soulseek/nicotine is "
                             "unavailable or known-broken. Also enabled via PYAAR_NO_SOULSEEK=1 env var.")
    parser.add_argument("--missing-only", action="store_true",
                        help="Only download genuinely-missing tracks; never re-download or replace existing "
                             "files (skips the 'upgradeable' pass). Restore gaps without touching the library.")
    args = parser.parse_args()

    # Env-var override (handy for LaunchAgent contexts where flags aren't easy)
    if os.environ.get("PYAAR_NO_SOULSEEK"):
        args.no_soulseek = True

    if not INDEX_PATH.exists():
        print(f"Playlist index not found: {INDEX_PATH}")
        print("Run sync_playlists.py first.")
        sys.exit(1)

    if args.usb:
        target = args.usb
        target_role = "override"
    else:
        target, target_role = default_target()
        if target is None:
            print("Neither V3 nor V1 mounted/configured. Plug in a drive, edit "
                  "~/.config/pyaar-sync/drives.json, or pass --usb /path/to/target.")
            sys.exit(1)
        if target_role == "v1":
            print(f"⚠️  V3 not mounted — staging downloads on V1 ({target}).")
            print("   Run `uplift` after V3 reconnects to promote to master.\n")

    usb_base = Path(target)
    if not usb_base.exists():
        try:
            usb_base.mkdir(parents=True, exist_ok=True)
        except Exception as e:
            print(f"Target not accessible: {usb_base} ({e})")
            sys.exit(1)

    playlists = get_archive_playlists(INDEX_PATH, args.months)
    if not playlists:
        print("No archive playlists found.")
        sys.exit(1)

    print(f"{'[DRY RUN] ' if args.dry else ''}Syncing {len(playlists)} archive playlists to {usb_base}\n")

    total_dl, total_up, total_fail, total_skip = 0, 0, 0, 0
    for p in playlists:
        print(f"{'─' * 50}")
        print(f"{p['title']} ({p['trackCount']} tracks)")
        dl, up, fail, skip = sync_playlist(p, usb_base, args.dry, flat=args.flat,
                                            no_soulseek=args.no_soulseek, missing_only=args.missing_only)
        total_dl += dl
        total_up += up
        total_fail += fail
        total_skip += skip

    print(f"\n{'═' * 50}")
    parts = [f"New: {total_dl}"]
    if total_up:
        parts.append(f"Upgraded: {total_up}")
    parts.append(f"Failed: {total_fail}")
    parts.append(f"Already HQ: {total_skip}")
    print(f"DONE — {' | '.join(parts)}")


if __name__ == "__main__":
    main()
