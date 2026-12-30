"""SoundCloud fallback for crate songs that aren't on YouTube Music.

Reads staged.csv (bucket == not_found), searches SoundCloud (public api-v2, scraped
client_id, browser TLS via curl_cffi), keeps only a strict version-preserving
match that is a full, streamable track (90 seconds to 12 minutes: no previews or
clips, no DJ mixes; no uploads that bundle several songs), and writes one file per channel:

    public/data/channel-soundcloud/<channel>.json
    [{"title", "artist", "soundcloudId", "permalink", "duration", "source"}]

The radio's channel panel merges these into the channel, and the player plays them
through the SoundCloud widget, handing back to YouTube for the next song.
Read-only against SoundCloud; nothing is written to any account. Resumable:
searches are cached in sc_cache.jsonl.

    python crates/audit/soundcloud_fallback.py               # crate songs (staged.csv)
    python crates/audit/soundcloud_fallback.py --collectors  # label / NTS / feed channels
"""
import csv, json, os, re, sys, time
from collections import defaultdict
from curl_cffi import requests

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
from matching import BAD, artist_ok, ratio, slug, split_version  # noqa: E402

OUT_DIR = os.path.join(ROOT, "public", "data", "channel-soundcloud")
CACHE_F = os.path.join(HERE, "sc_cache.jsonl")
MAX_MS = 12 * 60 * 1000
MIN_MS = 90 * 1000          # shorter uploads are usually clips/previews, not the track
PAUSE = 1.0
S = requests.Session(impersonate="chrome124")


def client_id():
    html = S.get("https://soundcloud.com", timeout=30).text
    for u in reversed(re.findall(r'src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)"', html)[-6:]):
        m = re.search(r'client_id:"([a-zA-Z0-9]{32})"', S.get(u, timeout=30).text)
        if m:
            return m.group(1)
    raise RuntimeError("could not get a SoundCloud client_id")


cache = {}
if os.path.exists(CACHE_F):
    for line in open(CACHE_F, encoding="utf-8"):
        d = json.loads(line); cache[d["q"]] = d["res"]
CID = None
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b")


def public_text(s):
    """Some people use an email address as a SoundCloud name. The cache is public, so drop it."""
    return EMAIL.sub("", s or "").strip()


def search(q):
    global CID
    if q in cache:
        return cache[q]
    CID = CID or client_id()
    for i in range(4):
        try:
            r = S.get("https://api-v2.soundcloud.com/search/tracks",
                      params={"q": q, "client_id": CID, "limit": 10}, timeout=30)
            if r.status_code == 401:
                CID = client_id(); continue
            if r.status_code == 429 or r.status_code >= 500:
                raise RuntimeError(f"HTTP {r.status_code}")   # transient: back off and retry
            if r.status_code != 200:                          # 4xx for this query: no result
                cache[q] = []
                with open(CACHE_F, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"q": q, "res": []}) + "\n")
                return []
            res = [{"id": t["id"], "title": public_text(t.get("title")),
                    "user": public_text((t.get("user") or {}).get("username")),
                    "artist": public_text((t.get("publisher_metadata") or {}).get("artist")),
                    "permalink": t.get("permalink_url"), "ms": t.get("full_duration") or t.get("duration") or 0,
                    "policy": t.get("policy"), "streamable": t.get("streamable", True)}
                   for t in r.json().get("collection", [])]
            cache[q] = res
            with open(CACHE_F, "a", encoding="utf-8") as f:
                f.write(json.dumps({"q": q, "res": res}, ensure_ascii=False) + "\n")
            time.sleep(PAUSE)
            return res
        except Exception as e:
            print(f"  search retry ({e.__class__.__name__}: {str(e)[:60]})", flush=True)
            time.sleep(8 * (i + 1))
    return None


def match(T, A, res):
    """Strict match: version-preserving title, artist in publisher metadata, the
    uploader name, or an 'Artist - Title' SoundCloud title. Full streamable tracks only."""
    sb, sv = split_version(T)
    for c in res:
        if c["policy"] not in ("ALLOW", "MONETIZE") or not c["streamable"] or not (MIN_MS <= (c["ms"] or 0) <= MAX_MS):
            continue
        if re.search(r"\s/\s|\bmegamix\b|\bmedley\b", c["title"], re.I):   # several songs in one upload
            continue
        title = c["title"]
        names = [c["artist"], c["user"]]
        if " - " in title:                       # "Artist - Title" uploads
            left, right = title.split(" - ", 1)
            names.append(left); title = right
        blob = (c["title"] + " " + c["user"]).lower()
        if any(b in blob for b in BAD) and not any(b in (T + A).lower() for b in BAD):
            continue
        cb, cv = split_version(title)
        # versions compared over the whole strings too, so an "Song (X Edit) - Artist"
        # upload can't slip through when its parts are read the other way round
        whole_c, whole_s = split_version(c["title"])[1], split_version(T)[1] | split_version(A)[1]
        if ratio(sb, cb) >= 0.92 and cv == sv and whole_c == whole_s and artist_ok(A, [n for n in names if n]):
            return c
    return None


def mmss(ms):
    s = int(ms // 1000); return f"{s // 60}:{s % 60:02d}"


def collector_rows():
    """--collectors: songs the label / NTS / feed collectors couldn't find on YouTube
    Music (sources/state/<id>.json "missing", queries like "Title - Artist")."""
    chans = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
    by_src = {c["source"]: c["id"] for c in chans if c.get("recipe") == "collect" and c.get("source")}
    out = []
    for src, cid in by_src.items():
        p = os.path.join(ROOT, "sources", "state", f"{src}.json")
        if not os.path.exists(p): continue
        for q in json.load(open(p)).get("missing", {}).values():
            if " - " in q:
                t, a = (x.strip() for x in q.split(" - ", 1))
                out.append({"crate": cid, "source_title": t, "source_artist": a, "source": src})
    return out


COLLECTORS = "--collectors" in sys.argv
rows = collector_rows() if COLLECTORS else [
    r for r in csv.DictReader(open(os.path.join(HERE, "staged.csv"), encoding="utf-8")) if r["bucket"] == "not_found"]
print(f"{len(rows)} rows not on YouTube Music", flush=True)
by_channel, found = defaultdict(list), 0
seen = defaultdict(set)
for n, r in enumerate(rows, 1):
    T, A = r["source_title"], r["source_artist"]
    res = search(f"{A} {T}")
    c = match(T, A, res or []) or match(A, T, res or [])   # some sources swap title and artist
    if c and c["id"] not in seen[r["crate"]]:
        seen[r["crate"]].add(c["id"]); found += 1
        by_channel[r["crate"]].append({"title": T, "artist": A, "soundcloudId": str(c["id"]),
                                       "permalink": c["permalink"], "duration": mmss(c["ms"]),
                                       "source": r["source"]})
    if n % 100 == 0:
        print(f"  {n}/{len(rows)}: {found} on SoundCloud", flush=True)

os.makedirs(OUT_DIR, exist_ok=True)
for ch, items in by_channel.items():
    with open(os.path.join(OUT_DIR, f"{ch}.json"), "w", encoding="utf-8") as f:
        json.dump(items, f, indent=1, ensure_ascii=False); f.write("\n")
print("done:", found, "songs on SoundCloud across", len(by_channel), "channels:",
      {k: len(v) for k, v in sorted(by_channel.items())}, flush=True)
