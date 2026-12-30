#!/usr/bin/env python3
"""Label release feed for the /radar Labels lane (Crate Maker label handoff, Dec 15 2026).

For every label source in sources/sources.json (bandcamp_label or discogs_label), read the
label's public Bandcamp catalogue and write one row per release (title, artist,
date, type, link, eligibility) to public/data/label-releases.json, newest first.

Read-only against Bandcamp; writes nothing to YouTube Music. Track/playlist
matching stays with the collector (sources/core.py). Compilations and full DJ
mixes are listed but marked ineligible, so the lane shows why they never reach
a playlist.

A release already in the file is not fetched again unless it has no date or came out in
the last RECENT_DAYS (a pre-order gains tracks, a date gets fixed). Fetching every page
every run took about 35 minutes for about 4 new releases. If a label cannot be read, its
rows from the last run are kept and the other labels still get written.

    python scripts/label_releases.py             # all label sources
    python scripts/label_releases.py label-hessle
"""
import html, json, os, re, sys, time
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources"))
from adapters import bandcamp_label as bc  # noqa: E402
from adapters import discogs_label as dl  # noqa: E402

OUT = os.path.join(ROOT, "public", "data", "label-releases.json")
RECENT_DAYS = 60
REG = json.load(open(os.path.join(ROOT, "sources", "sources.json")))
CHANNELS = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]


def release(url, cfg):
    h = bc._fetch(url) or ""
    m = re.search(r'<script type="application/ld\+json">(.*?)</script>', h, re.S)
    if not m:
        return None
    try:
        d = json.loads(m.group(1))
    except Exception:
        return None
    artist = ((d.get("byArtist") or {}).get("name") or "").strip()
    title = (d.get("name") or "").strip()
    tracks = (d.get("track") or {}).get("itemListElement") or []
    n = len(tracks) or 1
    kind = "single" if n <= 2 else "EP" if n <= 6 else "album"
    why = bc.ineligible(artist, title)
    # Bandcamp embed id, so the /radar Labels lane can play the release inline
    m = re.search(r'bc-page-properties"?\s+content="([^"]+)"', h)
    embed = None
    if m:
        try:
            pp = json.loads(html.unescape(m.group(1)))
            embed = {"type": "album" if pp.get("item_type") == "a" else "track", "id": pp.get("item_id")}
        except Exception:
            pass
    return {"title": title, "artist": artist, "date": bc._norm_date(d.get("datePublished", "")),
            "type": kind, "tracks": n, "url": url, "eligible": why is None, "skip_reason": why, "embed": embed}


def settled(row):
    """True when a release from the last run can be reused without fetching its page again."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=RECENT_DAYS)).strftime("%Y-%m-%d")
    return bool(row) and bool(row.get("date")) and row["date"] < cutoff[: len(row["date"])]


def reuse(row):
    """A row from the last run, with eligibility worked out again so rule changes still apply."""
    why = bc.ineligible(row["artist"], row["title"])
    return {**row, "eligible": why is None, "skip_reason": why}


def main():
    want = sys.argv[1:] or [k for k, v in REG.items() if v.get("adapter") in ("bandcamp_label", "discogs_label")]
    prev = json.load(open(OUT)) if os.path.exists(OUT) else {"labels": []}
    labels = {l["id"]: l for l in prev.get("labels", [])}
    for sid in want:
        cfg = REG[sid]
        old = {r["url"]: r for r in labels.get(sid, {}).get("releases", [])}
        try:
            rows, fetched = collect(cfg, old)
        except Exception as e:   # one unreadable label must not lose the others
            print(f"{sid}: could not be read ({e.__class__.__name__}: {e}); keeping the last run's rows", flush=True)
            continue
        rows.sort(key=lambda r: r["date"] or "", reverse=True)
        chan = next((c for c in CHANNELS if c.get("source") == sid), None)
        cid = chan["id"] if chan else cfg.get("channel_id")
        labels[sid] = {
            "id": sid, "name": cfg["playlist_name"].replace("[sync]", "").replace("[radio]", "").strip(),
            "catalog": f"https://{cfg['subdomain']}.bandcamp.com/music" if cfg.get("subdomain") else f"https://www.discogs.com/label/{cfg['label_id']}",
            "channel": cid, "built": bool(chan), "enabled": cfg.get("enabled", True) is not False,
            "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "releases": rows,
        }
        ok = sum(r["eligible"] for r in rows)
        print(f"{sid}: {len(rows)} releases ({ok} eligible, {len(rows) - ok} skipped), {fetched} fetched, "
              f"{len(rows) - fetched} kept from the last run", flush=True)
    out = {"updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "labels": sorted(labels.values(), key=lambda l: l["name"].lower())}
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1, ensure_ascii=False); f.write("\n")


def collect(cfg, old):
    """One label's rows, and how many of them had to be fetched."""
    rows, fetched = [], 0
    if cfg["adapter"] == "discogs_label":      # no Bandcamp: list from Discogs (year precision)
        for g in dl.list_groups(cfg):
            kind, gid = g["id"].split("-", 1)
            url = f"https://www.discogs.com/{'master' if kind == 'master' else 'release'}/{gid}"
            if settled(old.get(url)):
                rows.append(reuse(old[url]))
                continue
            fetched += 1
            artist, _, title = g["label"].partition(" - ")
            why = bc.ineligible(artist, title)
            vids = []
            try:   # official videos Discogs lists for the release: an inline YouTube player
                rel = dl._get(f"{dl.API}/{'masters' if kind == 'master' else 'releases'}/{gid}")
                vids = [re.search(r"(?:v=|youtu\.be/)([\w-]{11})", v.get("uri", "")).group(1)
                        for v in rel.get("videos", []) if re.search(r"(?:v=|youtu\.be/)([\w-]{11})", v.get("uri", ""))][:12]
            except Exception:
                pass
            rows.append({"embed": {"type": "youtube", "ids": vids} if vids else None,
                         "title": title, "artist": artist, "date": g["date"][:4], "type": "release", "tracks": 0,
                         "url": url, "eligible": why is None, "skip_reason": why})
    else:
        for g in bc.list_groups(cfg):
            if settled(old.get(g["id"])):
                rows.append(reuse(old[g["id"]]))
                continue
            fetched += 1
            r = release(g["id"], cfg) or old.get(g["id"])   # a page that fails to load keeps its last row
            if r: rows.append(r)
            time.sleep(0.5)
    return rows, fetched


if __name__ == "__main__":
    main()
