#!/usr/bin/env python3
"""The house rules, as checks. Offline, stdlib only. Run by CI (test-sources.yml) and
by hand: python tests/test_invariants.py

Each rule used to live only in a doc or a Notion toggle:
  - one channel id, one place (ids key the UI, the manifests and the SoundCloud files)
  - only code creates crates (crates/approved_crates.json), shows are never crates
  - playlists are add-only, except the one approved removal tool
  - every job that writes to YouTube Music waits in the same queue and never drops a run
  - a removal needs a reason, evidence and the owner's approval
"""
import csv, glob, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAILS, WARNS = [], []
def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f": {detail}" if detail and not ok else ""))
    if not ok: FAILS.append(name)
def warn(name, detail): print(f"warn {name}: {detail}"); WARNS.append(name)
def read(p): return open(os.path.join(ROOT, p), encoding="utf-8").read()

channels = json.loads(read("public/data/channels.json"))["channels"]
sources = json.loads(read("sources/sources.json"))

# ---- channels ----
ids = [c["id"] for c in channels]
dup = sorted({i for i in ids if ids.count(i) > 1})
check("channel ids are unique", not dup, str(dup))
pls = [p for c in channels for p in [c.get("playlistId"), *(c.get("parts") or [])] if p]
dup = sorted({p for p in pls if pls.count(p) > 1})
check("no playlist feeds two channels", not dup, str(dup))
missing = [c["id"] for c in channels if c.get("recipe") == "collect" and c.get("source") not in sources]
check("every collector channel has a source in sources.json", not missing, str(missing))
bad = [c["id"] for c in channels if not (c.get("playlistId") or c.get("route") or c.get("dataFile"))]
check("every channel has something to play or a route", not bad, str(bad))

# ---- lanes: only code creates crates; shows are collector archives ----
hold = set(re.findall(r'"([^"]+)"', re.search(r"HOLD = \{(.*?)\}", read("crates/merge_inbox.py"), re.S).group(1)))
approved = {n.lower() for n in json.loads(read("crates/approved_crates.json"))["approved"]}
check("the show hold list is intact (24 shows)", len(hold) == 24, str(len(hold)))
check("no held show is an approved crate", not (hold & approved), str(hold & approved))
as_crate = [c["id"] for c in channels if c.get("source") == "crate-maker" and c["name"].lower() in hold]
check("no held show is registered as a crate channel", not as_crate, str(as_crate))
check("sync_crates builds only approved new crates", "approved_crates()" in read("crates/sync_crates.py"))

# ---- add-only: one removal tool, nothing else deletes ----
ALLOWED = {"crates/audit/quarantine.py", "tests/test_invariants.py"}
hits = []
for p in glob.glob(os.path.join(ROOT, "**", "*.py"), recursive=True):
    rel = os.path.relpath(p, ROOT)
    if rel in ALLOWED or rel.split(os.sep)[0] in ("node_modules", ".venv", ".next", "recovery"): continue
    if re.search(r"\.(remove_playlist_items|delete_playlist)\(", open(p, encoding="utf-8", errors="ignore").read()): hits.append(rel)
# scripts that predate the rule and work on the owner's own (non-radio) playlists
LEGACY = set(json.loads(read("tests/legacy_removers.json")))
new = sorted(set(hits) - LEGACY)
check("only the quarantine tool removes songs or playlists", not new, str(new))

# ---- quarantine file ----
with open(os.path.join(ROOT, "data", "quarantine.csv"), encoding="utf-8", newline="") as f:
    q = list(csv.DictReader(f))
bad = [i for i, r in enumerate(q, 2) if (r.get("status") or "").strip().lower() not in {"proposed", "approved", "removed", "kept"}
       or ((r.get("status") or "").strip().lower() in {"approved", "removed"} and not (r.get("reason") and r.get("evidence")))]
check("quarantine rows are well formed (status, reason, evidence)", not bad, f"lines {bad}")

# ---- one writer queue across workflows ----
for p in sorted(glob.glob(os.path.join(ROOT, ".github", "workflows", "*.yml"))):
    t = open(p).read(); name = os.path.basename(p)
    if "YTMUSIC_BROWSER_AUTH" not in t: continue
    check(f"{name}: in the ytmusic queue, never dropped",
          "group: ytmusic" in t and "queue: max" in t and "cancel-in-progress: false" in t)
for name in ("crates.yml", "sources.yml", "crate-audit.yml", "sync-masterlist.yml"):
    t = read(f".github/workflows/{name}")
    check(f"{name}: opens an issue when it fails", "if: failure()" in t and "gh issue create" in t)
    cron = re.search(r"cron: '(\d+) ", t)
    if cron:
        check(f"{name}: not scheduled on the hour", cron.group(1) != "0")
    else:   # no GitHub schedule: the Cloudflare Worker must own it as a daily job
        check(f"{name}: started daily by the Worker (no GitHub schedule)",
              re.search(r'"%s": \{"at": \d+' % re.escape(name), read("workers/gh-cron/wrangler.toml")) is not None)

# ---- job commits are the owner's (Vercel's Hobby plan deploys a private repo only for its owner's commits) ----
OWNER_EMAIL = "161990544+prahlaadr@users.noreply.github.com"
for p in sorted(glob.glob(os.path.join(ROOT, ".github", "workflows", "*.yml"))):
    t = open(p).read()
    if "git commit" not in t: continue
    emails = re.findall(r'git config user\.email "([^"]+)"', t)
    check(f"{os.path.basename(p)}: commits as the repo owner", emails and set(emails) == {OWNER_EMAIL}, str(emails))

# ---- staged sources (report only: a build may be in flight) ----
no_state = [s for s, v in sources.items() if v.get("enabled", True) is not False
            and not os.path.exists(os.path.join(ROOT, "sources", "state", f"{s}.json"))]
if no_state: warn("sources enabled before their first build", f"{len(no_state)}: {', '.join(no_state[:6])}{' ...' if len(no_state) > 6 else ''}")

print(f"\n{len(FAILS)} failed, {len(WARNS)} warnings")
if __name__ == "__main__":
    sys.exit(1 if FAILS else 0)
