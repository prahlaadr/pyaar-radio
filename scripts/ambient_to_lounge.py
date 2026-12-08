#!/usr/bin/env python3
"""Add every Ambient-tagged masterlist song to the Lounge YT Music playlist.

The /ambient section = masterlist rows tagged "Ambient" + the Lounge playlist
(SECTION_PLAYLISTS in src/app/page.tsx). This is the other direction: songs that
are Ambient in the library but not yet in "Lounge (for a chill ambience)" get
added to it, so the playlist holds the whole section.

Rows with a Video ID are added by id. Rows without one are matched with the
sources/ matcher (strict, anonymous fallback, fuzzy); no confident match = skipped
and listed, never a guess. Reads the LIVE playlist first and only adds ids not in
it (add_playlist_items(duplicates=False) silently drops a batch that overlaps).
Additive only. Run alone: never alongside another ytmusicapi job.

  .venv/bin/python scripts/ambient_to_lounge.py           # dry run
  .venv/bin/python scripts/ambient_to_lounge.py --apply
"""
import csv, os, re, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources"))
import core   # noqa: E402  (matcher + 60s socket timeout)
from ytmusicapi import YTMusic   # noqa: E402

LOUNGE = "PL6LTKg9AoNs2QhGk_I7un6ovBNmb6Ggxe"
TAG = "Ambient"


def norm(s):
    return " ".join(core.toks(re.sub(r"\(.*?\)|\[.*?\]", " ", s or "")))


def main():
    apply = "--apply" in sys.argv
    yt = YTMusic(os.path.join(ROOT, "browser.json"))
    rows = [r for r in csv.DictReader(open(os.path.join(ROOT, "public/data/masterlist.csv"), encoding="utf-8"))
            if TAG in (r.get("Tags") or "").split("|")]
    for a in range(4):
        pl = yt.get_playlist(LOUNGE, limit=None)
        if len(pl["tracks"]) >= (pl.get("trackCount") or 0) - 5: break
        time.sleep(10)
    have = {t["videoId"] for t in pl["tracks"] if t.get("videoId")}
    have_names = {(norm(t.get("title")), norm(t["artists"][0]["name"] if t.get("artists") else "")) for t in pl["tracks"]}
    print(f"Lounge live: {len(pl['tracks'])} tracks | Ambient-tagged rows: {len(rows)}")

    add, skipped, already = [], [], 0
    for r in rows:
        title, artist = r["Track Name"], (r["Artist Name(s)"] or "").split(";")[0].split(",")[0].strip()
        vid = (r.get("Video ID") or "").strip()
        if vid in have or (norm(title), norm(artist)) in have_names:
            already += 1; continue
        if not vid:
            m = core.match_song(yt, f"{title} - {artist}")
            time.sleep(0.4)
            if not m:
                skipped.append(f"{title} - {artist}"); continue
            vid = m["videoId"]
            if vid in have: already += 1; continue
        if vid not in add:
            add.append(vid); have.add(vid)
    print(f"already in Lounge: {already} | to add: {len(add)} | no confident match: {len(skipped)}")
    for s in skipped[:40]: print("   skip:", s)
    if not apply:
        print("Dry run. Re-run with --apply."); return
    done = 0
    for i in range(0, len(add), 40):
        chunk = add[i:i + 40]
        r = yt.add_playlist_items(LOUNGE, chunk, duplicates=False)
        ok = (r.get("status") if isinstance(r, dict) else r) == "STATUS_SUCCEEDED"
        if ok:
            done += len(chunk)
        else:   # a batch fails whole if any one id is rejected; retry one by one
            print(f"  batch {i // 40} failed, retrying per song", flush=True)
            for v in chunk:
                try:
                    r1 = yt.add_playlist_items(LOUNGE, [v], duplicates=False)
                    if (r1.get("status") if isinstance(r1, dict) else r1) == "STATUS_SUCCEEDED": done += 1
                    else: print(f"    rejected {v}", flush=True)
                except Exception as e:
                    print(f"    error {v}: {str(e)[:50]}", flush=True)
                time.sleep(0.6)
        time.sleep(1)
    print(f"added {done} to Lounge -> https://music.youtube.com/playlist?list={LOUNGE}")


if __name__ == "__main__":
    main()
