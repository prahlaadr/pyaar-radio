#!/usr/bin/env python3
"""Notion Crate Maker -> YouTube Music -> radio Channels, in one unattended pass.
Run by .github/workflows/crates.yml (daily), or by hand from the repo root.

  1. merge   merge_inbox: Approved rows + tracklist-backed (official/community +
             Evidence) rows from the Crate Inbox into the crate CSVs on the page
  2. route   rebuild only the crates whose CSV changed (additive publish, stable ids):
             Four Tet -> four_tet.py, Afro / Ilaiyaraaja / Trivia Night -> skipped
             (special builds that don't read the page), everything else ->
             build_from_page.build_one
  3. register  a crate toggle with an Inspo CSV but no radio channel gets a playlist
             and a channels.json row (recipe research, cadence agent)
  4. snapshot  re-snapshot every playlist touched into public/playlists/ so the
             Channels tab shows it on the next deploy (the library listing's counts
             lag, so the normal incremental playlist sync can miss these)

    python crates/sync_crates.py            # do it
    python crates/sync_crates.py --dry      # merge dry run + report what would rebuild
Env: NOTION_API_TOKEN; browser.json in the repo root.
"""
import json, os, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, ROOT)

SKIP_REBUILD = {"Afro genre": "special build reads Google Drive (run new_batch.py locally)",
                "Ilaiyaraaja": "library channel, two-way synced by ilaiyaraaja_sync.py",
                "Trivia Night": "manual playlist, never synced"}
NOT_CRATES = {"master index"}          # toggles that hold a CSV but aren't crates
APPROVED = os.path.join(HERE, "approved_crates.json")   # the only way a new crate gets built


def approved_crates():
    return {n.lower() for n in json.load(open(APPROVED)).get("approved", [])}
CHANNELS = os.path.join(ROOT, "public", "data", "channels.json")
INDEX = os.path.join(ROOT, "public", "playlists", "_index.json")


def has_inspo_csv(bfp, tid):
    """A real crate: has an 'Inspo' subtoggle holding a CSV file block."""
    for k in bfp.children(tid):
        if k["type"] == "toggle" and bfp.ttext(k).lower().startswith("inspo"):
            return any(g["type"] == "file" for g in bfp.children(k["id"]))
    return False


def channel_for(name):
    d = json.load(open(CHANNELS))
    return next((c for c in d["channels"] if c.get("source") == "crate-maker" and c["name"].lower() == name.lower()), None)


def register_channel(name, pid, parts):
    d = json.load(open(CHANNELS))
    cid = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    if any(c["id"] == cid for c in d["channels"]):
        # ids key the UI, channel-soundcloud/<id>.json and channel-manifests/<id>.csv
        print(f"  !! channel id '{cid}' already exists: not registering {name} -> {pid}", flush=True)
        return False
    row = {"id": cid, "playlistId": pid, "name": name,
           "blurb": f"Tracks {name} plays out (inspo set, via Crate Maker)",
           "kind": "artist", "synced": True, "source": "crate-maker",
           "recipe": "research", "cadence": "agent", "last_refreshed": time.strftime("%Y-%m-%d")}
    if parts: row["parts"] = parts
    d["channels"].append(row)
    with open(CHANNELS, "w") as f: json.dump(d, f, indent=2, ensure_ascii=False); f.write("\n")
    print(f"  registered new channel {cid} -> {pid}", flush=True)
    return True


def snapshot(yt, pids):
    """Write public/playlists/<id>.json + refresh its _index.json entry."""
    from sync_playlists import fetch_playlist_tracks
    idx = json.load(open(INDEX)) if os.path.exists(INDEX) else {"playlists": []}
    lst = idx if isinstance(idx, list) else idx.setdefault("playlists", [])
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    for pid in dict.fromkeys(pids):
        try:
            title = yt.get_playlist(pid, limit=1).get("title", "")
        except Exception:
            title = ""
        tracks = fetch_playlist_tracks(yt, pid)
        # Same guard as sync_playlists.py: a read that comes back empty or far shorter than the
        # snapshot we already hold is a failed read, not a shrunken playlist (these are add-only).
        path = os.path.join(ROOT, "public", "playlists", f"{pid}.json")
        had = len(json.load(open(path)).get("tracks", [])) if os.path.exists(path) else 0
        if had >= 20 and len(tracks) < 0.5 * had:
            time.sleep(5)
            again = fetch_playlist_tracks(yt, pid)
            tracks = again if len(again) > len(tracks) else tracks
            if len(tracks) < 0.5 * had:
                print(f"  snapshot {title or pid}: got {len(tracks)}, KEEPING the previous {had}", flush=True)
                continue
        with open(os.path.join(ROOT, "public", "playlists", f"{pid}.json"), "w", encoding="utf-8") as f:
            json.dump({"playlistId": pid, "title": title, "trackCount": len(tracks), "syncedAt": now, "tracks": tracks},
                      f, ensure_ascii=False, indent=1)
        lst[:] = [p for p in lst if p.get("playlistId") != pid] + [{"playlistId": pid, "title": title, "trackCount": len(tracks)}]
        print(f"  snapshot {title or pid}: {len(tracks)} tracks", flush=True)
        time.sleep(1)
    with open(INDEX, "w", encoding="utf-8") as f: json.dump(idx, f, ensure_ascii=False, indent=1)


def main():
    dry = "--dry" in sys.argv
    import merge_inbox
    sys.argv = [sys.argv[0]] + (["--apply"] if not dry else [])
    touched = merge_inbox.main() or []
    print(f"merge: {len(touched)} crate(s) changed: {touched}", flush=True)

    import build_from_page as bfp
    togs = {bfp.ttext(x).split(" - ")[0].strip(): x["id"] for x in bfp.children(bfp.PAGE) if x["type"] == "toggle"}
    candidates = [n for n, tid in togs.items()
                  if n.lower() not in NOT_CRATES and n.lower() not in merge_inbox.HOLD
                  and n not in SKIP_REBUILD and n != "Four Tet"
                  and not channel_for(bfp.ALIAS.get(n, n)) and has_inspo_csv(bfp, tid)]
    ok = approved_crates()
    new_crates = [n for n in candidates if n.lower() in ok]
    waiting = [n for n in candidates if n.lower() not in ok]
    if waiting: print(f"toggles with an Inspo CSV that are NOT approved crates (add to crates/approved_crates.json to build): {waiting}", flush=True)
    if new_crates: print(f"new crates on the page (no channel yet): {new_crates}", flush=True)
    todo = list(dict.fromkeys(touched + new_crates))
    if not todo:
        print("nothing to rebuild"); return
    if dry:
        print(f"[dry] would rebuild: {todo}"); return

    import inspo_to_ytm as ib
    pids, failed = [], []
    for name in todo:
        if name in SKIP_REBUILD:
            print(f"skip {name}: {SKIP_REBUILD[name]}", flush=True); continue
        try:
            if name == "Four Tet":
                import four_tet
                sys.argv = [sys.argv[0]]
                four_tet.main()
            elif not bfp.build_one(name, togs):
                failed.append(name); continue
        except Exception as e:
            print(f"!! {name} failed: {str(e)[:120]}", flush=True); failed.append(name); continue
        cname = bfp.ALIAS.get(name, name)
        c = channel_for(cname)
        lib = ib.library_map()
        base = f"[sync][{cname}]"
        parts = [p for p in (ib.find_part(lib, base, n) for n in range(1, 10)) if p]
        if parts and not c:
            register_channel(cname, parts[0], parts[1:])
        pids += parts
        time.sleep(bfp.COOLDOWN)
    if pids:
        snapshot(ib.yt, pids)
    if failed:
        print(f"FAILED (retry next run): {failed}", flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
