#!/usr/bin/env python3
"""Four Tet channel = one deduped [sync][Four Tet] playlist (Part 2/3 past 5,000) from:

  1. the Four Tet toggle's Inspo CSV on the Crate Maker page (Notion is the source of truth)
  2. Four Tet's Crate (goated) A + B YouTube Music playlists (video ids used as-is)
  3. the canton SoundCloud sets o, o-2, o-3, o-4 (Four Tet's crate dumps), each track
     matched on YouTube Music with pyaar-radio's sources matcher (strict, anonymous
     fallback, fuzzy >= 0.90; no confident match = left out)

Dedupe: by video id AND by normalized (title, main artist), so the same song under two
video ids appears once. Order: page Inspo, crate A, crate B, SoundCloud sets.
Publishes via inspo_to_ytm.publish (Part 2/3 past 5,000), repoints the radio channel and
the toggle label. Run from ~/Projects/01-web-apps/pyaar-radio (browser.json), alone.

    python four_tet.py            # build + publish
    python four_tet.py --dry      # counts only (still searches YT Music)
"""
import json, os, re, sys, time, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
RADIO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(RADIO, "sources"))
import core                      # noqa: E402  (matcher)
import build_from_page as b      # noqa: E402
import inspo_to_ytm as ib        # noqa: E402

CRATES = ["PL6LTKg9AoNs12DNlVGvwJyUxFMrNM4gWA", "PL6LTKg9AoNs2DrAquv_idEAhv9CgIU00s"]
SC_SETS = [f"https://soundcloud.com/canton/sets/{s}" for s in ("o", "o-2", "o-3", "o-4")]


def nkey(title, artist):
    n = lambda s: " ".join(re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", re.sub(r"\(.*?\)|\[.*?\]", " ", s or ""))
                                  .encode("ascii", "ignore").decode().lower()).split())
    main = re.split(r"\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?)\s*", artist or "", maxsplit=1, flags=re.I)[0]
    return (n(title), n(main))


def soundcloud_tracks(url):
    """[(title, artist)] for a public SoundCloud set: page hydration for the ordered ids,
    then api-v2 /tracks?ids= in batches (yt-dlp's per-track requests get throttled into
    false 404s on big sets)."""
    from curl_cffi import requests as rq
    h = rq.get(url, impersonate="chrome124", timeout=40).text
    hyd = json.loads(re.search(r"window\.__sc_hydration\s*=\s*(\[.*?\]);</script>", h, re.S).group(1))
    pl = [x["data"] for x in hyd if x.get("hydratable") == "playlist"][0]
    cid = None
    for js in re.findall(r'src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)"', h)[::-1]:
        c = re.search(r'client_id[:=]"?([A-Za-z0-9]{32})', rq.get(js, impersonate="chrome124", timeout=40).text)
        if c: cid = c.group(1); break
    ids = [t["id"] for t in pl["tracks"]]
    got = {t["id"]: t for t in pl["tracks"] if t.get("title")}
    need = [i for i in ids if i not in got]
    for i in range(0, len(need), 50):
        r = rq.get(f"https://api-v2.soundcloud.com/tracks?ids={','.join(map(str, need[i:i + 50]))}&client_id={cid}",
                   impersonate="chrome124", timeout=40)
        for t in r.json(): got[t["id"]] = t
        time.sleep(1)
    out = []
    for i in ids:
        t = got.get(i)
        if not t: continue
        title = (t.get("title") or "").strip()
        artist = ((t.get("publisher_metadata") or {}).get("artist") or "").strip()
        if not artist and " - " in title:            # SoundCloud convention "Artist - Title"
            artist, title = (x.strip() for x in title.split(" - ", 1))
        artist = artist or (t.get("user") or {}).get("username", "")
        out.append((title, artist))
    return out


def main():
    dry = "--dry" in sys.argv
    ids, keys, src = [], set(), {}

    def take(vid, title, artist, source):
        k = nkey(title, artist)
        if not vid or vid in src or (k[0] and k in keys): return
        ids.append(vid); src[vid] = source
        if k[0]: keys.add(k)

    togs = {b.ttext(x).split(" - ")[0].strip(): x["id"] for x in b.children(b.PAGE) if x["type"] == "toggle"}
    rows = b.inspo_rows(togs["Four Tet"]) or []
    for r in rows:
        take(ib.resolve(r.get("Title", ""), r.get("Artist", "")), r.get("Title", ""), r.get("Artist", ""), "page")
    ib.cache_flush()
    print(f"page Inspo: {len(rows)} rows -> {sum(1 for v in src.values() if v == 'page')} songs", flush=True)

    for pid in CRATES:
        for a in range(4):
            pl = ib.api_retry(ib.yt.get_playlist, pid, limit=None)
            if len(pl["tracks"]) >= (pl.get("trackCount") or 0) - 5: break
            time.sleep(10)
        before = len(ids)
        for t in pl["tracks"]:
            take(t.get("videoId"), t.get("title", ""), (t.get("artists") or [{}])[0].get("name", ""), pid)
        print(f"{pl.get('title')}: {len(pl['tracks'])} tracks -> +{len(ids) - before} new", flush=True)

    for url in SC_SETS:
        tracks, before, miss = soundcloud_tracks(url), len(ids), 0
        for title, artist in tracks:
            if nkey(title, artist) in keys: continue          # already have this song, skip the search
            m = core.match_song(ib.yt, f"{title} - {artist}") if title and artist else None
            time.sleep(0.3)
            if m and not m.get("single"): take(m["videoId"], m.get("title", title), m.get("artist", artist), url)
            else: miss += 1
        print(f"{url.rsplit('/', 1)[-1]}: {len(tracks)} tracks -> +{len(ids) - before} new, {miss} not on YT Music", flush=True)

    print(f"TOTAL {len(ids)} unique songs (deduped by video id + title/artist)", flush=True)
    if dry: return
    parts = ib.publish("[sync][Four Tet]", ids)
    print(f"published: {[(t, p) for t, p in parts]}", flush=True)
    b.repoint_channel("Four Tet", parts[0][1], [p for _, p in parts[1:]])
    import ytm_labels
    ytm_labels.label_toggle(togs["Four Tet"], parts[0][0], parts[0][1], "Four Tet", crate="Four Tet",
                            extra=[(t, p) for t, p in parts[1:]])


if __name__ == "__main__":
    main()
