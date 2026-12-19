#!/usr/bin/env python3
"""Shared engine for every "source -> one YT Music playlist" job.

A *source* is an adapter module that yields candidate items; this core does the
identical downstream work for all of them:

    adapter.groups(cfg)  ->  match each query to a YTM *song* (strict gate, no
    blind-adds)  ->  dedup (by normalized text AND videoId)  ->  batch-add to the
    source's playlist  ->  seal processed groups  ->  persist state (idempotent).

The only per-source code is the adapter (see adapters/). Everything here is shared.

A "group" is the adapter's unit of idempotency: a pi.fyi thread, a Bandcamp
release, etc. Each group is {id, date (YYYY-MM-DD), label, queries:[str]}.
Groups older than cfg["rescan_days"] get sealed (never re-scanned); younger ones
are re-scanned every run to catch late additions. Dedup makes re-scans cheap.

Matching is ported verbatim from the proven pi-fyi-sync pipeline:
  - "Title - Artist" / "Title (Artist)" answers must cover BOTH parts (order-
    agnostic) -> confident auto-add.
  - a bare single phrase is parked in `review`; the final promote pass then adds
    the obvious ones (A: named an exact artist, B: multi-word exact title) and
    leaves genuinely ambiguous single words (C) parked.
Karaoke/cover/kids results are blocklisted on title OR artist.
"""
import csv, difflib, importlib, json, os, re, socket, sys, time, unicodedata
socket.setdefaulttimeout(60)   # ytmusicapi/requests have no default timeout; a dead connection otherwise hangs the run
from datetime import datetime, timezone, timedelta
from ytmusicapi import YTMusic

HERE = os.path.dirname(os.path.abspath(__file__))
REGISTRY = os.path.join(HERE, "sources.json")
AUTH = os.path.join(os.path.dirname(HERE), "browser.json")   # written from secret in CI
STATE_DIR = os.path.join(HERE, "state")

BAD = ("karaoke", "tribute", "made famous", "as made popular", "originally performed",
       "instrumental", "sped up", "sped-up", "slowed", "nightcore", "8d audio",
       "8 bit", "8-bit", "cover version", "in the style of", "hit crew", "kidz bop",
       "children's music", "toddler", "lullaby", "ringtone", "countdown singers",
       "lullabies", "baby sleep", "music box")
QUALIFIER = re.compile(r"^\s*(feat|ft|featuring|prod|with|deluxe|remaster|remastered|live|"
                       r"remix|edit|version|acoustic|demo|mono|stereo|bonus)\b", re.I)

def log(m): print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {m}", flush=True)

# Time budget for one run, in minutes (SOURCES_WATCHDOG_MIN, default 45). Checked against
# the wall clock between releases, so it also holds across laptop sleep; state is saved
# after every release, so a run that stops here resumes where it left off.
WATCHDOG_MIN = float(os.environ.get("SOURCES_WATCHDOG_MIN", "45"))
_DEADLINE = [None]
class TimeUp(Exception): pass
def _check_time():
    if _DEADLINE[0] is not None and time.time() > _DEADLINE[0]:
        raise TimeUp()

# Songs the owner had removed (data/quarantine.csv, status approved/removed) are never
# added again: {playlist_id: {video ids}}. See crates/audit/quarantine.py.
def quarantined():
    p = os.path.join(os.path.dirname(HERE), "data", "quarantine.csv")
    out = {}
    if os.path.exists(p):
        with open(p, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                if (r.get("status") or "").strip().lower() in ("approved", "removed") and r.get("video_id"):
                    out.setdefault(r.get("playlist_id", ""), set()).add(r["video_id"])
    return out

# ---------- matching primitives ----------
def toks(s, n=2): return [t for t in re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).split() if len(t) >= n]
def title_core(s): return re.split(r"\s-\s", re.sub(r"\(.*?\)|\[.*?\]", " ", s or ""))[0]
def key(s): return " ".join(sorted(set(toks(s))))
def _cover(want, have):
    want, have = set(want), set(have)
    return bool(want) and len(want & have) / len(want) >= 0.7

# ---- version check (same rule as crates/audit/matching.py) ----
# A remix / edit / dub / live take only matches the same version, and a plain title
# never matches one. Tags are every (...) / [...] part plus a trailing " - X Remix"
# segment of the RESULT title; feat./remaster/bonus notes and "original mix" don't count.
_VWORDS = re.compile(r"\b(a ?cappella|acapella|remix|mix|edit|dub|vip|rework|bootleg|version|refix|flip|"
                     r"live|acoustic|instrumental|extended|radio|re-?edit|reprise|demo)\b", re.I)
_IGNORE_TAG = re.compile(r"^\s*(feat|ft|featuring|prod|produced|with|from|taken from)\b|remaster|explicit|"
                         r"clean|bonus|deluxe|official|audio|video|mono|stereo|^\s*\d{4}\s*$", re.I)
_NO_VERSION = {"original mix", "original", "original version", "album version", "main mix", "main version"}

def _flat(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())

def _vtags(s, dash_segments=False):
    tags = [m for m in re.findall(r"[\(\[]([^\)\]]*)[\)\]]", s or "") if not _IGNORE_TAG.search(m)]
    if dash_segments:
        bare = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", s or "")
        tags += [x for x in re.split(r"\s[-\u2013]\s", bare)[1:] if _VWORDS.search(x)]
    return {_flat(t) for t in tags} - _NO_VERSION - {""}

def same_version(q, result_title):
    """True when the query and the result name the same version: each side's version
    tags must appear in the other's full text (so "Rules - Scientist Dub" still
    matches "Rules (Scientist Dub)")."""
    fq, fr = _flat(q), _flat(result_title)
    return all(t in fr for t in _vtags(q)) and all(t in fq for t in _vtags(result_title, True))

def split_parts(q):
    """(A,B) if the query clearly names a title and an artist, else None."""
    if " - " in q:
        a, b = (x.strip() for x in q.split(" - ", 1))
        return (a, b) if a and b else None
    m = re.match(r"^(.*?)\s*\((.+)\)\s*$", q)
    if m and m.group(1).strip() and not QUALIFIER.match(m.group(2)):
        return m.group(1).strip(), m.group(2).strip()
    return None

_ANON = None
def _anon():
    """Unauthenticated client. The Pyaar Radio account's search is personalized and
    often buries the exact song (e.g. YMO "Simoon"); anonymous search ranks it first."""
    global _ANON
    if _ANON is None: _ANON = YTMusic()
    return _ANON

# A tracklist's way of saying "we don't know what this was". Searching for it finds real
# uploads credited to an artist literally called "Unknown Artist" (the same wrong video
# landed in 8 NTS show channels, Dec 2026), so a query with one of these as a part is
# never matched.
PLACEHOLDER = re.compile(r"^\s*(unknown(\s+artist)?|unidentified|id|n/?a|\?+|tbc|tba)\s*$", re.I)

def is_placeholder(q):
    parts = split_parts(q)
    return bool(parts) and any(PLACEHOLDER.match(p) for p in parts)

def match_song(yt, q):
    """Confident YTM song match dict (with `single` flag), else None. Tries the
    account's search, then the same search anonymously, then a fuzzy pass over
    both result sets (title-artist queries only)."""
    if is_placeholder(q): return None
    res = [r for r in (yt.search(q, filter="songs", limit=6) or []) if r.get("videoId")]
    m = _match_in(q, res)
    if m and not m.get("version_mismatch"): return m
    try:
        anon = [r for r in (_anon().search(q, filter="songs", limit=6) or []) if r.get("videoId")]
    except Exception:
        anon = []
    cands = [m, _match_in(q, anon), _fuzzy_in(q, res + anon)]
    return next((c for c in cands if c and not c.get("version_mismatch")), None) or next((c for c in cands if c), None)

# ---- fuzzy pass (approach borrowed from spotDL's matcher, stdlib only) ----
# Catches tracklist typos ("Harumoi Hosono"), accents and initialisms ("Y.M.O.")
# that the exact token gate misses. Title and MAIN artist must both be close.
FUZZY_TITLE, FUZZY_ARTIST = 0.85, 0.80
MAX_ADD_FAILS = 2   # runs a refused add is retried before it moves to state["blocked"]
FUZZY_AUTO = 0.90   # spot-check (Dec 2026): >=0.90 all correct; 0.80-0.89 had wrong-artist/version misses

def _slug(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", s)
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())

def _ratio(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio() if a and b else 0.0

def _initials(s):
    return "".join(w[0] for w in _slug(s).split())

def _artist_score(want, names):
    w, wc = _slug(want), _slug(want).replace(" ", "")
    best = 0.0
    for n in names:
        best = max(best, _ratio(w, _slug(n)))
        if len(wc) >= 2 and wc == _initials(n): best = 1.0       # "Y.M.O." == Yellow Magic Orchestra
    return best

def _fuzzy_in(q, res):
    parts = split_parts(q)
    if not parts: return None
    title, artist = parts
    qlow = q.lower()
    other = None   # right song, different version: parked in review, never auto-added
    for r in res:
        blob = (r.get("title", "") + " " + " ".join(a.get("name", "") for a in r.get("artists", []))).lower()
        if any(b in blob for b in BAD) and not any(b in qlow for b in BAD): continue
        segs = [r.get("title", "")] + re.split(r"\s-\s", r.get("title", ""))
        t = max(_ratio(_slug(title), _slug(x)) for x in segs)
        a = _artist_score(artist, [x.get("name", "") for x in r.get("artists", [])])
        if t >= FUZZY_TITLE and a >= FUZZY_ARTIST:
            m = {"videoId": r["videoId"], "title": r.get("title", ""),
                 "artist": ", ".join(x["name"] for x in r.get("artists", []) if x.get("name")),
                 # below FUZZY_AUTO the match parks in review instead of being added
                 "single": min(t, a) < FUZZY_AUTO, "fuzzy": round(min(t, a), 2)}
            if same_version(q, r.get("title", "")): return m
            other = other or {**m, "single": True, "version_mismatch": True}
    return other

def _match_in(q, res):
    qlow = q.lower()
    def ok(r):
        blob = (r.get("title", "") + " " + " ".join(a.get("name", "") for a in r.get("artists", []))).lower()
        return not (any(b in blob for b in BAD) and not any(b in qlow for b in BAD))
    def pack(r, single):
        return {"videoId": r["videoId"], "title": r.get("title", ""),
                "artist": ", ".join(a["name"] for a in r.get("artists", []) if a.get("name")),
                "single": single}
    # whole title (all " - " segments, parens dropped): bilingual titles like
    # "シムーン - Simoon" carry the latin name after the dash
    def rtt(r): return set(toks(re.sub(r"\(.*?\)|\[.*?\]", " ", r.get("title", ""))))
    def rat(r): return set(toks(" ".join(a.get("name", "") for a in r.get("artists", []))))

    # A one-word part must be the whole title / one whole artist name, so "Love - Air"
    # can't match "Love Story" by Air Supply. Longer parts keep the 70% cover rule.
    def t_ok(want, r):
        have = rtt(r)
        return _cover(want, have) and (len(set(want)) > 1 or have == set(want))
    def a_ok(want, r):
        return _cover(want, rat(r)) and (len(set(want)) > 1 or
               any(set(toks(a.get("name", ""))) == set(want) for a in r.get("artists", [])))

    parts = split_parts(q)
    if parts:
        tA, tB = toks(parts[0]), toks(parts[1])
        other = None   # right song, different version: parked in review, never auto-added
        for r in res:
            if ok(r) and ((t_ok(tA, r) and a_ok(tB, r)) or (t_ok(tB, r) and a_ok(tA, r))):
                if same_version(q, r.get("title", "")): return pack(r, False)
                other = other or {**pack(r, True), "version_mismatch": True}
        return other
    tl = toks(q)
    if not tl: return None
    for r in res:
        if not ok(r): continue
        if toks(title_core(r.get("title", ""))) == tl or set(tl) == rat(r):
            return pack(r, True)
    return None

def _klass(v):
    """Classify a review entry for the obvious-promotion pass."""
    tP = toks(v.get("query", "")); at = set(toks(v.get("artist", ""))); tt = toks(title_core(v.get("title", "")))
    if tP and set(tP) == at and at: return "A"   # named an exact artist
    if len(tP) >= 2 and tP == tt:   return "B"   # multi-word exact title
    return "C"                                   # single/ambiguous -> stay parked

# ---------- state ----------
def load_state(sid):
    p = os.path.join(STATE_DIR, f"{sid}.json")
    s = json.load(open(p)) if os.path.exists(p) else {}
    s.setdefault("playlist_id", None); s.setdefault("sealed", {}); s.setdefault("songs", {})
    s.setdefault("video_ids", []); s.setdefault("review", {}); s.setdefault("missing", {})
    s.setdefault("blocked", {}); s.setdefault("add_fails", {})   # adds YouTube Music keeps refusing
    return s

def save_state(sid, s, dry):
    if dry: return
    os.makedirs(STATE_DIR, exist_ok=True)
    json.dump(s, open(os.path.join(STATE_DIR, f"{sid}.json"), "w"), indent=1, ensure_ascii=False)

# ---------- run one source ----------
def run(sid, dry=False, limit_cap=5000):
    cfg = json.load(open(REGISTRY))[sid]
    adapter = importlib.import_module(f"adapters.{cfg['adapter']}")
    rescan_days = int(cfg.get("rescan_days", 0))
    yt = YTMusic(AUTH)
    state = load_state(sid)
    if not state["playlist_id"]:
        state["playlist_id"] = cfg.get("playlist_id")
    cutoff_seal = (datetime.now(timezone.utc) - timedelta(days=rescan_days)).date().isoformat()
    vids = set(state["video_ids"])
    seen = set(state["songs"]) | set(state["review"]) | set(state["missing"]) | set(state["blocked"])
    pending, added_total = [], 0
    # Parts: past `limit_cap` songs a source spills into "<name> Part 2", "Part 3", ...
    # (same as the crate pipeline); the radio channel lists every part.
    if state["playlist_id"] and not state.get("parts"):
        state["parts"] = [{"id": state["playlist_id"], "count": len(state["video_ids"])}]
    state.setdefault("parts", [])

    def _ok(r): return (r.get("status") if isinstance(r, dict) else r) == "STATUS_SUCCEEDED"

    def _new_part():
        n = len(state["parts"]) + 1
        name = cfg["playlist_name"].rstrip()
        name = name.replace("[radio]", "").replace("[nts]", "").rstrip()
        if not name.endswith("[sync]"): name += " [sync]"   # marks framework-maintained playlists
        if n > 1: name = name[:-len("[sync]")].rstrip() + f" Part {n} [sync]"
        if cfg.get("adapter") == "nts_show" and "[nts]" not in name:
            name += " [nts]"                                 # NTS show archive (search "[nts]")
        name += " [radio]"                                   # feeds a radio channel (search "[radio]")
        pid = yt.create_playlist(name, cfg.get("playlist_desc", ""))
        state["parts"].append({"id": pid, "count": 0})
        if n == 1: state["playlist_id"] = pid
        save_state(sid, state, dry); log(f"created playlist {pid} ({name})")

    def add_ids(ids):
        """Add ids into the last part, spilling into new parts at the cap. Every add's
        response is checked; returns the set of ids YouTube Music actually accepted."""
        done, i = set(), 0
        while i < len(ids):
            if not state["parts"] or state["parts"][-1]["count"] >= limit_cap: _new_part()
            part = state["parts"][-1]
            chunk = ids[i:i + min(40, limit_cap - part["count"])]
            try:
                good = _ok(yt.add_playlist_items(part["id"], chunk, duplicates=False))
            except Exception as e:
                log(f"  batch add error: {str(e)[:50]}"); good = False
            if good:
                got = list(chunk)
            else:
                log(f"  batch failed, per-item retry ({len(chunk)})")
                got = []
                for v in chunk:
                    for a in range(3):
                        try:
                            if _ok(yt.add_playlist_items(part["id"], [v], duplicates=False)): got.append(v); break
                        except Exception: pass
                        time.sleep(3 * (a + 1))
                    time.sleep(0.5)
            part["count"] += len(got); done.update(got); i += len(chunk)
        return done

    group_failed = [False]
    def flush():
        if not pending or dry: pending.clear(); return
        done = add_ids([m["videoId"] for _, m in pending])
        for k, m in pending:
            if m["videoId"] in done: state["songs"][k] = m; vids.add(m["videoId"])
            else:
                n = state["add_fails"][m["videoId"]] = state["add_fails"].get(m["videoId"], 0) + 1
                if n >= MAX_ADD_FAILS:   # refused on several runs: park it so the release can seal
                    state["blocked"][k] = m
                    log(f"  blocked after {n} failed adds: {m.get('artist','')} - {m.get('title','')}")
                else:
                    seen.discard(k); group_failed[0] = True   # retried next run; release stays unsealed
                    log(f"  add failed: {m.get('artist','')} - {m.get('title','')}")
        state["video_ids"] = sorted(vids); pending.clear(); save_state(sid, state, dry)

    q_all = quarantined()
    denied = set().union(*[q_all.get(p["id"], set()) for p in state["parts"]], q_all.get(state["playlist_id"] or "", set()))

    since = cfg.get("since")
    for g in adapter.list_groups(cfg):
        if since and g["date"] < since: continue
        if g["id"] in state["sealed"]: continue
        _check_time()
        try:
            queries = adapter.fetch_queries(cfg, g)
        except Exception as e:
            log(f"[{g['date']}] fetch failed ({str(e)[:50]}), skipping this run"); continue
        new_here = 0
        group_failed[0] = False
        for q in queries:
            if not q: continue
            k = key(q)
            if not k or k in seen: continue
            seen.add(k)
            try:
                m = match_song(yt, q)
            except Exception as e:
                log(f"  search error '{q[:40]}': {str(e)[:40]}")
                seen.discard(k); group_failed[0] = True; time.sleep(3); continue
            if m and m["videoId"] in denied:
                state["blocked"][k] = {**m, "query": q, "group": g["date"], "quarantined": True}
            elif m and m.get("single"):
                state["review"][k] = {"query": q, "group": g["date"], **m}
                if dry: log(f"  ?? {q[:48]} -> review ({m['artist']} - {m['title']})")
            elif m and m["videoId"] not in vids:
                m["group"] = g["date"]; m["query"] = q   # kept so audits can re-check the match
                pending.append((k, m)); new_here += 1; added_total += 1
                if dry: log(f"  ok {q[:48]} -> {m['artist']} - {m['title']}")
            elif m:
                state["songs"].setdefault(k, {**m, "group": g["date"]})
            else:
                state["missing"][k] = q
            if len(pending) >= 40: flush()
            time.sleep(0.4)
        flush()
        # seal only a fully processed release: a failed search or add leaves it open
        sealed = (rescan_days == 0 or g["date"] < cutoff_seal) and not group_failed[0]
        if sealed: state["sealed"][g["id"]] = g["date"]
        save_state(sid, state, dry)
        log(f"[{g['date']}] {str(g['label'])[:34]} | {len(queries)} queries | +{new_here} new"
            + ("" if sealed else "  (left open, will re-scan)"))

    # ---- promote the obvious review entries (A + B); leave ambiguous (C) parked ----
    promote = []
    for k, v in list(state["review"].items()):
        if (_klass(v) in ("A", "B") and v.get("videoId") and v["videoId"] not in vids
                and not v.get("version_mismatch") and v["videoId"] not in denied):
            promote.append((k, v))
    seen_v, uniq = set(), []
    for k, v in promote:
        if v["videoId"] in seen_v: continue
        seen_v.add(v["videoId"]); uniq.append((k, v))
    if uniq and not dry:
        done = add_ids([v["videoId"] for _, v in uniq])   # same cap/spill + checked adds
        for k, v in uniq:
            if v["videoId"] in done:
                state["songs"][k] = {**v}; state["review"].pop(k, None); vids.add(v["videoId"])
        state["video_ids"] = sorted(vids); save_state(sid, state, dry)

    state["last_run"] = datetime.now(timezone.utc).date().isoformat()   # a +0 run still counts as refreshed
    save_state(sid, state, dry)
    url = f"https://music.youtube.com/playlist?list={state['playlist_id']}" if state["playlist_id"] else "(no playlist yet)"
    log(f"done [{sid}]: +{added_total} added this run | total {len(state['songs'])} | "
        f"{len(state['review'])} review | {len(state['missing'])} missing | {len(state['blocked'])} blocked -> {url}")

def main():
    argv = sys.argv[1:]
    dry = "--dry" in argv
    ids = [a for a in argv if not a.startswith("--")]
    if not ids:   # scheduled run: only sources not explicitly disabled ("enabled": false = staged/pilot)
        ids = [k for k, v in json.load(open(REGISTRY)).items() if v.get("enabled", True) is not False]
        k = datetime.now(timezone.utc).month % len(ids) if ids else 0
        ids = ids[k:] + ids[:k]   # start somewhere new each month, so a tight budget never starves the same sources
    _DEADLINE[0] = time.time() + WATCHDOG_MIN * 60
    failed = []
    for sid in ids:
        log(f"=== source: {sid}{' (dry)' if dry else ''} ===")
        try:
            run(sid, dry=dry)
        except TimeUp:
            log(f"WATCHDOG: run exceeded {WATCHDOG_MIN:g} min, stopping at {sid} (state saved, resumable)")
            sys.exit(1)
        except Exception as e:
            failed.append(sid); log(f"!! source {sid} failed: {str(e)[:140]} (other sources + commit continue)")
    if failed:
        log(f"sources with errors (resume next run): {', '.join(failed)}")
        sys.exit(1)   # state is already saved; the workflow commits it with `if: always()`

if __name__ == "__main__":
    main()
