"""Post the monthly crate audit's numbers to the Crate Maker "Refresh run log" toggle.

Reads staged.csv (stage_candidates.py) and public/data/channel-soundcloud/*.json
(soundcloud_fallback.py). Report only: adds nothing anywhere. Approving the ready
rows is a separate step (apply_ready.py, after review).

    NOTION_API_TOKEN=... python crates/audit/audit_report.py [run_url]
"""
import csv, glob, json, os, sys, urllib.request
from collections import Counter, defaultdict
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
RUN_LOG = "42f7064b-e6c8-8152-a6be-c23f0268c68c"   # Crate Maker > Refresh run log toggle
TOK = os.environ["NOTION_API_TOKEN"]
run_url = sys.argv[1] if len(sys.argv) > 1 else ""

rows = list(csv.DictReader(open(os.path.join(HERE, "staged.csv"), encoding="utf-8")))
tot = Counter(r["bucket"] for r in rows)
per = defaultdict(Counter)
for r in rows: per[r["crate"]][r["bucket"]] += 1
sc = {os.path.basename(p)[:-5]: len(json.load(open(p)))
      for p in glob.glob(os.path.join(ROOT, "public", "data", "channel-soundcloud", "*.json"))}


def b(s):
    return {"type": "bulleted_list_item", "bulleted_list_item": {"rich_text": [{"type": "text", "text": {"content": s[:1900]}}]}}


lines = [f"{c}: {v['ready']} ready, {v['ambiguous']} ambiguous, {v['not_found']} not on YTM"
         + (f" ({sc[c]} on SoundCloud)" if sc.get(c) else "")
         for c, v in sorted(per.items(), key=lambda kv: -kv[1]["ready"]) if v["ready"] or v["ambiguous"] or v["not_found"]]
children = [
    {"type": "paragraph", "paragraph": {"rich_text": [{"type": "text", "annotations": {"bold": True}, "text": {
        "content": f"{date.today():%b %d, %Y} · monthly crate audit (GitHub Actions, report only)"}}]}},
    b(f"{len(rows)} source rows without a clear playlist counterpart: {tot['ready']} ready to add (exact version), "
      f"{tot['ambiguous']} ambiguous (different version only), {tot['not_found']} not on YouTube Music "
      f"({sum(sc.values())} of those play from SoundCloud on the radio), {tot['already_present']} already present, "
      f"{tot['mapping_blocked']} blocked (incomplete playlist read), {tot['deferred']} deferred."),
    b("Nothing was added. To add the ready rows: run crates/audit/apply_ready.py (plan), then --apply. "
      "Ambiguous rows: decide them in the Crate Review: version check table, then crates/audit/apply_review.py --apply."),
    b("Per crate: " + "; ".join(lines[:30])),
] + ([b(f"Run: {run_url}")] if run_url else [])
def napi(method, path, body=None):
    r = urllib.request.Request(f"https://api.notion.com/v1/{path}", method=method,
                               data=json.dumps(body).encode() if body else None,
                               headers={"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28",
                                        "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=60))


# new ambiguous rows -> the Crate Review table (skip any already listed)
DB = open(os.path.join(HERE, "review_db.txt")).read().strip()
have, cur = set(), None
while True:
    q = napi("POST", f"databases/{DB}/query", {"page_size": 100, **({"start_cursor": cur} if cur else {})})
    for p in q["results"]:
        pr = p["properties"]
        t = lambda k: "".join(x["plain_text"] for x in pr[k].get("rich_text", pr[k].get("title", [])))
        have.add(((pr["Crate"]["select"] or {}).get("name"), t("Song"), t("Artist")))
    if not q.get("has_more"): break
    cur = q["next_cursor"]
added = 0
for r in rows:
    if r["bucket"] != "ambiguous" or (r["crate"], r["source_title"], r["source_artist"]) in have: continue
    tx = lambda s: [{"type": "text", "text": {"content": (s or "")[:1900]}}]
    napi("POST", "pages", {"parent": {"database_id": DB}, "properties": {
        "Song": {"title": tx(r["source_title"])}, "Artist": {"rich_text": tx(r["source_artist"])},
        "Crate": {"select": {"name": r["crate"]}}, "Why parked": {"rich_text": tx(r["reason"])},
        "Closest match": {"rich_text": tx(f'{r["cand_title"]} | {r["cand_artists"]}')},
        "Play": {"url": f"https://music.youtube.com/watch?v={r['video_id']}" if r["video_id"] else None},
        "Video ID": {"rich_text": tx(r["video_id"])}, "Source": {"rich_text": tx(r["source"])},
        "Decision": {"select": {"name": "Undecided"}}, "Status": {"select": {"name": "Open"}}}})
    added += 1
children.insert(2, b(f"{added} new ambiguous rows added to the Crate Review: version check table."))

req = urllib.request.Request(f"https://api.notion.com/v1/blocks/{RUN_LOG}/children", method="PATCH",
                             data=json.dumps({"children": children}).encode(),
                             headers={"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28",
                                      "Content-Type": "application/json"})
urllib.request.urlopen(req, timeout=60)
print("posted audit report:", dict(tot), "soundcloud:", sum(sc.values()))
