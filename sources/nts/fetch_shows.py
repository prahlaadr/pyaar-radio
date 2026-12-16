"""Fetch the NTS show directory (api/v2/shows, 12 per page) into shows.json.
Resumable: progress is saved every page; throttling backs off instead of failing.
Used to find NTS resident shows hosted by crate / saved-album artists."""
import json, os, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "shows.json")
shows = json.load(open(OUT)) if os.path.exists(OUT) else []
off, total = len(shows), None


def get(u):
    for i in range(8):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "PyaarRadio/1.0"}), timeout=30))
        except Exception as e:
            wait = min(120, 10 * (i + 1))
            print(f"  retry in {wait}s ({e})", flush=True); time.sleep(wait)
    raise RuntimeError(u)


while total is None or off < total:
    d = get(f"https://www.nts.live/api/v2/shows?offset={off}&limit=12")
    total = d["metadata"]["resultset"]["count"]
    r = d["results"]
    if not r:
        break
    shows += [{"alias": s["show_alias"], "name": s.get("name") or "",
               "description": (s.get("description") or "")[:300]} for s in r]
    off += len(r)
    json.dump(shows, open(OUT, "w"), ensure_ascii=False)
    if off % 120 == 0: print(f"{off}/{total}", flush=True)
    time.sleep(1)
print(f"done: {len(shows)} shows", flush=True)
