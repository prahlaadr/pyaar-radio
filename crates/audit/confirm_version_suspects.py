"""READ-ONLY: confirm (or clear) the review's wrong-version suspects in collector playlists.

Input:  ~/Desktop/pyaar-radio-collector-version-suspects.csv (review, Dec 16, 2026)
Output: ~/Desktop/pyaar-radio-version-confirmed.csv  (verdict per suspect)

For each suspect, re-read the source group it came from (NTS episode tracklist,
Bandcamp release, Discogs release, pi.fyi thread) through the collector's own adapter,
find the exact source line whose token key matches, and compare versions with the
audit matcher (crates/audit/matching.split_version). Only a real version difference
(remix vs original, dub, VIP, live, a cappella, a different named edit) is
"confirmed_mismatch". Labels like bonus / digital / remaster / single / album
version are not versions. Nothing is written anywhere except the output CSV.
"""
import csv, importlib, json, os, re, sys, time
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(ROOT, "sources"))
from matching import split_version  # noqa: E402
import core  # noqa: E402

IN = os.path.expanduser("~/Desktop/pyaar-radio-collector-version-suspects.csv")
OUT = os.path.expanduser("~/Desktop/pyaar-radio-version-confirmed.csv")
NOT_A_VERSION = re.compile(r"^(bonus( track)?( version)?|digital( bonus)?( version)?|single( version)?|album( version)?|"
                           r"original( mix| version)?|main( mix)?|stereo|mono|explicit|clean|radio)$")
REG = json.load(open(os.path.join(ROOT, "sources", "sources.json")))


def norm_tags(tags):
    return {t for t in tags if not NOT_A_VERSION.match(t)}


rows = list(csv.DictReader(open(IN, encoding="utf-8")))
by_src = defaultdict(list)
for r in rows:
    by_src[r["source"]].append(r)

out = []
for sid, items in by_src.items():
    cfg = REG.get(sid)
    if not cfg:
        for r in items: out.append({**r, "verdict": "unknown_source", "source_line": ""}); continue
        continue
    ad = importlib.import_module(f"adapters.{cfg['adapter']}")
    groups = {}
    try:
        for g in ad.list_groups(cfg):
            groups.setdefault(g.get("date", ""), []).append(g)
    except Exception as e:
        for r in items: out.append({**r, "verdict": f"source_unreadable ({e.__class__.__name__})", "source_line": ""})
        continue
    cache = {}
    for r in items:
        want = r["source_query_tokens"].strip()
        line = None
        cands = groups.get(r["release_or_episode"]) or [g for gs in groups.values() for g in gs]  # Bandcamp: dates unknown until read
        for g in cands:
            gid = g["id"]
            if gid not in cache:
                try:
                    cache[gid] = ad.fetch_queries(cfg, g) or []
                except Exception:
                    cache[gid] = []
                time.sleep(0.3)
            line = next((q for q in cache[gid] if core.key(q) == want), None)
            if line: break
        if not line:
            out.append({**r, "verdict": "source_line_not_found", "source_line": ""}); continue
        title = line.split(" - ")[0] if " - " in line else line
        sv = norm_tags(split_version(title)[1] | split_version(line)[1])
        mv = norm_tags(split_version(r["matched_title"])[1])
        verdict = "confirmed_mismatch" if sv != mv else "ok_same_version"
        out.append({**r, "verdict": verdict, "source_line": line, "source_version": "; ".join(sorted(sv)) or "(plain)",
                    "matched_version": "; ".join(sorted(mv)) or "(plain)"})
    print(f"{sid}: {len(items)} checked", flush=True)

cols = ["verdict", "source", "channel", "source_line", "source_version", "matched_artist", "matched_title",
        "matched_version", "video_id", "release_or_episode", "play", "why"]
with open(OUT, "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore"); w.writeheader(); w.writerows(out)
from collections import Counter
print(Counter(o["verdict"] for o in out))
