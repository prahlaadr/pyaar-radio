#!/usr/bin/env python3
"""
Crate Maker sync: Google Drive crate CSVs -> Notion "Crate Maker" page.

Each crate CSV (columns: Category,Title,Artist,Search) is split by Category into
"Their songs" and "Inspo", uploaded natively to Notion, and nested as two
subtoggles under that artist's toggle. Re-run any time you update a crate CSV on
Drive; it refreshes the subtoggles in place and leaves IG-post bullets untouched.

Deps: rclone (remote `gdrive:`), curl, env NOTION_API_TOKEN (from ~/Projects/.secrets/secrets.env).

Usage:
    python crate_maker_sync.py                 # sync all artists
    python crate_maker_sync.py ivy_lab mala    # sync only these
"""
import csv, io, json, os, subprocess, sys, urllib.request, urllib.error

PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"
TOK = os.environ["NOTION_API_TOKEN"]
H = {"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28", "Content-Type": "application/json"}

# stem -> (drive_file_id, toggle match string, has_IG_post_bullets)
ARTISTS = {
    "zack_fox":    ("1FDAc3e9EP6iXZwoTyoNM6R4FJzI8y4au", "Zach Fox", True),
    "caribou":     ("1VW08nFTP5hpLANU57rWf3xDLOlrT-wgH", "Caribou", True),
    "mia_koden":   ("1Ia20UQHwriKdLS93rAVR1BKEqKkiwOo6", "Mia Koden", True),
    "bonobo":      ("1MURvwcsoyNqMHY0au1HHoinBRGr6sdpu", "Bonobo", True),
    "ivy_lab":     ("1tz9-UcaxLRxYlwWn8Dxz4fIuQSaVT3Zg", "Ivy Lab", False),
    "ben_ufo":     ("15E1Kf_aRU_W2CXprltXHsd7RgfxLC5sN", "Ben UFO", False),
    "baalti":      ("1r_KYSG1-N4P3FE3w4MlwKtI1FMzZOfeE", "Baalti", False),
    "anish_kumar": ("1MsXdRRsCcLe2eCbT26XZuPmggWympYih", "Anish Kumar", False),
    "sbtrkt":      ("18ak6SmmPEuFIaOUYh5un1RejhWTgaAFm", "SBTRKT", False),
    "dj_swisha":   ("1DRGqxoOXVFNcHGXqjzNo9m5C0vrt91BE", "DJ Swisha", False),
    "mala":        ("1Yc3XdAuBvxeDKMRcIT9bH9x7kYSkbPH6", "Mala", False),
}


def api(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=H, method=method)
    try:
        return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"Notion {e.code}: {e.read().decode()[:400]}")


def children(bid):
    return api("GET", f"https://api.notion.com/v1/blocks/{bid}/children?page_size=100")["results"]


def rt(s):
    return [{"type": "text", "text": {"content": s}}]


def tog_text(b):
    return "".join(x.get("plain_text", "") for x in b["toggle"]["rich_text"])


def upload(local, fname):
    r = api("POST", "https://api.notion.com/v1/file_uploads",
            {"mode": "single_part", "filename": fname, "content_type": "text/csv"})
    out = subprocess.run(["curl", "-s", "-X", "POST", r["upload_url"],
                          "-H", f"Authorization: Bearer {TOK}", "-H", "Notion-Version: 2022-06-28",
                          "-F", f"file=@{local};type=text/csv"], capture_output=True, text=True)
    assert json.loads(out.stdout).get("status") == "uploaded", out.stdout[:200]
    return r["id"]


def sync(stem, top):
    fid, match, pulled = ARTISTS[stem]
    local = f"/tmp/{stem}_crate.csv"
    subprocess.run(["rclone", "backend", "copyid", "gdrive:", fid, local], check=True,
                   capture_output=True, text=True)
    rows = list(csv.reader(open(local, encoding="utf-8")))
    ci = {c: i for i, c in enumerate(rows[0])}
    own = [r for r in rows[1:] if r and r[ci["Category"]] == "Their songs"]
    insp = [r for r in rows[1:] if r and r[ci["Category"]] == "Inspo"]

    def wr(p, data):
        with open(p, "w", newline="") as fh:
            w = csv.writer(fh); w.writerow(["Title", "Artist"])
            for r in data:
                w.writerow([r[ci["Title"]], r[ci["Artist"]]])
    wr(f"/tmp/{stem}_their_songs.csv", own)
    wr(f"/tmp/{stem}_inspo.csv", insp)

    tgl = next((b for b in top if b["type"] == "toggle" and match.lower() in tog_text(b).lower()), None)
    if not tgl:
        print(f"SKIP {match}: toggle not found"); return
    # refresh: drop existing subtoggles + flat file links, keep IG-post bullets
    for k in children(tgl["id"]):
        if k["type"] in ("toggle", "file"):
            api("DELETE", f"https://api.notion.com/v1/blocks/{k['id']}")
    oid = upload(f"/tmp/{stem}_their_songs.csv", f"{stem}_their_songs.csv")
    iid = upload(f"/tmp/{stem}_inspo.csv", f"{stem}_inspo.csv")
    if not pulled:
        api("PATCH", f"https://api.notion.com/v1/blocks/{tgl['id']}",
            {"toggle": {"rich_text": rt(f"{match} - {len(own)} their songs / {len(insp):,} inspo")}})
    subs = api("PATCH", f"https://api.notion.com/v1/blocks/{tgl['id']}/children", {"children": [
        {"object": "block", "type": "toggle", "toggle": {"rich_text": rt(f"Their songs ({len(own)})")}},
        {"object": "block", "type": "toggle", "toggle": {"rich_text": rt(f"Inspo ({len(insp):,})")}}]})["results"]
    api("PATCH", f"https://api.notion.com/v1/blocks/{subs[0]['id']}/children", {"children": [
        {"object": "block", "type": "file", "file": {"type": "file_upload", "file_upload": {"id": oid},
         "caption": rt(f"{stem}_their_songs.csv")}}]})
    api("PATCH", f"https://api.notion.com/v1/blocks/{subs[1]['id']}/children", {"children": [
        {"object": "block", "type": "file", "file": {"type": "file_upload", "file_upload": {"id": iid},
         "caption": rt(f"{stem}_inspo.csv")}}]})
    print(f"OK  {match:12} their={len(own):4} inspo={len(insp):5}")


def main():
    want = sys.argv[1:] or list(ARTISTS)
    bad = [a for a in want if a not in ARTISTS]
    if bad:
        raise SystemExit(f"unknown artist(s): {bad}. choices: {list(ARTISTS)}")
    top = children(PAGE)
    for stem in want:
        sync(stem, top)


if __name__ == "__main__":
    main()
