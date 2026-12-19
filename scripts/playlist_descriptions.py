#!/usr/bin/env python3
"""Give every YouTube Music playlist that feeds a radio channel a useful description.

Opening one of these playlists in YouTube Music should say what it is and what to expect:
what the channel is, what it sounds like (its most common genres), how the songs were
chosen, and where it plays on the radio. Built from the channel registry, never typed:

  line 1   the channel's blurb, or the first sentences of its bio (labels, shows)
  line 2   "Sounds like: ..." the most common genres of its songs
           (public/data/channel-genres/<id>.json, else the masterlist's genres for the
           songs it shares with the library; left out when too few songs have genres)
  line 3   how it was curated, in short (the first sentences of the channel's curation note)
  line 4   the radio link

    python scripts/playlist_descriptions.py                    # dry run: print what would change
    python scripts/playlist_descriptions.py --only hyperdub    # one channel
    python scripts/playlist_descriptions.py --apply            # write to YouTube Music

Writing is a YouTube Music write, so one writer at a time:
    python scripts/ytm_lock.py run -- python scripts/playlist_descriptions.py --apply
Only the description changes (same id, title, songs, privacy), and a playlist whose
description is already right is skipped. Needs browser.json.
"""
import csv, json, os, re, sys, time
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APPLY = "--apply" in sys.argv
ONLY = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None
SITE = "https://radio.pyaarproject.org/?tab=channels#ch="
MAX = 900            # characters; well inside YouTube's limit, short enough to read
MIN_GENRE_SONGS = 12 # songs with a genre before "Sounds like" is trusted
MIN_GENRE_SHARE = 0.05   # crates share few songs with the library; a small sample still shows the lane


def J(rel, default=None):
    try:
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


UPPER = {"idm": "IDM", "uk": "UK", "edm": "EDM", "r&b": "R&B", "rnb": "RnB", "dnb": "DnB", "us": "US", "nyc": "NYC", "lo-fi": "Lo-fi"}


def nice(genre):
    """Library genres are lowercase ("uk funky", "idm"): capitalise them, keeping acronyms."""
    g = genre.strip()
    if not g.islower():
        return g
    return " ".join(UPPER.get(w, w.capitalize()) for w in g.split())


def sentences(text, limit):
    """Whole sentences from the start of `text`, up to `limit` characters."""
    out = ""
    for s in re.split(r"(?<=[.!?])\s+", (text or "").strip()):
        if out and len(out) + len(s) + 1 > limit:
            break
        out = (out + " " + s).strip()
    return out if len(out) <= limit else out[:limit].rsplit(" ", 1)[0] + "..."


def sounds_like(c, vids, library_genres):
    per_song = J(f"public/data/channel-genres/{c['id']}.json")
    if isinstance(per_song, dict) and per_song:
        tagged = [g for g in per_song.values() if g]
    else:
        tagged = [library_genres[v][:3] for v in vids if v in library_genres]
    if len(tagged) < MIN_GENRE_SONGS or len(tagged) < MIN_GENRE_SHARE * max(1, len(vids)):
        return ""
    top = [g for g, _ in Counter(g for gs in tagged for g in gs).most_common(5)]
    return "Sounds like: " + ", ".join(top) + "."


def same(read_back, text):
    """YouTube Music returns a long description cut short and ending "...", so a stored
    description matches when it is the text, or the start of it."""
    a, b = (read_back or "").strip(), text.strip()
    return a == b or (a.endswith("...") and len(a) > 40 and b.startswith(a[:-3].rstrip()))


def describe(c, bios, library_genres):
    vids = []
    for p in [c["playlistId"], *(c.get("parts") or [])]:
        vids += [t.get("videoId") for t in (J(f"public/playlists/{p}.json", {}) or {}).get("tracks", [])]
    bio = (bios.get(c["id"]) or {}).get("bio", "")
    what = sentences(bio, 320) if bio else (c.get("blurb") or c["name"]).rstrip(".") + "."
    how = sentences(c.get("curation", ""), 300)
    if how.startswith(what.rstrip(".")):       # the blurb and the curation note open the same way: say it once
        what = ""
    lines = [what, sounds_like(c, vids, library_genres), ("How it was curated: " + how) if how else "",
             f"Pyaar Radio channel: {SITE}{c['id']}"]
    text = "\n\n".join(x for x in lines if x).replace("—", ", ")
    return text[:MAX]


def main():
    channels = [c for c in J("public/data/channels.json")["channels"] if c.get("playlistId")]
    if ONLY:
        channels = [c for c in channels if c["id"] == ONLY]
    bios = J("public/data/channel-bios.json", {})
    library_genres = {}
    with open(os.path.join(ROOT, "public", "data", "masterlist.csv"), encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            if r.get("Video ID") and (r.get("Genres") or "").strip():
                library_genres[r["Video ID"]] = [nice(g) for g in r["Genres"].split(",") if g.strip()]

    yt = None
    if APPLY or "--check" in sys.argv:
        from ytmusicapi import YTMusic
        yt = YTMusic(os.path.join(ROOT, "browser.json"))

    changed = unchanged = failed = 0
    for c in channels:
        base = describe(c, bios, library_genres)
        pids = [c["playlistId"], *(c.get("parts") or [])]
        for n, pid in enumerate(pids, 1):
            text = base if len(pids) == 1 else f"Part {n} of {len(pids)}. " + base
            if not yt:
                print(f"\n=== {c['id']} ({pid}) ===\n{text}")
                continue
            try:
                current = (yt.get_playlist(pid, limit=1).get("description") or "").strip()
            except Exception as e:
                failed += 1
                print(f"!! {c['id']} {pid}: cannot read ({str(e)[:80]})", flush=True)
                continue
            if same(current, text):
                unchanged += 1
                continue
            if not APPLY:
                print(f"would update {c['id']} ({pid})", flush=True)
                changed += 1
                continue
            try:
                yt.edit_playlist(pid, description=text)
                time.sleep(1.5)
                got = (yt.get_playlist(pid, limit=1).get("description") or "").strip()
                if not same(got, text):
                    failed += 1
                    print(f"!! {c['id']} {pid}: verify failed, description is now {got[:60]!r}", flush=True)
                else:
                    changed += 1
                    print(f"ok {c['id']} ({pid})", flush=True)
            except Exception as e:
                failed += 1
                print(f"!! {c['id']} {pid}: {str(e)[:100]}", flush=True)
            time.sleep(1.0)
    if yt:
        print(f"\n{'updated' if APPLY else 'would update'} {changed}, already right {unchanged}, failed {failed}", flush=True)
    else:
        print(f"\ndry run: {sum(1 + len(c.get('parts') or []) for c in channels)} playlists (use --apply to write)")


if __name__ == "__main__":
    main()
