#!/usr/bin/env python3
"""Adapter: a record label's catalogue from Discogs -> one YTM playlist.

For labels with no Bandcamp catalogue (DMZ, Jet Life Recordings, ...). Parameterized
by `label_id` (the Discogs label id) in sources.json. Needs DISCOGS_KEY and
DISCOGS_SECRET (authenticated: 60 requests/min).

Groups = releases issued on the label (Discogs /labels/{id}/releases), one per master
(a repress, reissue or second format of the same record is the same group), newest
first. Same eligibility as bandcamp_label's label_rules: Various Artists compilations
and full DJ mixes are skipped (group["skipped"] says why). Queries are
"Title - Artist" per track (track artist when Discogs lists one, else the release
artist). Discogs dates are years, so a group's date is "<year>-01-01".
"""
import json, os, re, time, urllib.request

from adapters.bandcamp_label import ineligible

API = "https://api.discogs.com"


def _h():
    return {"User-Agent": os.environ.get("PYAAR_UA") or "PyaarRadio/1.0 (+https://radio.pyaarproject.org)",
            "Authorization": f"Discogs key={os.environ['DISCOGS_KEY']}, secret={os.environ['DISCOGS_SECRET']}"}


def _get(url, tries=5):
    for a in range(tries):
        try:
            r = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=_h()), timeout=40))
            time.sleep(1.1)                      # stay under 60/min
            return r
        except Exception:
            if a == tries - 1: raise
            time.sleep(10 * (a + 1))


def _clean(name):
    return re.sub(r"\s*\(\d+\)$", "", (name or "").replace("*", "")).strip()


def list_groups(cfg):
    out, seen, seen_names, page = [], set(), set(), 1
    while True:
        d = _get(f"{API}/labels/{cfg['label_id']}/releases?per_page=100&page={page}&sort=year&sort_order=desc")
        for r in d.get("releases", []):
            if r.get("type") == "master":
                gid, rid = f"master-{r['id']}", None
            else:
                gid, rid = (f"master-{r['master_id']}" if r.get("master_id") else f"release-{r['id']}"), r["id"]
            name = re.sub(r"[^a-z0-9]+", " ", f"{_clean(r.get('artist'))} {r.get('title', '')}".lower()).strip()
            if gid in seen or name in seen_names: continue   # master + an unlinked release of the same record
            seen.add(gid); seen_names.add(name)
            out.append({"id": gid, "date": f"{r['year']}-01-01" if r.get("year") else "",
                        "label": f"{_clean(r.get('artist'))} - {r.get('title', '')}",
                        "release_id": rid, "master": r["id"] if r.get("type") == "master" else r.get("master_id")})
        pg = d.get("pagination", {})
        if page >= pg.get("pages", 1): break
        page += 1
    return out


def fetch_queries(cfg, group):
    if group.get("master") and not group.get("release_id"):
        m = _get(f"{API}/masters/{group['master']}")
        rel = _get(f"{API}/releases/{m['main_release']}")
    else:
        rel = _get(f"{API}/releases/{group['release_id']}")
    artist = ", ".join(_clean(a["name"]) for a in rel.get("artists", [])) or ""
    fmts = " ".join(" ".join(f.get("descriptions", []) + [f.get("name", "")]) for f in rel.get("formats", []))
    why = ineligible(artist, rel.get("title", "")) or ("compilation" if re.search(r"\bCompilation\b", fmts) else None)
    if why:
        group["skipped"] = why
        return []
    out = []
    for t in rel.get("tracklist", []):
        if t.get("type_") not in (None, "track") or not t.get("title"): continue
        ta = ", ".join(_clean(a["name"]) for a in t.get("artists", [])) or artist
        out.append(f"{t['title'].strip()} - {ta}" if ta else t["title"].strip())
    return out
