#!/usr/bin/env python3
"""One-way, NON-destructive page -> playlist builder.

Reads a Crate Maker toggle's Inspo CSV straight off the Notion page, resolves each
row (cached via inspo_to_ytm), and publishes a single capped [sync][<name>] playlist.
Unlike sync_page.py it does NOT rewrite the page CSV, so curated 'Source + Evidence'
columns/captions are left intact. Because it reads the live page, it handles
newly-added artists with no gdrive registry entry.

Run from ~/Projects/01-web-apps/pyaar-radio (browser.json). Env: NOTION_API_TOKEN.
    python build_from_page.py "Sam Gellaitry" "Rohaan" "Caribou / Daphni"
"""
import csv, io, json, os, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import inspo_to_ytm as ib

PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"
TOK = os.environ["NOTION_API_TOKEN"]
H = {"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28"}
ALIAS = {"Zack Fox": "Zach Fox", "Caribou / Daphni": "Caribou"}  # page title -> live playlist base
COOLDOWN = 30  # seconds between artists, to dodge YTM write throttling

# Commented out of the page builder on purpose (marked on the Notion page too):
#   Trivia Night ................ user runs/manages it himself; it's a plain playlist, not [sync].
#   Four Tet / Afro genre / Ilaiyaraaja .. SPECIAL hand-built playlists (inspo ∪ 'goated' crates /
#     7-artist union / two-way 302-track sync). Rebuild via new_batch.py / ilaiyaraaja_sync.py,
#     NOT this generic page builder, or you'll clobber them.
SKIP = {"Trivia Night", "Four Tet", "Afro genre", "Ilaiyaraaja"}


def napi(u):
    return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=H)))


def children(bid):
    out, cur = [], None
    while True:
        u = f"https://api.notion.com/v1/blocks/{bid}/children?page_size=100" + (f"&start_cursor={cur}" if cur else "")
        time.sleep(0.34)
        r = napi(u)
        out += r["results"]
        if not r.get("has_more"):
            return out
        cur = r["next_cursor"]


def ttext(bl):
    t = bl.get(bl["type"], {})
    return "".join(x.get("plain_text", "") for x in t.get("rich_text", []))


def inspo_rows(tid):
    for k in children(tid):
        if k["type"] == "toggle" and ttext(k).lower().startswith("inspo"):
            for g in children(k["id"]):
                if g["type"] == "file":
                    f = g["file"]
                    url = (f.get("file") or {}).get("url") or (f.get("external") or {}).get("url")
                    return list(csv.DictReader(io.StringIO(urllib.request.urlopen(url).read().decode("utf-8", "replace"))))
    return None


CHANNELS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data", "channels.json")


def repoint_channel(artist, pid, parts=()):
    """publish() replaces the playlist (new id), so point the radio channel at it.
    Crates past 5,000 songs also list their extra part playlists (played as one channel).
    Commit pyaar-radio channels.json afterwards; the daily playlist sync then
    snapshots the new id for the Channels tab."""
    if not os.path.exists(CHANNELS): return
    d = json.load(open(CHANNELS))
    hit = [c for c in d["channels"] if c.get("source") == "crate-maker" and c["name"].lower() == artist.lower()]
    for c in hit:
        c["playlistId"] = pid
        if parts: c["parts"] = list(parts)
        else: c.pop("parts", None)
    if hit:
        with open(CHANNELS, "w") as f: json.dump(d, f, indent=2, ensure_ascii=False); f.write("\n")
        print(f"  channel {hit[0]['id']} -> {pid}", flush=True)
    else:
        print(f"  !! no radio channel named {artist!r}; channels.json unchanged", flush=True)


def build_one(name, togs):
    """Resolve a toggle's current page Inspo CSV and publish its [sync] playlist. True on
    success/skip, False on a (retryable) API failure."""
    if name in SKIP:
        print(f"skip (excluded/special, see SKIP): {name}", flush=True)
        return True
    tid = togs.get(name)
    if not tid:
        print(f"skip (toggle not found): {name}", flush=True)
        return True
    rows = inspo_rows(tid)  # downloaded fresh each call, so it reflects live page edits
    if rows is None:
        print(f"skip (no inspo file): {name}", flush=True)
        return True
    ids = []
    for r in rows:
        v = ib.resolve(r.get("Title", ""), r.get("Artist", ""))
        if v and v not in ids:
            ids.append(v)
    ib.cache_flush()
    base = f"[sync][{ALIAS.get(name, name)}]"
    try:
        parts = ib.publish(base, ids)
        print(f"{base}: {len(ids)}/{len(rows)} matched, {[t for t, _ in parts]}", flush=True)
        if parts:
            repoint_channel(ALIAS.get(name, name), parts[0][1], [p for _, p in parts[1:]])
            try:   # keep the toggle's "🎧 YouTube Music:" line pointing at the new playlist
                import ytm_labels
                ytm_labels.label_toggle(tid, parts[0][0], parts[0][1], ALIAS.get(name, name), crate=name,
                                        extra=[(t, p) for t, p in parts[1:]])
            except Exception as e:
                print(f"  (toggle label not updated: {str(e)[:60]})", flush=True)
        return True
    except Exception as e:
        print(f"{base}: FAILED - {e}", flush=True)
        return False


def main():
    want = sys.argv[1:]
    togs = {ttext(b).split(" - ")[0].strip(): b["id"] for b in children(PAGE) if b["type"] == "toggle"}
    pending, failed = list(want), []
    for rnd in range(3):  # burst-throttle failures get up to 3 attempts; resolve is cached so retries are cheap
        failed = []
        for i, name in enumerate(pending):
            if not build_one(name, togs):
                failed.append(name)
            if i < len(pending) - 1:
                time.sleep(COOLDOWN)
        if not failed:
            break
        print(f"--- round {rnd + 1}: {len(failed)} failed, retrying after cooldown: {failed} ---", flush=True)
        time.sleep(90)
        pending = failed
    if failed:
        print(f"STILL FAILED after retries: {failed}", flush=True)
    ib.cache_flush()


if __name__ == "__main__":
    main()
