"""Apply the owner's picks from the Notion "Crate Review: version check" table.

Rows with Decision = "Add this version" and Status = "Open" are added to their
crate's [sync] playlist (the channel's last part), add-only: fresh complete read
first, skip ids already present, check every add's response, then re-read and
confirm the playlist grew. Each row is then marked Applied (or Failed). The local
YouTube Music writers are paused during the run (one writer at a time).

    NOTION_API_TOKEN=... python crates/audit/apply_review.py          # plan only
    NOTION_API_TOKEN=... python crates/audit/apply_review.py --apply
"""
import json, os, sys, time, urllib.request
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import apply_ready as ar  # noqa: E402  (read(), ok(), launchd(), yt)

DB = open(os.path.join(HERE, "review_db.txt")).read().strip()
TOK = os.environ["NOTION_API_TOKEN"]
APPLY = "--apply" in sys.argv


def napi(method, path, body=None):
    req = urllib.request.Request(f"https://api.notion.com/v1/{path}", method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28",
                                          "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))


def txt(p): return "".join(x["plain_text"] for x in p.get("rich_text", p.get("title", [])))


rows, cur = [], None
while True:
    body = {"filter": {"and": [{"property": "Decision", "select": {"equals": "Add this version"}},
                               {"property": "Status", "select": {"equals": "Open"}}]}, "page_size": 100}
    if cur: body["start_cursor"] = cur
    r = napi("POST", f"databases/{DB}/query", body)
    rows += r["results"]
    if not r.get("has_more"): break
    cur = r["next_cursor"]

chans = {c["id"]: c for c in json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]}
by_pl = defaultdict(list)
for p in rows:
    pr = p["properties"]
    crate, vid = (pr["Crate"]["select"] or {}).get("name"), txt(pr["Video ID"])
    c = chans.get(crate)
    if not c or not vid:
        print(f"skip {txt(pr['Song'])}: no channel or video id"); continue
    pid = ([c["playlistId"]] + (c.get("parts") or []))[-1]
    by_pl[pid].append((p["id"], vid, crate, txt(pr["Song"])))
print(f"{len(rows)} approved rows across {len(by_pl)} playlists", flush=True)

if APPLY and by_pl: ar.launchd("stop")
try:
    for pid, items in by_pl.items():
        live = ar.read(pid)
        if live is None:
            print(f"{items[0][2]}: incomplete read, skipped"); continue
        new = [v for _, v, _, _ in items if v not in set(live)]
        if len(live) + len(new) > ar.LIMIT:
            print(f"{items[0][2]}: would pass 5,000, skipped"); continue
        print(f"{items[0][2]}: {len(live)} -> {len(live) + len(new)} (+{len(new)})", flush=True)
        if not APPLY: continue
        got = set()
        for v in new:
            for a in range(3):
                try:
                    if ar.ok(ar.yt.add_playlist_items(pid, [v], duplicates=True)): got.add(v); break
                except Exception: pass
                time.sleep(3 * (a + 1))
            time.sleep(0.5)
        time.sleep(5)
        after = ar.read(pid) or []
        grew = len(after) - len(live)
        for page_id, v, _, song in items:
            status = "Applied" if (v in got or v in live) else "Failed"
            napi("PATCH", f"pages/{page_id}", {"properties": {"Status": {"select": {"name": status}}}})
        print(f"  added {len(got)}, playlist grew by {grew}", flush=True)
finally:
    if APPLY and by_pl: ar.launchd("start")
