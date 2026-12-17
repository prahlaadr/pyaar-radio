"""Unattended NTS show-archive batch (owner request Dec 16, 2026: build all, tag [nts]).

One YouTube Music writer at a time, in order:
  1. wait for any running collector build (e.g. Ninja Tune) to finish
  2. add " [nts]" to existing NTS archive playlist titles (before " [radio]")
  3. first Cumulative top-up (scripts/cumulative_sync.py --apply)
  4. for each source in batch.json: run core.py (resuming after the 45-min watchdog),
     then register its channel (kind "show"), snapshot it, and every 5 shows refresh
     genre maps + song manifests and commit + push.
Shows whose episodes publish no tracklists create no playlist and get no channel.
Log: crates/audit/nts_batch.log
"""
import json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
ROOT = os.path.dirname(SRC)
PY = os.path.join(ROOT, ".venv", "bin", "python")
LOG = os.path.join(ROOT, "crates", "audit", "nts_batch.log")
sys.path.insert(0, os.path.join(ROOT, "crates")); sys.path.insert(0, ROOT)


def log(m):
    with open(LOG, "a") as f: f.write(time.strftime("[%H:%M:%S] ") + m + "\n")


def run(cmd, cwd=ROOT, out=None):
    return subprocess.run(cmd, cwd=cwd, stdout=out or subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def commit(msg):
    run([PY, "sources/channel_genres.py"]); run([PY, "scripts/export_channel_manifests.py"])
    run(["git", "add", "public/data/channels.json", "public/playlists/", "public/data/channel-genres/",
         "sources/state/", "data/channel-manifests/"])
    if run(["git", "diff", "--cached", "--quiet"]).returncode != 0:
        run(["git", "commit", "-q", "-m", msg + "\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"])
        pr = run(["git", "pull", "-q", "--rebase", "--autostash"])
        if pr.returncode != 0:
            # never leave the repo mid-rebase (Dec 17 lesson): abort, keep the local commit,
            # and push it with the next commit once the conflict is gone
            run(["git", "rebase", "--abort"])
            log(f"committed locally: {msg} (pull conflicted, rebase aborted; will retry)"); return
        r = run(["git", "push", "-q"])
        log(f"committed: {msg} (push rc {r.returncode})")


# 1. wait for other collector builds
while run(["pgrep", "-f", "core.py label-"]).stdout.strip():
    time.sleep(30)
log("start")

from ytmusicapi import YTMusic  # noqa: E402
yt = YTMusic(os.path.join(ROOT, "browser.json"))
srcs = json.load(open(os.path.join(SRC, "sources.json")))
chans_p = os.path.join(ROOT, "public", "data", "channels.json")

# 2. tag existing NTS archives
for c in json.load(open(chans_p))["channels"]:
    if srcs.get(c.get("source"), {}).get("adapter") != "nts_show": continue
    t = yt.get_playlist(c["playlistId"], limit=1).get("title") or ""
    if t and "[nts]" not in t:
        new = t.replace(" [radio]", " [nts] [radio]") if t.endswith(" [radio]") else t + " [nts] [radio]"
        yt.edit_playlist(c["playlistId"], title=new); log(f"tagged {t!r} -> {new!r}"); time.sleep(1.5)

# 3. Cumulative top-up
log(run([PY, "scripts/cumulative_sync.py", "--apply"]).stdout.strip())

# 4. the batch
import sync_crates as sc  # noqa: E402
BATCH = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "batch.json")
batch = json.load(open(BATCH))
done_n = 0
for sid in batch:
    for attempt in range(6):
        r = run([PY, "core.py", sid], cwd=SRC)
        if f"done [{sid}]" in r.stdout:
            log([l for l in r.stdout.splitlines() if f"done [{sid}]" in l][-1]); break
        log(f"{sid}: attempt {attempt + 1} ended without finishing (resuming)")
    st = json.load(open(os.path.join(SRC, "state", f"{sid}.json"))) if os.path.exists(os.path.join(SRC, "state", f"{sid}.json")) else {}
    pid = st.get("playlist_id")
    d = json.load(open(chans_p))
    if pid and not any(c.get("source") == sid for c in d["channels"]):
        name = srcs[sid]["playlist_name"].replace(" - NTS [sync]", "").strip()
        d["channels"].append({"id": sid, "playlistId": pid, "name": name + " (NTS)",
                              "blurb": f"{name}: every track from published NTS episode tracklists",
                              "kind": "show", "synced": True, "source": sid, "recipe": "collect",
                              "cadence": "monthly", "last_refreshed": st.get("last_run")})
        json.dump(d, open(chans_p, "w"), indent=2, ensure_ascii=False); open(chans_p, "a").write("\n")
        sc.snapshot(yt, [pid])
    elif not pid:
        log(f"{sid}: no published tracklists matched, no playlist/channel")
    done_n += 1
    if done_n % 5 == 0:
        commit(f"nts: show archives batch ({done_n}/{len(batch)})")
commit(f"nts: show archives batch complete ({len(batch)} shows processed)")
log("finished")
