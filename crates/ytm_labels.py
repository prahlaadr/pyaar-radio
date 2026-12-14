#!/usr/bin/env python3
"""Label each Crate Maker toggle with the YouTube Music playlist it feeds, so
anyone reading the page knows where each crate is saved.

Each crate toggle gets one paragraph inside it:
    🎧 YouTube Music: [sync][Caribou] (link) · radio channel: Caribou
Re-running updates the line in place (rebuilds give a playlist a new id).
build_from_page.py calls label_toggle() after every rebuild; run this file to
(re)label every crate from pyaar-radio's channels.json.

    python ytm_labels.py            # label all crates
Env: NOTION_API_TOKEN
"""
import json, os

import merge_inbox as m

CHANNELS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data", "channels.json")
INDEX = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "playlists", "_index.json")
PREFIX = "🎧 YouTube Music: "
BUILT = "🧩 Built from: "
YTM = "https://music.youtube.com/playlist?list="
# What each playlist is assembled from. Default: the toggle's own Inspo CSV.
# (text, url) pieces; url None = plain text.
DEFAULT_BUILD = [("this toggle's Inspo CSV, each row matched on YouTube Music (no match = left out; past 5,000 songs it continues in Part 2, Part 3, ...)", None)]
ARTISTS_CSV = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data", "artists.csv")
RADIO = "https://radio.pyaarproject.org/artist/"
# crate -> the artists whose OWN songs belong to it (default: the crate name)
CRATE_ARTISTS = {"caribou / daphni": ["Caribou", "Daphni"], "public service": ["Toribio", "Mickey Perez"],
                 "afro genre": [], "trivia night": [], "soulection": []}
BUILD = {
    "four tet": [("this toggle's Inspo CSV + ", None),
                 ("Four Tet's Crate (goated) A", YTM + "PL6LTKg9AoNs12DNlVGvwJyUxFMrNM4gWA"), (" + ", None),
                 ("Four tet's crate (goated) B", YTM + "PL6LTKg9AoNs2DrAquv_idEAhv9CgIU00s"), (" + canton SoundCloud sets ", None),
                 ("o", "https://soundcloud.com/canton/sets/o"), (", ", None), ("o-2", "https://soundcloud.com/canton/sets/o-2"), (", ", None),
                 ("o-3", "https://soundcloud.com/canton/sets/o-3"), (", ", None), ("o-4", "https://soundcloud.com/canton/sets/o-4"),
                 (" (matched on YouTube Music), deduped by video and by title + artist; past 5,000 it continues in Part 2, Part 3 (special build: four_tet.py)", None)],
    "afro genre": [("the Inspo CSVs of 7 sub-artist crates (Vanyfox, Sango, Vhoor, Danifox, Lycox, Enchufada, Branko), deduped; "
                    "Sirene and the Deep Cuts are left out (special build: new_batch.py)", None)],
    "ilaiyaraaja": [("his own songs, kept two-way with pyaar-radio's ilaiyaraaja.csv (library channel, special build)", None)],
    "public service": [("the Public Service crate CSV on Google Drive (not on this page yet), Inspo rows only", None)],
    "trivia night": [("hand-managed YouTube Music playlist; this CSV is an export of it (never synced)", None)],
}
# page toggle name -> radio channel id, where the names differ
TOGGLE_TO_CHANNEL = {"caribou / daphni": "caribou", "zack fox": "zach-fox", "afro genre": "afro"}
# crates on the page that are playlists but not radio channels
EXTRA = {"trivia night": ("PL6LTKg9AoNs3R4MC11qpnu-AlqJEP346g", "Trivia Night (manual, not synced)")}


def _rt(title, pid, channel, extra=()):
    url = f"https://music.youtube.com/playlist?list={pid}"
    out = [{"type": "text", "text": {"content": PREFIX}},
           {"type": "text", "text": {"content": title, "link": {"url": url}}}]
    for t, p in extra:   # Part 2, Part 3 ... of crates past 5,000 songs
        out += [{"type": "text", "text": {"content": " + "}},
                {"type": "text", "text": {"content": t, "link": {"url": YTM + p}}}]
    if channel:
        out.append({"type": "text", "text": {"content": f" · radio channel: {channel}"}})
    return out


_PAGES = None
def _artist_pages():
    """artists.csv names + aliases -> canonical artist (who has a page on the main radio)."""
    global _PAGES
    if _PAGES is None:
        import csv, re
        n = lambda x: re.sub(r"[^a-z0-9]+", "", (x or "").lower())
        _PAGES = {}
        for a in csv.DictReader(open(ARTISTS_CSV, encoding="utf-8")):
            for nm in [a["artist"]] + (a.get("aliases") or "").split("|"):
                if nm.strip(): _PAGES[n(nm.strip().lstrip("~"))] = a["artist"]
    return _PAGES


def _own_songs(crate):
    """'Their songs' are not in the channel: they live on each artist's page in the
    main radio, where radar keeps the discography current."""
    import re
    names = CRATE_ARTISTS.get((crate or "").lower(), [crate] if crate else [])
    if not names: return []
    pages, out, seen = _artist_pages(), [(". Their own songs: not in this channel, they live on the main radio: ", None)], set()
    for nm in names:
        canon = pages.get(re.sub(r"[^a-z0-9]+", "", nm.lower()))
        if (canon or nm) in seen: continue      # e.g. Daphni is an alias of Caribou
        if seen: out.append((", ", None))
        seen.add(canon or nm)
        out.append((f"{canon} artist page", RADIO + re.sub(r"[^a-z0-9]+", "", canon.lower())) if canon
                   else (f"{nm} (no artist page yet)", None))
    return out


def _built_rt(crate):
    pieces = BUILD.get((crate or "").lower(), DEFAULT_BUILD) + _own_songs(crate)
    return [{"type": "text", "text": {"content": BUILT}}] + [
        {"type": "text", "text": {"content": t, **({"link": {"url": u}} if u else {})}} for t, u in pieces]


def _upsert(toggle_id, kids, prefix, rt):
    for k in kids:
        if k["type"] == "paragraph" and m.text(k).startswith(prefix.strip()):
            m.api("PATCH", f"https://api.notion.com/v1/blocks/{k['id']}", {"paragraph": {"rich_text": rt}})
            return "updated"
    m.api("PATCH", f"https://api.notion.com/v1/blocks/{toggle_id}/children",
          {"children": [{"object": "block", "type": "paragraph", "paragraph": {"rich_text": rt}}]})
    return "added"


def label_toggle(toggle_id, title, pid, channel=None, crate=None, extra=()):
    """Create or update the toggle's '🎧 YouTube Music:' and '🧩 Built from:' lines."""
    kids = m.children(toggle_id)
    r = _upsert(toggle_id, kids, PREFIX, _rt(title, pid, channel, extra))
    _upsert(toggle_id, kids, BUILT, _built_rt(crate or channel))
    return r


def main():
    chans = {c["id"]: c for c in json.load(open(CHANNELS))["channels"]}
    by_name = {c["name"].lower(): c for c in chans.values()}
    idx = json.load(open(INDEX)) if os.path.exists(INDEX) else {}
    idx = idx if isinstance(idx, list) else idx.get("playlists", [])
    titles = {p["playlistId"]: p["title"] for p in idx}
    for b in m.children(m.PAGE):
        if b["type"] != "toggle": continue
        name = m.crate_name(m.text(b))
        key = name.lower()
        if key in EXTRA:
            pid, title = EXTRA[key]; channel = None
        else:
            c = chans.get(TOGGLE_TO_CHANNEL.get(key, "")) or by_name.get(key)
            if not c or not c.get("playlistId"): continue
            pid, channel = c["playlistId"], c["name"]
            title = titles.get(pid) or f"[sync][{c['name']}]"
        extra = [(titles.get(p) or f"[sync][{channel}] Part {i}", p) for i, p in enumerate((c.get("parts") or []) if key not in EXTRA else [], start=2)]
        print(f"{name:28} {label_toggle(b['id'], title, pid, channel, crate=name, extra=extra):8} {pid}")


if __name__ == "__main__":
    main()
