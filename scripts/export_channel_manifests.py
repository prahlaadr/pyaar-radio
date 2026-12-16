#!/usr/bin/env python3
"""Write a plain CSV manifest of every song in every radio channel, so the songs exist
as readable records in the repo, not only as YouTube Music playlists.

    data/channel-manifests/<channel>.csv   one per channel
    data/channel-manifests/ALL.csv         every song in every channel (one file)

Columns: channel, channel_name, kind, part, position, title, artist, album, duration,
player (youtube | soundcloud), video_id, soundcloud_id, playlist_id, source_ref

- YouTube songs come from the committed playlist snapshots (public/playlists/<id>.json,
  all parts). SoundCloud-only songs come from public/data/channel-soundcloud/<id>.json.
- source_ref says where a collector song came from: the release or episode date
  (sources/state/<id>.json "group"); for SoundCloud songs, the source tag.
- Crate songs' research evidence (set links etc.) stays in the Crate Maker CSVs, which
  are the record of intent; these manifests are the record of what's actually playing.

Reads only committed files: no network. Run after any job that changes playlists.
"""
import csv, json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "channel-manifests")
COLS = ["channel", "channel_name", "kind", "part", "position", "title", "artist", "album", "duration",
        "player", "video_id", "soundcloud_id", "playlist_id", "source_ref"]


def load(p, default=None):
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else default


def main():
    os.makedirs(OUT, exist_ok=True)
    chans = load(os.path.join(ROOT, "public", "data", "channels.json"))["channels"]
    everything, summary = [], []
    for c in chans:
        if not c.get("playlistId"):
            continue
        state = load(os.path.join(ROOT, "sources", "state", f"{c.get('source')}.json"), {}) if c.get("recipe") == "collect" else {}
        ref = {m.get("videoId"): m.get("group", "") for m in (state.get("songs") or {}).values()}
        rows = []
        for part, pid in enumerate([c["playlistId"], *(c.get("parts") or [])], 1):
            snap = load(os.path.join(ROOT, "public", "playlists", f"{pid}.json"), {"tracks": []})
            for i, t in enumerate(snap.get("tracks", []), 1):
                rows.append([c["id"], c["name"], c.get("kind", ""), part, i, t.get("title", ""), t.get("artist", ""),
                             t.get("album", ""), t.get("duration", ""), "youtube", t.get("videoId", ""), "", pid,
                             ref.get(t.get("videoId"), "")])
        for i, s in enumerate(load(os.path.join(ROOT, "public", "data", "channel-soundcloud", f"{c['id']}.json"), []), 1):
            rows.append([c["id"], c["name"], c.get("kind", ""), "soundcloud", i, s.get("title", ""), s.get("artist", ""),
                         "", s.get("duration", ""), "soundcloud", "", s.get("soundcloudId", ""), "", s.get("source", "")])
        with open(os.path.join(OUT, f"{c['id']}.csv"), "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f); w.writerow(COLS); w.writerows(rows)
        everything += rows
        summary.append((c["id"], len(rows)))
    with open(os.path.join(OUT, "ALL.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(COLS); w.writerows(everything)
    print(f"{len(summary)} channel manifests, {len(everything)} songs -> data/channel-manifests/")


if __name__ == "__main__":
    main()
