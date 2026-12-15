"""READ-ONLY: stage exact-video-ID add candidates for the Dec 15, 2026 dry run (step 3).

Input:  rows.csv from source_rows.py (repeatable), else
        crate-playlist-audit-standard.xlsx ("Track review", Result == "No clear match")
        membership.csv (from export_membership.py: live rows across all parts)
Output: staged.csv (one row per source row, with bucket + reason), stage_cache.jsonl
        (resumable search cache). Never writes to YouTube Music, Notion or crate CSVs.

Search is ANONYMOUS (no account), one query at a time with a pause.
Matching is version-preserving: a remix/edit/dub/VIP in the source must match the
same version in the candidate, and a plain source title must not match a remix.

Buckets: ready, already_present, duplicate_source, ambiguous, not_found,
         mapping_blocked, deferred
"""
import csv, difflib, json, os, re, sys, time, unicodedata
from ytmusicapi import YTMusic

HERE = os.path.dirname(os.path.abspath(__file__))
PAUSE = 1.2
DEFERRED_CRATES = {"ilaiyaraaja"}              # read-only library, not in this backfill
DONE = {("salute", "understand", "isaac carter")}  # added + verified Dec 15 (fKmAXGtksWI)
sys.path.insert(0, HERE)
from matching import BAD, NO_VERSION, artist_names, artist_ok, key, ratio, slug, split_version  # noqa: E402
DONE = {("salute", "understand", "isaac carter")}  # added + verified Dec 15 (fKmAXGtksWI)

# ---------- inputs ----------
def load_review():
    """Input rows: rows.csv from source_rows.py (repeatable, straight from Crate
    Maker) when present, else the Dec 15, 2026 workbook's "No clear match" rows."""
    rp = os.path.join(HERE, "rows.csv")
    if os.path.exists(rp):
        return [{"Crate": r["crate"], "Source track": r["title"], "Source artist": r["artist"],
                 "Source / film": r["source"]} for r in csv.DictReader(open(rp, encoding="utf-8"))]
    import openpyxl
    wb = openpyxl.load_workbook(os.path.join(HERE, "crate-playlist-audit-standard.xlsx"), read_only=True)
    rows = list(wb["Track review"].iter_rows(values_only=True))
    hdr = rows[4]
    out = []
    for r in rows[5:]:
        if not r or not r[0]: continue
        d = dict(zip(hdr, r))
        if d["Result"] == "No clear match":
            out.append(d)
    return out

CRATE_SLUG = {}  # workbook crate name -> channel id
def crate_id(name):
    s = slug(name).replace(" ", "-")
    return {"caribou-daphni": "caribou", "zack-fox": "zach-fox"}.get(s, s)

members = {}  # crate -> {"ids": set, "keys": set, "parts": [(part, pid, count)], "complete": bool}
for m in json.load(open(os.path.join(HERE, "playlists.json"))):
    c = members.setdefault(m["crate"], {"ids": set(), "keys": set(), "parts": [], "complete": True, "owner": set()})
    c["parts"].append((m["part"], m["playlist_id"], m.get("rows_read", 0)))
    c["complete"] &= bool(m.get("complete"))
    c["owner"].add(m.get("owner"))
for r in csv.DictReader(open(os.path.join(HERE, "membership.csv"), encoding="utf-8")):
    c = members[r["crate"]]
    if r["video_id"]: c["ids"].add(r["video_id"])
    c["keys"].add(key(r["title"], r["artists"]))

# ---------- search (anonymous, cached, resumable) ----------
CACHE_F = os.path.join(HERE, "stage_cache.jsonl")
cache = {}
if os.path.exists(CACHE_F):
    for line in open(CACHE_F, encoding="utf-8"):
        d = json.loads(line); cache[d["q"]] = d["res"]
yt = YTMusic()
def search(q):
    if q in cache: return cache[q]
    for i in range(4):
        try:
            res = yt.search(q, filter="songs", limit=8) or []
            break
        except Exception:
            time.sleep(10 * (i + 1))
    else:
        return None  # search failed: retryable, not "not found"
    res = [{"videoId": r.get("videoId"), "title": r.get("title"),
            "artists": [a.get("name") for a in r.get("artists") or []],
            "album": (r.get("album") or {}).get("name") if r.get("album") else None,
            "isAvailable": r.get("isAvailable", True)} for r in res if r.get("videoId")]
    cache[q] = res
    with open(CACHE_F, "a", encoding="utf-8") as f: f.write(json.dumps({"q": q, "res": res}) + "\n")
    time.sleep(PAUSE)
    return res

PLAY_F = os.path.join(HERE, "play_cache.json")
play_cache = json.load(open(PLAY_F)) if os.path.exists(PLAY_F) else {}
def playable(vid):
    if vid in play_cache: return play_cache[vid]
    r = None
    for i in range(3):
        try:
            r = yt.get_song(vid).get("playabilityStatus", {}).get("status") == "OK"; break
        except Exception:
            time.sleep(8 * (i + 1))
    if r is not None:
        play_cache[vid] = r; json.dump(play_cache, open(PLAY_F, "w"))
        time.sleep(PAUSE)
    return r

# ---------- classify ----------
rows = load_review()
print(f"{len(rows)} no-clear-match rows", flush=True)
out = open(os.path.join(HERE, "staged.csv"), "w", newline="", encoding="utf-8")
w = csv.writer(out)
w.writerow(["crate", "source_title", "source_artist", "source", "bucket", "reason",
            "video_id", "cand_title", "cand_artists", "cand_album", "dest_playlist_id", "dest_part"])
staged_keys = {}
staged_ids = set()
for n, d in enumerate(rows, 1):
    crate, T, A = crate_id(d["Crate"]), str(d["Source track"] or ""), str(d["Source artist"] or "")
    src = d.get("Source / film") or ""
    if n % 100 == 0: out.flush(); print(f"  {n}/{len(rows)}", flush=True)
    def put(bucket, reason, c=None, dest=("", "")):
        w.writerow([crate, T, A, src, bucket, reason, (c or {}).get("videoId", ""), (c or {}).get("title", ""),
                    "; ".join((c or {}).get("artists") or []), (c or {}).get("album") or "", dest[0], dest[1]])
    if crate in DEFERRED_CRATES:
        put("deferred", "Ilaiyaraaja is a read-only library in this pass"); continue
    if (crate, slug(T), (artist_names(A) or [""])[0]) in DONE:
        put("already_present", "added + verified Dec 15 (fKmAXGtksWI)", {"videoId": "fKmAXGtksWI"}); continue
    mem = members.get(crate)
    if not mem:
        put("mapping_blocked", "no channel/playlist mapping for this crate"); continue
    if not mem["complete"] or src == "INCOMPLETE READ":
        put("mapping_blocked", "live playlist read incomplete; can't prove absence"); continue
    k = key(T, A)
    if k in mem["keys"]:
        put("already_present", "version-preserving title+artist key already in playlist"); continue
    if (crate, k) in staged_keys:
        put("duplicate_source", f"same recording as an earlier source row ({staged_keys[(crate, k)]})"); continue
    staged_keys[(crate, k)] = f"{T} - {A}"
    res = search(f"{T} {A}")
    if res is None:
        put("deferred", "search failed (retryable)"); continue
    strict, near = [], []
    for tt, aa in ((T, A), (A, T)):          # some sources swap title and artist
        sb, sv = split_version(tt)
        for c in res:
            blob = ((c["title"] or "") + " " + " ".join(c["artists"])).lower()
            if any(b in blob for b in BAD) and not any(b in (T + A).lower() for b in BAD): continue
            cb, cv = split_version(c["title"])
            if ratio(sb, cb) >= 0.92 and artist_ok(aa, c["artists"]):
                (strict if cv == sv else near).append(c)
        if strict: break
    if not strict:
        if near:
            put("ambiguous", "only a different version found: " + "; ".join(sorted(split_version(near[0]["title"])[1]) or ["(plain)"]), near[0])
        else:
            put("not_found", "no exact title+artist result on YouTube Music")
        continue
    c = strict[0]
    if not c.get("isAvailable", True):
        put("not_found", "match is unavailable", c); continue
    if c["videoId"] in mem["ids"]:
        put("already_present", "exact video ID already in playlist", c); continue
    if key(c["title"], "; ".join(c["artists"])) in mem["keys"]:
        put("already_present", "same recording already in playlist under another upload", c); continue
    play = playable(c["videoId"])
    if play is not True:
        put("not_found" if play is False else "deferred",
            "match is unplayable" if play is False else "playability check failed (retryable)", c); continue
    if (crate, c["videoId"]) in staged_ids:
        put("duplicate_source", "resolves to the same video as an earlier staged row", c); continue
    staged_ids.add((crate, c["videoId"]))
    # destination: last part with room (no Part 2 expected; flagged if needed)
    part, pid, cnt = sorted(mem["parts"])[-1]
    put("ready", "exact title, version and artist", c, (pid, part))
out.close()
print("done", flush=True)
