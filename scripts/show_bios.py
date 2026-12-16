#!/usr/bin/env python3
"""Bios for NTS show channels, from NTS's own show descriptions (api/v2/shows/<alias>),
added to public/data/channel-bios.json (the same file label bios use; the Channels
page info card reads it by channel id). Existing bios are kept. No network writes.

    python scripts/show_bios.py
"""
import json, os, re, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIOS = os.path.join(ROOT, "public", "data", "channel-bios.json")
src = json.load(open(os.path.join(ROOT, "sources", "sources.json")))
chans = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
bios = json.load(open(BIOS)) if os.path.exists(BIOS) else {}


def get(u):
    for i in range(4):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "PyaarRadio/1.0"}), timeout=30))
        except Exception:
            time.sleep(4 * (i + 1))
    return None


added = 0
for c in chans:
    cfg = src.get(c.get("source"), {})
    if cfg.get("adapter") != "nts_show" or c["id"] in bios:
        continue
    d = get(f"https://www.nts.live/api/v2/shows/{cfg['show']}")
    if not d:
        continue
    desc = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", d.get("description") or "")).strip().replace("—", ",")
    where = d.get("location_long") or ""
    if not desc:
        continue
    bio = (desc if len(desc) <= 420 else desc[:420].rsplit(". ", 1)[0] + ".")
    if where and where.lower() not in bio.lower():
        bio += f" Broadcast from {where}."
    bios[c["id"]] = {"name": d.get("name") or c["name"], "bio": bio, "source": f"https://www.nts.live/shows/{cfg['show']}"}
    added += 1
    time.sleep(0.4)
json.dump(bios, open(BIOS, "w"), indent=1, ensure_ascii=False)
print(f"added {added} show bios ({len(bios)} total)")
