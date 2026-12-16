"""Unattended label batch (owner request Dec 16, 2026: add all label mentions, with bios).

Runs only after the NTS batch (sources/nts/build_batch.py) and any collector build have
exited, so there is one YouTube Music writer at a time. Then:
  1. register the Ninja Tune channel if it isn't yet (its build ran earlier)
  2. build each label in labels_batch.json (resuming after the 45-min watchdog) and
     register its channel (kind "label", id = the source's channel_id)
  3. set every label playlist's YouTube Music description to its bio
     (public/data/channel-bios.json), reading each back to verify
  4. snapshot, refresh the /radar label feed + song manifests, commit + push
Log: crates/audit/labels_runner.log
"""
import json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PY = os.path.join(ROOT, ".venv", "bin", "python")
LOG = os.path.join(ROOT, "crates", "audit", "labels_runner.log")
sys.path.insert(0, os.path.join(ROOT, "crates")); sys.path.insert(0, ROOT)
CHANS = os.path.join(ROOT, "public", "data", "channels.json")


def log(m):
    with open(LOG, "a") as f: f.write(time.strftime("[%m-%d %H:%M:%S] ") + m + "\n")


def run(cmd, cwd=ROOT):
    return subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def busy():
    out = run(["pgrep", "-fl", "python"]).stdout
    return any(("build_batch.py" in l or "core.py label-" in l or "core.py nts-" in l) and "labels_runner" not in l
               for l in out.splitlines())


while busy():
    time.sleep(60)
log("start")

from ytmusicapi import YTMusic  # noqa: E402
import sync_crates as sc  # noqa: E402
yt = YTMusic(os.path.join(ROOT, "browser.json"))
srcs = json.load(open(os.path.join(HERE, "sources.json")))
bios = json.load(open(os.path.join(ROOT, "public", "data", "channel-bios.json")))


def register(sid, cid):
    st_p = os.path.join(HERE, "state", f"{sid}.json")
    st = json.load(open(st_p)) if os.path.exists(st_p) else {}
    pid = st.get("playlist_id")
    d = json.load(open(CHANS))
    if not pid:
        log(f"{sid}: nothing matched, no channel"); return None
    if not any(c.get("source") == sid for c in d["channels"]):
        b = bios.get(cid, {})
        d["channels"].append({"id": cid, "playlistId": pid, "name": b.get("name") or srcs[sid]["playlist_name"].replace(" [sync]", ""),
                              "blurb": (b.get("bio") or "").split(". ")[0][:140], "kind": "label", "synced": True,
                              "source": sid, "recipe": "collect", "cadence": "monthly", "last_refreshed": st.get("last_run")})
        json.dump(d, open(CHANS, "w"), indent=2, ensure_ascii=False); open(CHANS, "a").write("\n")
        log(f"{sid}: channel {cid} -> {pid}")
    return pid


pids = []
p = register("label-ninja-tune", "ninja-tune")
if p: pids.append(p)
for sid in json.load(open(os.path.join(HERE, "labels_batch.json"))):
    for attempt in range(6):
        r = run([PY, "core.py", sid], cwd=HERE)
        if f"done [{sid}]" in r.stdout:
            log([l for l in r.stdout.splitlines() if f"done [{sid}]" in l][-1]); break
        log(f"{sid}: attempt {attempt + 1} unfinished, resuming")
    p = register(sid, srcs[sid].get("channel_id") or sid.replace("label-", ""))
    if p: pids.append(p)

# bios -> playlist descriptions (every label channel with a bio)
for c in json.load(open(CHANS))["channels"]:
    b = bios.get(c["id"])
    if c.get("kind") != "label" or not b or not c.get("playlistId"): continue
    desc = b["bio"] + " Source: " + b.get("source", "") + " | radio.pyaarproject.org channel: " + b["name"]
    try:
        yt.edit_playlist(c["playlistId"], description=desc[:4900]); time.sleep(1.5)
        got = yt.get_playlist(c["playlistId"], limit=1).get("description") or ""
        log(f"description {c['id']}: {'ok' if got.startswith(b['bio'][:40]) else 'NOT VERIFIED'}")
    except Exception as e:
        log(f"description {c['id']}: error {str(e)[:80]}")

if pids: sc.snapshot(yt, pids)
run([PY, "scripts/label_releases.py"]); run([PY, "scripts/export_channel_manifests.py"])
run(["git", "add", "public/data/channels.json", "public/playlists/", "public/data/label-releases.json",
     "sources/state/", "data/channel-manifests/"])
if run(["git", "diff", "--cached", "--quiet"]).returncode != 0:
    run(["git", "commit", "-q", "-m", "labels: 9 new label channels + Ninja Tune, bios as playlist descriptions\n\n"
         "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"])
    run(["git", "pull", "-q", "--rebase", "--autostash"]); log(f"push rc {run(['git', 'push', '-q']).returncode}")
log("finished")
