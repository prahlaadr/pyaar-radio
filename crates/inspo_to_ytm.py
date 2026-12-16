#!/usr/bin/env python3
"""
Build per-artist "[sync][<Artist>]" YouTube Music playlists from each artist's
Inspo list on the Crate Maker page. The [sync] prefix is what the YTM->V3
drive-sync keys on, so every artist's influences land on the hard drive.

Pulls each crate CSV from Drive (rclone gdrive: by file-ID), keeps Category=Inspo,
resolves each track via YTM search with artist+title verification (skips, never
substitutes, on no confident match), then (re)creates the "[sync][<Artist>]"
playlist on the Pyaar Radio account.

Deps: rclone (remote `gdrive:`), ytmusicapi, browser.json in CWD (run from pyaar-radio).

Usage (run from ~/Projects/01-web-apps/pyaar-radio so browser.json resolves):
    python ~/Projects/03-music-audio/crate-maker/inspo_to_ytm.py            # all artists
    python ~/Projects/03-music-audio/crate-maker/inspo_to_ytm.py ben_ufo    # one artist
"""
import csv, json, os, re, socket, subprocess, sys, time
from ytmusicapi import YTMusic

socket.setdefaulttimeout(60)  # ytmusicapi/requests have no default timeout; stop empty-response hangs

# stem -> (drive_file_id, display name)
ARTISTS = {
    "zack_fox":    ("16ccb60jKdZO1ZFmF_aN03XcZph46lRU9", "Zach Fox"),   # Nov-5 refresh (display keeps 'Zach' = live playlist)
    "caribou":     ("1WI33x13RQWDIMWaKX33Q2Cyo6AQ7mdHq", "Caribou"),    # Nov-5 refresh
    "mia_koden":   ("15sel6vKLoM6-3dwXsSbHtYdZsP3WEHs2", "Mia Koden"),  # Nov-5 refresh
    "bonobo":      ("1L8DAJfbwuSRNc84jhq0mVig-rvPFI-qO", "Bonobo"),     # Nov-5 refresh
    "ivy_lab":     ("1tz9-UcaxLRxYlwWn8Dxz4fIuQSaVT3Zg", "Ivy Lab"),
    "ben_ufo":     ("15E1Kf_aRU_W2CXprltXHsd7RgfxLC5sN", "Ben UFO"),
    "baalti":      ("1r_KYSG1-N4P3FE3w4MlwKtI1FMzZOfeE", "Baalti"),
    "anish_kumar": ("1MsXdRRsCcLe2eCbT26XZuPmggWympYih", "Anish Kumar"),
    "sbtrkt":      ("18ak6SmmPEuFIaOUYh5un1RejhWTgaAFm", "SBTRKT"),
    "dj_swisha":   ("1DRGqxoOXVFNcHGXqjzNo9m5C0vrt91BE", "DJ Swisha"),
    "mala":        ("1Yc3XdAuBvxeDKMRcIT9bH9x7kYSkbPH6", "Mala"),
    # added Oct 2026 (Four Tet / Nina Kraviz / Soulection + Afro genre crew)
    "four_tet":    ("1BJ6rdsKuuR2hEQp5J06e-IUDJfkwQ4s4", "Four Tet"),
    "nina_kraviz": ("1FyVbsN-xODuyQvVx_10QsDKi_sd1yO38", "Nina Kraviz"),
    "soulection":  ("1qKaBjBu77yZVLhzIksK0T_prvU7T17l5", "Soulection"),
    "vanyfox":     ("1Bb2SF1kM49eh-rbmj_v8cl5yWYn-v-zO", "Vanyfox"),
    "sango":       ("1X_a6LxlXsZ48Ti6mfYaNgcCJ7iDU4QlZ", "Sango"),
    "vhoor":       ("17_5Qh8pCRzN5nDpMNubN1fDUJTyjslJz", "Vhoor"),
    "danifox":     ("1qfDAPis00ZUWV19lLoPKQOeI8-WcjY7-", "Danifox"),
    "lycox":       ("19_lpQkjP_40W9ugIcPePdrH2WnTvTnvG", "Lycox"),
    "enchufada":   ("1T4rpc-0Ja5VNoBV8JqyjVE0FO59oHZmv", "Enchufada"),
    "branko":      ("1UhMkD8icTukIf_fnN9Ww52Hlrj6YpplJ", "Branko"),
    "sirene":      ("1MYRaYA0EOM-2awDWaALXNvqemIagK7aC", "Sirene"),
    # added Nov 2026
    "public_service": ("1OEDgSzGQxjoFv4ggoUCkDOPwyQAudRDG", "Public Service"),
    "villager":       ("1nI1NKbS1dMY6fENCW2UV-7DeOQOQUKz4", "Villager"),
}

yt = YTMusic("browser.json")


def norm(s):
    return [t for t in re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split() if t]


# --- persistent resolution cache: each artist|title is searched on YTM only once, ever ---
CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "resolve_cache.json")
try:
    _CACHE = json.load(open(CACHE_PATH))
except Exception:
    _CACHE = {}
_MISSING = object()
_CACHE_DIRTY = 0
RETRY_MISSES = os.environ.get("RETRY_MISSES") == "1"  # re-search cached non-matches


def cache_flush():
    try: json.dump(_CACHE, open(CACHE_PATH, "w"))
    except Exception: pass


def resolve(title, artist):
    """artist+title -> videoId (or None). Cached; a cached None means 'confirmed no match'."""
    key = " ".join(norm(artist)) + "|" + " ".join(norm(title))
    cached = _CACHE.get(key, _MISSING)
    if cached is not _MISSING and not (RETRY_MISSES and cached is None):
        return cached
    q = f"{title} {artist}".strip()
    res = None
    for _ in range(2):
        try:
            res = yt.search(q, filter="songs", limit=5); break
        except Exception:
            time.sleep(1.0)
    if not res:
        # None = API failure; [] = almost always a throttled call (a real song search
        # nearly never returns nothing). Do NOT cache either as "no match", or a
        # throttled burst poisons the cache (Dec 2026: Mala/DJ Swisha lost ~650 songs).
        return None
    time.sleep(0.2)  # pace only real searches; cache hits above return instantly
    at, tt = set(norm(artist)), set(norm(title))
    found = None
    for r in res:
        vid = r.get("videoId")
        if not vid:
            continue
        ra = set(norm(" ".join(a.get("name", "") for a in r.get("artists", []))))
        rt = set(norm(r.get("title", "")))
        if ((not at) or (at & ra)) and ((not tt) or (tt & rt)):
            found = vid; break
    _CACHE[key] = found
    global _CACHE_DIRTY
    _CACHE_DIRTY += 1
    if _CACHE_DIRTY % 100 == 0:
        cache_flush()
    return found


LIMIT = 5000  # YouTube playlist hard cap: past it, the crate spills into "<base> Part 2", "Part 3", ...


def api_retry(fn, *a, tries=6, **k):
    """Retry a ytmusicapi call through transient empty responses ('Expecting value')."""
    for i in range(tries):
        try:
            return fn(*a, **k)
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(4 * (i + 1))


def library_map():
    # limit=None: the account has 240+ playlists; a 200 cap could miss an existing
    # [sync] playlist and make publish() create a duplicate.
    return {p.get("title", ""): p.get("playlistId") for p in api_retry(yt.get_library_playlists, limit=None)}


def _ok(r):
    return (r.get("status") if isinstance(r, dict) else r) == "STATUS_SUCCEEDED"


def _add_all(pid, vids):
    """Add vids, checking every response (YouTube Music rejects a whole batch without
    raising if one id is unplayable). A failed batch is retried one id at a time.
    Returns the list of ids YouTube Music accepted."""
    got = []
    for b in range(0, len(vids), 100):
        chunk = vids[b:b + 100]
        try:
            ok = _ok(api_retry(yt.add_playlist_items, pid, chunk, duplicates=True))
        except Exception:
            ok = False
        if ok:
            got += chunk
        else:
            for v in chunk:
                try:
                    if _ok(api_retry(yt.add_playlist_items, pid, [v], duplicates=True, tries=3)): got.append(v)
                except Exception:
                    pass
                time.sleep(0.5)
        time.sleep(0.5)
    return got


def _live_ids(pid, tries=5):
    """Every videoId currently in a playlist, or None if a complete read can't be had.
    Complete = as many rows as trackCount, or two identical reads in a row (YouTube
    Music sometimes counts an entry it never returns, e.g. a deleted video)."""
    prev = None
    for i in range(tries):
        try:
            p = yt.get_playlist(pid, limit=None)
            tr = p.get("tracks", [])
            got = [t["videoId"] for t in tr if t.get("videoId")]
            if len(tr) >= (p.get("trackCount") or 0) or got == prev:
                return got
            prev = got
        except Exception:
            pass
        time.sleep(8 * (i + 1))
    return None


TAG = " [radio]"   # every playlist that feeds a radio channel ends with this (search "[radio]" in YTM)


def _part_title(base, n):
    return (base if n == 1 else f"{base} Part {n}") + TAG


def find_part(lib, base, n):
    """Playlist id for part n of base: the tagged title, or the pre-tag title."""
    t = _part_title(base, n)
    return lib.get(t) or lib.get(t[:-len(TAG)])


def publish(base, ids):
    """ADDITIVE sync of ids into [sync] playlists of up to LIMIT songs each.
    Part 1 keeps the plain base title; past the cap songs spill into "<base> Part 2", ...
    Existing playlists are never deleted or recreated, so their ids (radio channels,
    Notion labels) stay stable and nothing already in them can be lost. Only ids not
    already present are added (so duplicates=True is safe and avoids the silent-drop of
    overlapping batches). If a live playlist can't be read completely, raise instead of
    adding blind. Songs removed from a crate are NOT removed from the playlist.
    Returns [(title, pid), ...] in part order."""
    lib = library_map()
    parts = []
    n = 1
    while find_part(lib, base, n):
        parts.append([_part_title(base, n), find_part(lib, base, n), None]); n += 1
    have = set()
    for p in parts:
        live = _live_ids(p[1])
        if live is None:
            raise RuntimeError(f"could not read {p[0]} completely; skipped (no blind adds)")
        p[2] = len(live); have.update(live)
    new = [v for v in dict.fromkeys(ids) if v not in have]
    # songs the owner had removed from these playlists (data/quarantine.csv) are never re-added
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sources"))
    try:
        from core import quarantined
        q_all = quarantined(); deny = set().union(*[q_all.get(p[1], set()) for p in parts]) if parts else set()
    except Exception:
        deny = set()
    new = [v for v in new if v not in deny]
    i, added = 0, []
    for p in parts:                                   # top up existing parts first
        room = LIMIT - p[2]
        if room > 0 and i < len(new):
            got = _add_all(p[1], new[i:i + room]); added += got; p[2] += len(got); i += room
    while i < len(new) or not parts:                  # then spill into new parts
        title = _part_title(base, len(parts) + 1)
        pid = api_retry(yt.create_playlist, title, "Crate Maker inspo sync" + ("" if not parts else f" (part {len(parts) + 1})"))
        chunk = new[i:i + LIMIT]
        got = _add_all(pid, chunk); added += got; parts.append([title, pid, len(got)]); i += LIMIT
        if not new: break
    failed = len(new) - len(added)
    print(f"  {base}: +{len(added)} added across {len(parts)} part(s)"
          + (f", {failed} rejected by YouTube Music (unplayable?)" if failed else ""), flush=True)
    return [(t, p) for t, p, _ in parts]


def resolve_inspo(stem):
    """Pull crate, resolve its Inspo rows to deduped video ids. Returns (ids, n_rows, n_missed)."""
    fid, name = ARTISTS[stem]
    local = f"/tmp/{stem}_crate.csv"
    subprocess.run(["rclone", "backend", "copyid", "gdrive:", fid, local],
                   check=True, capture_output=True, text=True)
    rows = [r for r in csv.DictReader(open(local, encoding="utf-8")) if r.get("Category") == "Inspo"]
    ids, miss = [], 0
    for r in rows:
        vid = resolve(r["Title"], r["Artist"])
        if vid and vid not in ids:
            ids.append(vid)
        elif not vid:
            miss += 1
    cache_flush()
    return ids, len(rows), miss


def build(stem):
    fid, name = ARTISTS[stem]
    ids, nrows, miss = resolve_inspo(stem)
    parts = publish(f"[sync][{name}]", ids)
    pct = 100 * len(ids) // max(nrows, 1)
    print(f"[sync][{name}]: {len(ids)}/{nrows} matched ({pct}%), {miss} missed, "
          f"{len(parts)} playlist(s): {[t for t,_ in parts]}", flush=True)


def main():
    want = sys.argv[1:] or list(ARTISTS)
    for stem in want:
        if stem not in ARTISTS:
            print(f"skip unknown: {stem}"); continue
        try:
            build(stem)
        except Exception as e:
            print(f"[sync][{ARTISTS[stem][1]}]: FAILED - {e}", flush=True)
    cache_flush()


if __name__ == "__main__":
    main()
