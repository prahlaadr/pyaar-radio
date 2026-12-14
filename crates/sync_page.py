#!/usr/bin/env python3
"""
Notion-page-driven, TWO-WAY [sync] playlist runner — the manual trigger.

For every artist toggle whose title ENDS with the approval emoji (✅), take its CSV
(the Inspo subtoggle's CSV, else a CSV attached directly under the toggle) and keep
it mirrored with a live, stable '[sync][<artist>]' YouTube playlist:

  - new CSV row (Title/Artist, no Video ID) -> resolve (cached) -> add to playlist,
    write its Video ID back into the CSV
  - CSV row whose Video ID is still in the playlist -> leave it
  - CSV row whose Video ID is GONE from the playlist (you removed it) -> drop the row
  - track in the playlist but not in the CSV (you added it in YT) -> append a CSV row

The CSV carries a 'Video ID' column (auto-filled) so removals map 1:1. The
Notion-attached CSV is rewritten in place each run so the page copy is always current.
Playlists are reused (stable URL = live); only >5k rebuilds as Part 1/2 (one-way add only).

Manual: run from ~/Projects/01-web-apps/pyaar-radio (browser.json). Env: NOTION_API_TOKEN.
  python sync_page.py                 # every ✅-approved toggle
  python sync_page.py "Nina Kraviz"   # one, by name (bypasses the emoji gate)
  DRY=1 python sync_page.py           # report only, no writes
"""
import csv, io, json, os, re, subprocess, sys, time, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import inspo_to_ytm as ib

PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"
TOK = os.environ["NOTION_API_TOKEN"]
H = {"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28", "Content-Type": "application/json"}
SKIP = {"Afro genre", "Four Tet", "Ilaiyaraaja", "Trivia Night"}  # special / hand-built (one-way)
APPROVED_EMOJI = "✅"
MAX_REMOVE_FRACTION = 0.5   # safety: if more than this share would be pruned, skip removal (suspect bad read)
DRY = os.environ.get("DRY") == "1"


def napi(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    for a in range(6):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(url, data=data, headers=H, method=method)))
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(2 * (a + 1)); continue
            raise


def children(bid):
    time.sleep(0.34)
    return napi("GET", f"https://api.notion.com/v1/blocks/{bid}/children?page_size=100")["results"]


def ttext(b):
    t = b.get(b["type"], {})
    return "".join(x.get("plain_text", "") for x in t.get("rich_text", []))


def clean_name(title):
    base = title.split(" - ")[0].replace(APPROVED_EMOJI, "")
    base = re.sub(r"\s*\(@[^)]*\)", "", base)
    return base.strip()


def is_approved(title):
    return title.rstrip().endswith(APPROVED_EMOJI)


def find_csv(toggle_id):
    """(file_block, parent_id) for the toggle's CSV: Inspo subtoggle first, else a flat file."""
    kids = children(toggle_id)
    for k in kids:
        if k["type"] == "toggle" and ttext(k).lower().startswith("inspo"):
            for g in children(k["id"]):
                if g["type"] == "file":
                    return g, k["id"]
    for k in kids:
        if k["type"] == "file":
            return k, toggle_id
    return None, None


def download_rows(file_block):
    f = file_block["file"]
    url = (f.get("file") or {}).get("url") or (f.get("external") or {}).get("url")
    return list(csv.DictReader(io.StringIO(urllib.request.urlopen(url).read().decode("utf-8", "replace"))))


def caption_of(file_block, name):
    cap = "".join(x.get("plain_text", "") for x in file_block["file"].get("caption", []))
    return cap if cap.endswith(".csv") else f"{name}.csv"


def rewrite_csv(rows, file_block, parent_id, caption):
    tmp = f"/tmp/_sync_{re.sub(r'[^a-z0-9]+', '_', caption.lower())}"
    with open(tmp, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh); w.writerow(["Title", "Artist", "Video ID"])
        for r in rows:
            w.writerow([r.get("Title", ""), r.get("Artist", ""), (r.get("Video ID") or "").strip()])
    up = napi("POST", "https://api.notion.com/v1/file_uploads",
              {"mode": "single_part", "filename": caption, "content_type": "text/csv"})
    out = subprocess.run(["curl", "-s", "-X", "POST", up["upload_url"], "-H", f"Authorization: Bearer {TOK}",
                          "-H", "Notion-Version: 2022-06-28", "-F", f"file=@{tmp};type=text/csv"],
                         capture_output=True, text=True)
    assert json.loads(out.stdout).get("status") == "uploaded", out.stdout[:200]
    napi("DELETE", f"https://api.notion.com/v1/blocks/{file_block['id']}")
    napi("PATCH", f"https://api.notion.com/v1/blocks/{parent_id}/children", {"children": [
        {"object": "block", "type": "file", "file": {"type": "file_upload", "file_upload": {"id": up["id"]},
         "caption": [{"type": "text", "text": {"content": caption}}]}}]})


def sync_toggle(toggle_block):
    name = clean_name(ttext(toggle_block))
    file_block, parent_id = find_csv(toggle_block["id"])
    if not file_block:
        print(f"skip (no CSV): {name}", flush=True); return
    caption = caption_of(file_block, name)
    rows = download_rows(file_block)
    orig = [(r.get("Video ID") or "").strip() for r in rows]   # Video IDs already in the CSV

    # 1) resolve rows that don't have a Video ID yet
    newly = 0
    for r in rows:
        if not (r.get("Video ID") or "").strip():
            vid = ib.resolve(r.get("Title", ""), r.get("Artist", ""))
            if vid:
                r["Video ID"] = vid; newly += 1
    ib.cache_flush()

    # 2) read the current playlist (union of parts)
    base = f"[sync][{name}]"
    lib = ib.library_map()
    pids = [pid for t, pid in lib.items() if t == base or t.startswith(base + " Part")]
    pl_ids, pl_tracks = set(), {}
    for pid in pids:
        for t in ib.api_retry(ib.yt.get_playlist, pid, limit=None).get("tracks", []):
            v = t.get("videoId")
            if v:
                pl_ids.add(v)
                pl_tracks[v] = (t.get("title", ""),
                                ", ".join(a.get("name", "") for a in (t.get("artists") or []) if a.get("name")))

    # 3) removal: a row whose PRE-EXISTING Video ID is gone from the playlist = you removed it
    removed = sum(1 for ov in orig if ov and ov not in pl_ids) if pids else 0
    pre_count = sum(1 for ov in orig if ov)
    if pids and removed > MAX_REMOVE_FRACTION * max(pre_count, 1):
        print(f"  !! {name}: would prune {removed}/{pre_count} — looks like a bad playlist read, skipping removal",
              flush=True)
        removed = 0
    else:
        rows = [r for r, ov in zip(rows, orig) if not (pids and ov and ov not in pl_ids)]

    # 4) playlist-adds by you (in YT, not in CSV) -> append rows
    have = {(r.get("Video ID") or "").strip() for r in rows if (r.get("Video ID") or "").strip()}
    added = 0
    for v in pl_ids:
        if v not in have:
            t, a = pl_tracks.get(v, ("", ""))
            rows.append({"Title": t, "Artist": a, "Video ID": v}); added += 1

    # 5) desired set -> add the delta to the playlist (incremental; parts if >5k)
    seen, desired = set(), []
    for r in rows:
        v = (r.get("Video ID") or "").strip()
        if v and v not in seen:
            seen.add(v); desired.append(v)

    changed = newly or removed or added
    if DRY:
        print(f"[DRY] [sync][{name}]: {len(desired)} tracks | +{newly} resolved | -{removed} removed | "
              f"+{added} from playlist | {'would rewrite CSV' if changed else 'CSV unchanged'}", flush=True)
        return
    parts = ib.publish(base, desired)
    if changed:
        rewrite_csv(rows, file_block, parent_id, caption)
    print(f"[sync][{name}]: {len(desired)} tracks | +{newly} resolved | -{removed} removed | "
          f"+{added} from playlist | {[t for t, _ in parts]}", flush=True)


def main():
    only = [a for a in sys.argv[1:] if not a.startswith("--")]
    for b in children(PAGE):
        if b["type"] != "toggle":
            continue
        title = ttext(b); name = clean_name(title)
        if only:
            if name not in only:
                continue
        else:
            if not is_approved(title):
                continue
            if name in SKIP:
                print(f"skip (special, hand-built): {name}", flush=True); continue
        try:
            sync_toggle(b)
        except Exception as e:
            print(f"[sync][{name}]: FAILED - {e}", flush=True)
    ib.cache_flush()


if __name__ == "__main__":
    main()
