#!/usr/bin/env python3
"""One answer key for both matchers. tests/matcher_golden.csv holds real cases (wrong
versions found in the Dec 2026 review, plus the owner's decisions from the Notion table
"Crate Review: version check" once he makes them; see scripts/golden_from_review.py).

Every row is checked against BOTH matchers, so they cannot drift apart:
  - collectors: sources/core.py  (_match_in / _fuzzy_in)
  - crates:     crates/audit/matching.py  (split_version / artist_ok)

    expect             collectors                       crates
    same               auto-add                         same song, same version
    different_version  parked in review, never added    not the same version
    different_song     no match                         not the same song
Offline. python tests/test_matchers.py
"""
import csv, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources")); sys.path.insert(0, os.path.join(ROOT, "crates", "audit"))
import core, matching

def collectors(q, title, artist):
    res = [{"videoId": "v", "title": title, "artists": [{"name": artist}]}]
    m = core._match_in(q, res) or core._fuzzy_in(q, res)
    if not m: return "different_song"
    return "different_version" if m.get("version_mismatch") else ("same" if not m.get("single") else "review")

def crates(q, title, artist):
    st, sa = core.split_parts(q) or (q, "")
    sb, sv = matching.split_version(st); cb, cv = matching.split_version(title)
    if not (matching.ratio(sb, cb) >= 0.9 and matching.artist_ok(sa, [artist])): return "different_song"
    return "same" if sv == cv else "different_version"

fails = 0
with open(os.path.join(ROOT, "tests", "matcher_golden.csv"), encoding="utf-8", newline="") as f:
    rows = list(csv.DictReader(f))
for r in rows:
    for name, fn in (("collectors", collectors), ("crates", crates)):
        got = fn(r["query"], r["result_title"], r["result_artist"])
        if got != r["expect"]:
            fails += 1; print(f"FAIL {name}: {r['query']!r} vs {r['result_title']!r} / {r['result_artist']!r}: expected {r['expect']}, got {got}")
print(f"{len(rows)} golden cases x 2 matchers, {fails} failed")
sys.exit(1 if fails else 0)
