"""One-off (owner OK, Dec 16, 2026): move the 24 NTS show toggles on Crate Maker under one
"Show evidence" toggle. NTS shows are collector archives (sources/, nts_show), not crates;
the research Instinct put in these toggles is kept for reference.

Notion has no move API, so each toggle is copied (paragraphs, subtoggles, CSV file blocks
re-uploaded through the File Upload API), the copy is verified, then the original is
archived (recoverable from Notion trash). Idempotent: shows already copied are skipped.

    NOTION_API_TOKEN=... python crates/move_show_evidence.py
"""
import json, os, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from merge_inbox import HOLD  # noqa: E402  (the 24 show toggle names)

PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"
TOK = os.environ["NOTION_API_TOKEN"]
H = {"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28"}
PARENT_TITLE = "🗄️ Show evidence: NTS show research (kept for reference; shows are collector archives, not crates)"


def api(method, path, body=None):
    for a in range(5):
        time.sleep(0.35)
        req = urllib.request.Request(f"https://api.notion.com/v1/{path}", method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={**H, "Content-Type": "application/json"})
        try:
            return json.load(urllib.request.urlopen(req, timeout=60))
        except Exception:
            if a == 4: raise
            time.sleep(2 * (a + 1))


def children(bid):
    out, cur = [], None
    while True:
        d = api("GET", f"blocks/{bid}/children?page_size=100" + (f"&start_cursor={cur}" if cur else ""))
        out += d["results"]
        if not d.get("has_more"): return out
        cur = d["next_cursor"]


def text(b):
    return "".join(x["plain_text"] for x in b.get(b["type"], {}).get("rich_text", []))


def upload(url, name):
    data = urllib.request.urlopen(url, timeout=120).read()
    fu = api("POST", "file_uploads", {"filename": name, "content_type": "text/csv"})
    boundary = "----pyaar" + str(int(time.time() * 1000))
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            f"Content-Type: text/csv\r\n\r\n").encode() + data + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(fu["upload_url"], method="POST", data=body,
                                 headers={**H, "Content-Type": f"multipart/form-data; boundary={boundary}"})
    json.load(urllib.request.urlopen(req, timeout=120))
    return fu["id"]


def copy_block(b):
    """Notion block JSON for a copy of b (recursing into toggles)."""
    t = b["type"]; v = b[t]
    if t == "file":
        f = v.get("file") or v.get("external") or {}
        name = v.get("name") or "inspo.csv"
        if "url" in f and v.get("type") == "file":
            return {"type": "file", "file": {"type": "file_upload", "file_upload": {"id": upload(f["url"], name)}, "name": name}}
        return {"type": "file", "file": {"type": "external", "external": {"url": f.get("url", "")}}}
    blk = {"type": t, t: {"rich_text": v.get("rich_text", [])}}
    if t == "to_do": blk[t]["checked"] = v.get("checked", False)
    if t == "callout": blk[t]["icon"] = v.get("icon")
    if b.get("has_children") and t in ("toggle", "bulleted_list_item", "callout", "paragraph"):
        blk[t]["children"] = [copy_block(k) for k in children(b["id"])]
    return blk


def count(bid):
    n = 0
    for k in children(bid):
        n += 1 + (count(k["id"]) if k.get("has_children") else 0)
    return n


top = children(PAGE)
shows = [b for b in top if b["type"] == "toggle" and text(b).split(" - ")[0].strip().lower() in HOLD]
parent = next((b for b in top if b["type"] == "toggle" and text(b).startswith("🗄️ Show evidence")), None)
if not parent:
    anchor = top[top.index(shows[0]) - 1]["id"]
    parent = api("PATCH", f"blocks/{PAGE}/children", {"after": anchor, "children": [
        {"type": "toggle", "toggle": {"rich_text": [{"type": "text", "text": {"content": PARENT_TITLE}}]}}]})["results"][0]
    api("PATCH", f"blocks/{parent['id']}/children", {"children": [{"type": "callout", "callout": {
        "icon": {"type": "emoji", "emoji": "ℹ️"}, "rich_text": [{"type": "text", "text": {"content":
        "Owner decision (Dec 16, 2026): NTS shows are collector archives built automatically from published NTS "
        "episode tracklists (pyaar-radio sources/, adapter nts_show; YouTube Music playlists tagged [nts] [radio]). "
        "They are never crates. These toggles keep Instinct's earlier research for reference only. Agents: do not add "
        "Inbox rows for shows and do not create show toggles; to add a show, add an nts_show source (see the discovery "
        "spec toggle's NTS checklist)."}}]}}]})
done = {text(k) for k in children(parent["id"]) if k["type"] == "toggle"}
for b in shows:
    title = text(b)
    if title in done:
        api("DELETE", f"blocks/{b['id']}"); print(f"archived leftover original: {title}"); continue
    src_n = count(b["id"])
    new = api("PATCH", f"blocks/{parent['id']}/children", {"children": [copy_block(b)]})["results"][0]
    got = count(new["id"])
    if got >= src_n:
        api("DELETE", f"blocks/{b['id']}")
        print(f"moved: {title} ({got} blocks)")
    else:
        print(f"!! copy incomplete for {title}: {got}/{src_n} blocks; original kept")
