#!/usr/bin/env python3
"""Copy each collect source's last successful run date (sources/state/<id>.json
"last_run") into public/data/channels.json "last_refreshed", so the Channels tab
can show freshness. Run after core.py (sources.yml does). Research (crate) channels
are stamped from their Crate Maker refresh notes, not here."""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
CHANNELS = os.path.join(os.path.dirname(HERE), "public", "data", "channels.json")

d = json.load(open(CHANNELS))
changed = 0
for c in d["channels"]:
    p = os.path.join(HERE, "state", f"{c.get('source')}.json")
    if c.get("recipe") != "collect" or not os.path.exists(p): continue
    st = json.load(open(p))
    last = st.get("last_run")
    if last and last != c.get("last_refreshed"):
        c["last_refreshed"] = last; changed += 1
    extra = [x["id"] for x in st.get("parts", [])[1:]]   # Part 2+ past the 5,000 cap
    if extra and extra != c.get("parts"):
        c["parts"] = extra; changed += 1
if changed:
    with open(CHANNELS, "w") as f:
        json.dump(d, f, indent=2, ensure_ascii=False); f.write("\n")
print(f"stamped {changed} channel(s)")
