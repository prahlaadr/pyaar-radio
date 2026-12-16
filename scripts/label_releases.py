#!/usr/bin/env python3
"""Label release feed for the /radar Labels lane (Crate Maker label handoff, Dec 15 2026).

For every label source in sources/sources.json (bandcamp_label or discogs_label), read the
label's public Bandcamp catalogue and write one row per release (title, artist,
date, type, link, eligibility) to public/data/label-releases.json, newest first.

Read-only against Bandcamp; writes nothing to YouTube Music. Track/playlist
matching stays with the collector (sources/core.py). Compilations and full DJ
mixes are listed but marked ineligible, so the lane shows why they never reach
a playlist.

    python scripts/label_releases.py             # all label sources
    python scripts/label_releases.py label-hessle
"""
import html, json, os, re, sys, time
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources"))
from adapters import bandcamp_label as bc  # noqa: E402
from adapters import discogs_label as dl  # noqa: E402

OUT = os.path.join(ROOT, "public", "data", "label-releases.json")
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


def main():
    want = sys.argv[1:] or [k for k, v in REG.items() if v.get("adapter") in ("bandcamp_label", "discogs_label")]
    prev = json.load(open(OUT)) if os.path.exists(OUT) else {"labels": []}
    labels = {l["id"]: l for l in prev.get("labels", [])}
    for sid in want:
        cfg = REG[sid]
        rows = []
        if cfg["adapter"] == "discogs_label":      # no Bandcamp: list from Discogs (year precision)
            for g in dl.list_groups(cfg):
                artist, _, title = g["label"].partition(" - ")
                why = bc.ineligible(artist, title)
                kind, gid = g["id"].split("-", 1)
                vids = []
                try:   # official videos Discogs lists for the release: an inline YouTube player
                    rel = dl._get(f"{dl.API}/{'masters' if kind == 'master' else 'releases'}/{gid}")
                    vids = [re.search(r"(?:v=|youtu\.be/)([\w-]{11})", v.get("uri", "")).group(1)
                            for v in rel.get("videos", []) if re.search(r"(?:v=|youtu\.be/)([\w-]{11})", v.get("uri", ""))][:12]
                except Exception:
                    pass
                rows.append({"embed": {"type": "youtube", "ids": vids} if vids else None,
                             "title": title, "artist": artist, "date": g["date"][:4], "type": "release", "tracks": 0,
                             "url": f"https://www.discogs.com/{'master' if g['id'].startswith('master') else 'release'}/{g['id'].split('-', 1)[1]}",
                             "eligible": why is None, "skip_reason": why})
        else:
            for g in bc.list_groups(cfg):
                r = release(g["id"], cfg)
                if r: rows.append(r)
                time.sleep(0.5)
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
        print(f"{sid}: {len(rows)} releases ({ok} eligible, {len(rows) - ok} skipped)", flush=True)
    out = {"updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "labels": sorted(labels.values(), key=lambda l: l["name"].lower())}
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1, ensure_ascii=False); f.write("\n")


if __name__ == "__main__":
    main()
