#!/usr/bin/env python3
"""Copy each collect source's last successful run date (sources/state/<id>.json
"last_run") into public/data/channels.json "last_refreshed", so the Channels tab
can show freshness. Run after core.py (sources.yml does). Research (crate) channels
are stamped from their Crate Maker refresh notes, not here.

Also registers a channel for any source whose first build made a playlist but has no
channel yet (e.g. a first build run in the cloud), so a new label / NTS show / feed
appears on the Channels tab without a local runner."""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
CHANNELS = os.path.join(os.path.dirname(HERE), "public", "data", "channels.json")

d = json.load(open(CHANNELS))
changed = 0
REG = json.load(open(os.path.join(HERE, "sources.json")))
BIOS_P = os.path.join(os.path.dirname(HERE), "public", "data", "channel-bios.json")
bios = json.load(open(BIOS_P)) if os.path.exists(BIOS_P) else {}
KIND = {"bandcamp_label": "label", "discogs_label": "label", "nts_show": "show"}
have_src = {c.get("source") for c in d["channels"]}
have_id = {c["id"] for c in d["channels"]}
for sid, cfg in REG.items():
    p = os.path.join(HERE, "state", f"{sid}.json")
    if sid in have_src or not os.path.exists(p): continue
    st = json.load(open(p))
    if not st.get("playlist_id"): continue
    cid = cfg.get("channel_id") or sid
    if cid in have_id: continue
    kind = KIND.get(cfg.get("adapter"), "feed")
    name = (bios.get(cid) or {}).get("name") or cfg.get("playlist_name", sid).replace(" - NTS [sync]", "").replace(" [sync]", "").strip()
    if kind == "show" and "(NTS)" not in name and "NTS" not in name: name += " (NTS)"
    d["channels"].append({"id": cid, "playlistId": st["playlist_id"], "name": name,
                          "blurb": ((bios.get(cid) or {}).get("bio") or cfg.get("description", "")).split(". ")[0][:140],
                          "kind": kind, "synced": True, "source": sid, "recipe": "collect",
                          "cadence": cfg.get("schedule", "monthly"), "last_refreshed": st.get("last_run")})
    have_id.add(cid); changed += 1
    print(f"registered channel {cid} ({kind}) -> {st['playlist_id']}")
for c in d["channels"]:
    p = os.path.join(HERE, "state", f"{c.get('source')}.json")
    if c.get("recipe") != "collect" or not os.path.exists(p): continue
    st = json.load(open(p))
    last = st.get("last_run")
    if not last and not c.get("last_refreshed"):
        # A state file written by an older build has no "last_run" (Raji Rags, Dec 2026: a live
        # channel that read "never refreshed"). Date it from its playlist snapshot instead.
        snap = os.path.join(os.path.dirname(HERE), "public", "playlists", f"{c.get('playlistId')}.json")
        if os.path.exists(snap):
            last = (json.load(open(snap)).get("syncedAt") or "")[:10] or None
    if last and last != c.get("last_refreshed"):
        c["last_refreshed"] = last; changed += 1
    extra = [x["id"] for x in st.get("parts", [])[1:]]   # Part 2+ past the 5,000 cap
    if extra and extra != c.get("parts"):
        c["parts"] = extra; changed += 1
if changed:
    with open(CHANNELS, "w") as f:
        json.dump(d, f, indent=2, ensure_ascii=False); f.write("\n")
print(f"stamped {changed} channel(s)")
