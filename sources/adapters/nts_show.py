#!/usr/bin/env python3
"""Adapter: every tracklist from one NTS Radio show -> one YTM playlist.

Parameterized by `show` (the NTS show alias, e.g. "soup-to-nuts-anu") in
sources.json, so ONE module serves any NTS show. A catalog source: NTS publishes
structured tracklists (artist + title), so queries are clean "Title - Artist"
pairs through core's strict both-parts gate.

Groups = episodes, from the public no-auth NTS API v2. Tracklists are sometimes
published days after broadcast, so sources.json sets rescan_days > 0 (a recent
episode with an empty tracklist is re-checked on later runs before it seals).
"""
import json, re, time, urllib.request

API = "https://www.nts.live/api/v2"
UA = "Mozilla/5.0 (pyaar-radio sources)"

def _get(url, tries=4):
    for a in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            return json.load(urllib.request.urlopen(req, timeout=40))
        except Exception:
            if a == tries - 1: raise
            time.sleep(5 * (a + 1))

def _main_artist(artist):
    """First credited artist. NTS often lists producers/engineers after the artist
    ("The Cure, Chris Parry, Mark Saunders"), which fails core's strict artist gate."""
    return re.split(r"\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*", artist, maxsplit=1, flags=re.I)[0].strip() or artist

def _query(t):
    """NTS tracklist item -> 'Title - Main Artist' (None if either part is missing)."""
    title = (t.get("title") or "").strip()
    artist = _main_artist((t.get("artist") or "").strip())
    return f"{title} - {artist}" if title and artist else None

def list_groups(cfg):
    """Every episode of the show, newest first. A show with zero episodes means
    a bad alias or a transient API failure, so raise rather than silently no-op."""
    show, out, off = cfg["show"], [], 0
    while True:
        r = _get(f"{API}/shows/{show}/episodes?offset={off}&limit=50")
        page = r.get("results", [])
        for e in page:
            out.append({"id": e["episode_alias"], "date": (e.get("broadcast") or "")[:10],
                        "label": e.get("name") or e["episode_alias"],
                        "genres": [g["value"].strip() for g in e.get("genres", []) if g.get("value")]})
        off += len(page)   # the API sometimes returns fewer than `limit` per page (12 seen), so step by what came back
        if not page or off >= r["metadata"]["resultset"]["count"]: break
        time.sleep(0.3)
    if not out: raise RuntimeError(f"nts show '{show}': no episodes")
    return out

def fetch_queries(cfg, group):
    r = _get(f"{API}/shows/{cfg['show']}/episodes/{group['id']}/tracklist")
    return [q for q in (_query(t) for t in r.get("results", [])) if q]
