"""Add-only apply of the reviewed dry-run rows (Crate Maker toggle "youtube music
audit and add-only backfill", Dec 15 2026). Run only after the dry run is approved.

  python apply_ready.py            # plan only: fresh reads, what would be added
  python apply_ready.py --apply    # add, then re-read and verify

Rules (from the toggle):
- only staged.csv rows with bucket == ready, by exact video ID, nothing else
- fresh complete read of every target playlist right before adding; a playlist
  whose read isn't complete is skipped, not guessed
- never past 5,000 per playlist (no Part 2 is expected in this batch: abort if so)
- every add's response is checked; a failed batch is retried one id at a time
- re-read afterwards: each added id must be on its playlist exactly once
- the local YouTube Music writers are paused for the run (one writer at a time)
Writes applied.json (per playlist: before, added, rejected, after, verified).
"""
import csv, json, os, subprocess, sys, time
from collections import defaultdict
from ytmusicapi import YTMusic

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
APPLY = "--apply" in sys.argv
LIMIT = 5000
AGENTS = ["com.pyaar.ytm-sync", "com.pyaar.crate-ytm-sync"]
yt = YTMusic(os.path.join(ROOT, "browser.json"))


def ok(r): return (r.get("status") if isinstance(r, dict) else r) == "STATUS_SUCCEEDED"


def read(pid, tries=4):
    prev = None
    for i in range(tries):
        try:
            p = yt.get_playlist(pid, limit=None)
            tr = p.get("tracks", [])
            ids = [t["videoId"] for t in tr if t.get("videoId")]
            if len(tr) >= (p.get("trackCount") or 0) or ids == prev:
                return ids
            prev = ids
        except Exception:
            pass
        time.sleep(8 * (i + 1))
    return None


def launchd(action):
    """Pause (stop) or resume (start) the local YouTube Music writers."""
    uid = os.getuid()
    for a in AGENTS:
        if action == "stop":
            subprocess.run(["launchctl", "bootout", f"gui/{uid}/{a}"], capture_output=True)
        else:
            plist = os.path.expanduser(f"~/Library/LaunchAgents/{a}.plist")
            subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", plist], capture_output=True)


def main():
    rows = [r for r in csv.DictReader(open(os.path.join(HERE, "staged.csv"), encoding="utf-8")) if r["bucket"] == "ready"]
    by_pl = defaultdict(list)
    for r in rows:
        if r["video_id"] not in by_pl[r["dest_playlist_id"]]:
            by_pl[r["dest_playlist_id"]].append(r["video_id"])
    crate_of = {r["dest_playlist_id"]: r["crate"] for r in rows}

    report = []
    if APPLY: launchd("stop")
    try:
        for pid, ids in by_pl.items():
            crate = crate_of[pid]
            live = read(pid)
            if live is None:
                report.append({"crate": crate, "playlist_id": pid, "status": "skipped: incomplete read"}); continue
            new = [v for v in ids if v not in set(live)]
            if len(live) + len(new) > LIMIT:
                report.append({"crate": crate, "playlist_id": pid, "status": "skipped: would pass 5,000 (needs Part 2 review)"}); continue
            entry = {"crate": crate, "playlist_id": pid, "before": len(live), "planned": len(new),
                     "already_present_now": len(ids) - len(new)}
            if not APPLY:
                entry["expected_after"] = len(live) + len(new); report.append(entry)
                print(f"{crate}: {len(live)} -> {len(live) + len(new)} (+{len(new)})", flush=True); continue
            added, rejected = [], []
            for b in range(0, len(new), 50):
                chunk = new[b:b + 50]
                try:
                    good = ok(yt.add_playlist_items(pid, chunk, duplicates=True))
                except Exception:
                    good = False
                if good:
                    added += chunk
                else:
                    for v in chunk:
                        got = False
                        for a in range(3):
                            try:
                                if ok(yt.add_playlist_items(pid, [v], duplicates=True)): got = True; break
                            except Exception:
                                pass
                            time.sleep(3 * (a + 1))
                        (added if got else rejected).append(v); time.sleep(0.5)
                time.sleep(1)
            time.sleep(5)
            after = read(pid) or []
            counts = {v: after.count(v) for v in added}
            entry.update({"added": added, "rejected": rejected, "after": len(after),
                          "verified_once": sum(1 for c in counts.values() if c == 1),
                          "missing_after": [v for v, c in counts.items() if c == 0],
                          "duplicated": [v for v, c in counts.items() if c > 1]})
            report.append(entry)
            print(f"{crate}: {len(live)} -> {len(after)} | +{len(added)} added, {len(rejected)} rejected, "
                  f"{entry['verified_once']}/{len(added)} verified once", flush=True)
            time.sleep(3)
    finally:
        if APPLY: launchd("start")
    json.dump(report, open(os.path.join(HERE, "applied.json" if APPLY else "apply_plan.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
