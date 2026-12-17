#!/usr/bin/env python3
"""Write public/data/channel-genres/<channel id>.json = {videoId: [genres]} for
channels whose source adapter tags its groups with genres (nts_show: each NTS
episode's genre tags). A song gets the genres of the episode it was first matched
in (state song "group" = episode date), so the map is episode-level, not per track.
The Channels tab uses it for genre chips + genre-filtered channel radio.

Usage: python sources/channel_genres.py [source_id ...]   (default: all that support it)
"""
import importlib, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
SKIP = {"Interview", "Talk", "Spoken Word"}   # not musical genres

sources = json.load(open(os.path.join(HERE, "sources.json")))
channels = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
out_dir = os.path.join(ROOT, "public", "data", "channel-genres")

for sid in (sys.argv[1:] or list(sources)):
    cfg = sources[sid]
    if cfg["adapter"] != "nts_show": continue
    sp = os.path.join(HERE, "state", f"{sid}.json")
    if not os.path.exists(sp): continue          # source not built yet
    groups = importlib.import_module(f"adapters.{cfg['adapter']}").list_groups(cfg)
    by_date = {}
    for g in groups:
        by_date.setdefault(g["date"], [])
        by_date[g["date"]] += [x for x in g.get("genres", []) if x not in SKIP and x not in by_date[g["date"]]]
    st = json.load(open(sp))
    gm = {}
    for m in st["songs"].values():
        gs = by_date.get(m.get("group", ""))
        if m.get("videoId") and gs: gm[m["videoId"]] = gs
    for ch in (c for c in channels if c.get("source") == sid):
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, f"{ch['id']}.json"), "w") as f:
            json.dump(gm, f, ensure_ascii=False, separators=(",", ":"))
        print(f"{ch['id']}: {len(gm)} songs genre-tagged from {len(groups)} episodes")
