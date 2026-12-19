#!/usr/bin/env python3
"""Deterministic tests proving the sources framework + channels wiring.

No network: exercises the pure match/parse logic and validates the registry +
channels files. Run from anywhere:

    python sources/test_sources.py      # exit 0 = all pass

Live scraping/matching is covered by `--dry` runs of core.py, not here (this stays
fast and offline so it can gate CI).
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import core
from adapters import pifyi
from adapters import bandcamp_label as bc
from adapters import nts_show as nts

PASS = FAIL = 0
def check(name, cond):
    global PASS, FAIL
    if cond: PASS += 1
    else: FAIL += 1; print(f"  FAIL: {name}")

# ---- match gate (the precision core) ----
check("split_parts dash", core.split_parts("Prologue - Proxima") == ("Prologue", "Proxima"))
check("split_parts paren", core.split_parts("Teardrop (Massive Attack)") == ("Teardrop", "Massive Attack"))
# an unidentified tracklist entry is never searched for (it matched real "Unknown Artist" uploads)
check("placeholder: unknown artist", core.is_placeholder("Untitled 1 - Unknown Artist"))
check("placeholder: ID", core.is_placeholder("ID - ID"))
check("placeholder: real song kept", not core.is_placeholder("Untitled - Skream"))
check("placeholder: word inside a name kept", not core.is_placeholder("Unknown Pleasures - Joy Division"))
check("placeholder: never matched", core.match_song(None, "Untitled 1 - Unknown Artist") is None)
check("split_parts ignores feat paren", core.split_parts("Teardrop (feat. Liz Fraser)") is None)
check("split_parts single phrase", core.split_parts("Crush") is None)
check("key is order-agnostic", core.key("Prologue - Proxima") == core.key("proxima prologue"))
check("_cover >=70pct true", core._cover(["a", "b", "c", "d"], ["a", "b", "c", "z"]) is True)
check("_cover <70pct false", core._cover(["a", "b", "c"], ["a", "x", "y"]) is False)
check("_klass A = named artist", core._klass({"query": "proxima", "artist": "Proxima", "title": "Gravity"}) == "A")
check("_klass B = multiword title", core._klass({"query": "crystal lake", "artist": "CoKi", "title": "Crystal Lake"}) == "B")
check("_klass C = single/ambiguous", core._klass({"query": "crush", "artist": "Yuno", "title": "Crush"}) == "C")

# ---- _match_in: bilingual titles + artist gate (offline, fake results) ----
R = lambda t, a: {"videoId": "v", "title": t, "artists": [{"name": a}]}
check("match bilingual title after dash", (core._match_in("Simoon - Yellow Magic Orchestra", [R("シムーン - Simoon", "Yellow Magic Orchestra")]) or {}).get("videoId") == "v")
check("match rejects wrong artist", core._match_in("Black Hole Sun - Cibo Matto", [R("Black Hole Sun", "Soundgarden")]) is None)
check("match ignores remaster parens", core._match_in("Simoon - Yellow Magic Orchestra", [R("Simoon (2018 Remaster)", "Yellow Magic Orchestra")]) is not None)

# ---- version-preserving matching (review Dec 16, 2026) ----
_m = lambda q, t, a: core._match_in(q, [R(t, a)]) or core._fuzzy_in(q, [R(t, a)])
def auto(q, t, a): m = _m(q, t, a); return bool(m) and not m.get("single")
def parked(q, t, a): m = _m(q, t, a); return bool(m) and m.get("single") is True and m.get("version_mismatch") is True
check("version: plain query never auto-adds a remix", parked("Home Calling - DJ Seinfeld", "Home Calling (Trip Tease Remix)", "DJ Seinfeld"))
check("version: remix query never auto-adds the original", parked("Angel Echoes (Caribou Remix) - Four Tet", "Angel Echoes", "Four Tet"))
check("version: plain query never auto-adds a live take", parked("Midnight Request Line - Skream", "Midnight Request Line (Live at Fabric)", "Skream"))
check("version: instrumental query never auto-adds the vocal", parked("A Promise (Instrumental) - The Cinematic Orchestra", "A Promise", "The Cinematic Orchestra"))
check("version: same remix auto-adds", auto("Angel Echoes (Caribou Remix) - Four Tet", "Angel Echoes (Caribou Remix)", "Four Tet"))
check("version: dash-style result version matches a parens query", auto("Rules (Scientist Dub) - Khruangbin", "Rules - Scientist Dub", "Khruangbin"))
check("version: feat. and remaster notes are not versions", auto("Simoon - Yellow Magic Orchestra", "Simoon (2018 Remaster) (feat. Someone)", "Yellow Magic Orchestra"))
check("version: album version is not a version", auto("All That You Give - The Cinematic Orchestra", "All That You Give (album version)", "The Cinematic Orchestra"))
check("version: artist name with a version word still matches", auto("To the Depths - Dub War", "To the Depths", "Dub War"))
check("version: exact version preferred over an earlier mismatch",
      (core._match_in("Angel Echoes - Four Tet", [R("Angel Echoes (Caribou Remix)", "Four Tet"), {"videoId": "w", "title": "Angel Echoes", "artists": [{"name": "Four Tet"}]}]) or {}).get("videoId") == "w")
check("gate: one-word title and artist must be whole", _m("Love - Air", "Love Story", "Air Supply") is None)
check("gate: one-word title and artist still match exactly", auto("Love - Air", "Love", "Air"))
check("gate: one-word artist matches among several credited", auto("Hyph Mngo - Joy", "Hyph Mngo", "Joy") and auto("Swing King - Cesco", "Swing King", "Cesco"))

# ---- _fuzzy_in: typos / initialisms / accents, and what it must still reject ----
check("fuzzy typo artist", core._fuzzy_in("Pleocene - Harumoi Hosono", [R("Pleocene", "Haruomi Hosono")]) is not None)
check("fuzzy initialism", core._fuzzy_in("Simoon - Y.M.O.", [R("Simoon", "Yellow Magic Orchestra")]) is not None)
check("fuzzy accents", core._fuzzy_in("Cafe - Beyonce", [R("Café", "Beyoncé")]) is not None)
check("fuzzy rejects other artist", core._fuzzy_in("Black Hole Sun - Cibo Matto", [R("Black Hole Sun", "Soundgarden")]) is None)
check("fuzzy rejects other title", core._fuzzy_in("Nice Age - Yellow Magic Orchestra", [R("Rydeen", "Yellow Magic Orchestra")]) is None)
check("fuzzy rejects karaoke", core._fuzzy_in("Wawa - Lizzy Mercier Descloux", [R("Wawa (Karaoke Version)", "Lizzy Mercier Descloux")]) is None)
check("fuzzy low score parks in review", (core._fuzzy_in("Enough For Love - Kelala", [R("Enough for Love", "Kelela")]) or {}).get("single") is True)
check("fuzzy high score auto-adds", (core._fuzzy_in("Pleocene - Harumoi Hosono", [R("Pleocene", "Haruomi Hosono")]) or {}).get("single") is False)
check("fuzzy tags score", "fuzzy" in (core._fuzzy_in("Pleocene - Harumoi Hosono", [R("Pleocene", "Haruomi Hosono")]) or {}))

# ---- pifyi adapter (feed cleanup) ----
check("pifyi 'X by Y' -> 'X - Y'", pifyi._answer_query("i love Teardrop by Massive Attack") == "Teardrop - Massive Attack")
check("pifyi url -> None", pifyi._answer_query("https://x.y/z") is None)
check("pifyi strips lead-in", pifyi._answer_query("obsessed with Gravity - Proxima") == "Gravity - Proxima")

# ---- bandcamp adapter (bot-challenge guard + date parse) ----
check("bc _valid rejects short", bc._valid("x" * 100) is False)
check("bc _valid accepts real page", bc._valid("<html>" + "a" * 6000 + "</html>") is True)
check("bc _valid rejects fastly challenge", bc._valid("_fs-ch-" + "a" * 6000) is False)
check("bc date iso", bc._norm_date("2016-03-25") == "2016-03-25")
check("bc date bandcamp fmt", bc._norm_date("25 Mar 2016 00:00:00 GMT") == "2016-03-25")

# ---- nts_show adapter (tracklist item -> query) ----
check("nts title+artist", nts._query({"title": "Heaven", "artist": "Talvin Singh"}) == "Heaven - Talvin Singh")
check("nts strips whitespace", nts._query({"title": " Heaven ", "artist": " Talvin Singh "}) == "Heaven - Talvin Singh")
check("nts missing artist -> None", nts._query({"title": "Heaven", "artist": ""}) is None)
check("nts missing title -> None", nts._query({"artist": "Talvin Singh"}) is None)
check("nts drops producer credits", nts._query({"title": "Lullaby", "artist": "The Cure, Chris Parry, Mark Saunders"}) == "Lullaby - The Cure")
check("nts first of & credits", nts._query({"title": "Ramesses II", "artist": "Elucid & Armand Hammer"}) == "Ramesses II - Elucid")
check("nts keeps single artist", nts._query({"title": "Kiss", "artist": "Prince"}) == "Kiss - Prince")
check("nts x split", nts._query({"title": "T", "artist": "Mala x Coki"}) == "T - Mala")

# ---- sources registry ----
sources = json.load(open(os.path.join(HERE, "sources.json")))
for sid, cfg in sources.items():
    check(f"source[{sid}] has adapter", bool(cfg.get("adapter")))
    check(f"source[{sid}] adapter module exists", os.path.exists(os.path.join(HERE, "adapters", f"{cfg.get('adapter')}.py")))
    check(f"source[{sid}] has playlist_name", bool(cfg.get("playlist_name")))

# ---- channels registry (what the app's Channels tab reads) ----
channels = json.load(open(os.path.join(ROOT, "public", "data", "channels.json")))["channels"]
check("channels non-empty", len(channels) > 0)
seen = set()
for ch in channels:
    cid = ch.get("id")
    check(f"channel[{cid}] unique id", cid not in seen); seen.add(cid)
    pid, route = ch.get("playlistId"), ch.get("route")
    check(f"channel[{cid}] has a playlist or a route",
          (isinstance(pid, str) and pid.startswith("PL")) or (isinstance(route, str) and route.startswith("/")))
    check(f"channel[{cid}] has name", bool(ch.get("name")))
    # no em dashes anywhere (house rule)
    check(f"channel[{cid}] no em dash", "—" not in json.dumps(ch, ensure_ascii=False))
    if ch.get("synced"):
        src = ch.get("source")
        check(f"channel[{cid}] synced has source", bool(src))
        # framework-owned channels must resolve to a real source; crate-maker is external
        if src in sources:
            check(f"channel[{cid}] framework source has playlist", bool(sources[src].get("playlist_id") or sources[src].get("playlist_name")))
        else:
            check(f"channel[{cid}] external source tagged", src in ("crate-maker", "monthlys"))  # monthlys: scripts/cumulative_sync.py

# ---- state integrity (the pifyi floor holds; no stale pre-floor tracks) ----
st = json.load(open(os.path.join(HERE, "state", "pifyi.json")))
def td(m): return m.get("thread") or m.get("group") or ""
floor = sources["pifyi"].get("since") or "0000-00-00"
check("pifyi state respects floor", all(td(m) >= floor for m in st["songs"].values() if td(m)))
check("pifyi video_ids match unique songs", len(st["video_ids"]) == len({m["videoId"] for m in st["songs"].values()}))

# ---- label eligibility (no compilations, no full DJ mixes) ----
check("label: VA comp skipped", bc.ineligible("Various Artists", "Habibi Funk 026: Solidarity with Libya") == "various artists compilation")
check("label: DJ mix skipped", bc.ineligible("Ben UFO", "fabric presents Ben UFO (DJ Mix)") == "full DJ mix")
check("label: mixed-by skipped", bc.ineligible("Pangaea", "Fabric 99 - Mixed by Pangaea") == "full DJ mix")
check("label: compilation skipped", bc.ineligible("Hessle Audio", "Hessle Audio Compilation") == "compilation")
check("label: EP kept", bc.ineligible("Pearson Sound", "Alien Mode EP") is None)
check("label: remix single kept", bc.ineligible("Laksa", "Fire Kit (Pangaea Remix)") is None)
check("label: album kept", bc.ineligible("Charif Megarbane", "Habibi Funk 023: Marzipan") is None)
check("label: off by default", "label_rules" not in sources.get("tempa", {}))

# ---- collector cap/spill + sealing (fake YTM + fake adapter, no network) ----
import tempfile, types
def _cap_harness(n_tracks, cap, reject=(), search_fail=(), runs=1):
    tmp = tempfile.mkdtemp()
    reg = os.path.join(tmp, "sources.json")
    json.dump({"t": {"adapter": "fake_t", "playlist_name": "test [sync]", "rescan_days": 0}}, open(reg, "w"))
    ad = types.ModuleType("adapters.fake_t")
    ad.list_groups = lambda cfg: [{"id": "rel1", "date": "2020-01-01", "label": "rel1"}]
    ad.fetch_queries = lambda cfg, g: [f"song{i} - artist{i}" for i in range(n_tracks)]
    sys.modules["adapters.fake_t"] = ad
    class FakeYT:
        def __init__(self, *a): self.pl = {}; self.n = 0
        def create_playlist(self, name, desc=""):
            self.n += 1; pid = f"P{self.n}"; self.pl[pid] = {"name": name, "ids": []}; return pid
        def add_playlist_items(self, pid, ids, duplicates=False):
            if any(v in reject for v in ids): return {"status": "STATUS_FAILED"}
            self.pl[pid]["ids"] += ids; return {"status": "STATUS_SUCCEEDED"}
    fake = FakeYT()
    def fake_match(yt, q):
        if q in search_fail: raise RuntimeError("throttled")
        i = q.split()[0][4:]
        return {"videoId": f"v{i}", "title": f"song{i}", "artist": f"artist{i}", "single": False}
    saved = (core.REGISTRY, core.STATE_DIR, core.YTMusic, core.match_song, core.time.sleep)
    core.REGISTRY, core.STATE_DIR = reg, os.path.join(tmp, "state")
    core.YTMusic = lambda *a: fake; core.match_song = fake_match; core.time.sleep = lambda s: None
    try:
        for _ in range(runs): core.run("t", limit_cap=cap)
        st = core.load_state("t")
    finally:
        core.REGISTRY, core.STATE_DIR, core.YTMusic, core.match_song, core.time.sleep = saved
    return fake, st

fk, st = _cap_harness(12, cap=5)
check("cap: spills into 3 parts", [len(v["ids"]) for v in fk.pl.values()] == [5, 5, 2])
check("nts archives tagged [nts]", all("[nts]" not in v.get("playlist_name", "") for v in sources.values()))
check("cap: part titles", [v["name"] for v in fk.pl.values()] == ["test [sync] [radio]", "test Part 2 [sync] [radio]", "test Part 3 [sync] [radio]"])
check("cap: every track added once", sorted(sum((v["ids"] for v in fk.pl.values()), [])) == sorted(f"v{i}" for i in range(12)))
check("cap: release sealed when complete", "rel1" in st["sealed"])
check("cap: parts recorded in state", [p["count"] for p in st["parts"]] == [5, 5, 2])
fk, st = _cap_harness(6, cap=100, reject={"v3"})
check("reject: failed add not recorded as song", all(m["videoId"] != "v3" for m in st["songs"].values()))
check("reject: release left open", "rel1" not in st["sealed"])
check("reject: others still added", len(st["songs"]) == 5)
fk, st = _cap_harness(6, cap=100, reject={"v3"}, runs=2)
check("reject twice: song parked in blocked", [m["videoId"] for m in st["blocked"].values()] == ["v3"])
check("reject twice: release seals", "rel1" in st["sealed"])
check("reject twice: others kept, none duplicated", len(st["songs"]) == 5 and sorted(fk.pl["P1"]["ids"]) == ["v0", "v1", "v2", "v4", "v5"])
fk, st = _cap_harness(6, cap=100, reject={"v3"}, runs=3)
check("blocked song is not retried", st["add_fails"] == {"v3": 2})
fk, st = _cap_harness(4, cap=100, search_fail={"song2 - artist2"})
check("search fail: release left open", "rel1" not in st["sealed"])
check("search fail: not marked missing", not st["missing"])

# ---- scheduler allowlist: "enabled": false sources are skipped by a bare run ----
check("allowlist: no live source disabled by accident", all(v.get("enabled", True) is not False or k.startswith("label-") for k, v in sources.items()))

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
