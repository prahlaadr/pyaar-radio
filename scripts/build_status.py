#!/usr/bin/env python3
"""Generated status of the radio system -> docs/STATUS.md. No network, no secrets.

Agents and the owner read this instead of hand-written "where this stands" notes: it is
rebuilt from the data at the end of every job, so it cannot go stale. Job run health
(did the schedules fire) lives in the local health audit, ~/Projects/04-automation/pyaar-health.

    python scripts/build_status.py
"""
import csv, glob, json, os, subprocess, sys
from collections import Counter, defaultdict
from datetime import date, datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
J = lambda p, d=None: json.load(open(os.path.join(ROOT, p), encoding="utf-8")) if os.path.exists(os.path.join(ROOT, p)) else d


def age(iso):
    try: return (date.today() - date.fromisoformat(iso[:10])).days
    except Exception: return None


def main():
    channels = J("public/data/channels.json", {"channels": []})["channels"]
    sources = J("sources/sources.json", {})
    today = datetime.now(timezone.utc).date().isoformat()
    L = [f"# Pyaar Radio status", "",
         f"Generated {today} by `scripts/build_status.py`. Do not edit: it is rebuilt after every job.", ""]

    # ---- songs per channel, from the manifests ----
    songs, dups, sc = Counter(), Counter(), Counter()
    for p in glob.glob(os.path.join(ROOT, "data", "channel-manifests", "*.csv")):
        if os.path.basename(p) == "ALL.csv": continue
        seen = set()
        with open(p, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                c = r["channel"]; songs[c] += 1
                k = r.get("video_id") or "sc:" + (r.get("soundcloud_id") or "")
                if k in seen: dups[c] += 1
                seen.add(k)
                if r.get("player") == "soundcloud": sc[c] += 1
    kinds = Counter(c.get("kind", "?") for c in channels if c.get("playlistId"))
    L += ["## At a glance", "",
          f"- **{sum(kinds.values())} channels**: " + ", ".join(f"{n} {k}" for k, n in kinds.most_common()),
          f"- **{sum(songs.values()):,} songs** in the manifests ({sum(sc.values()):,} play from SoundCloud)"]
    t = J("public/data/throughlines.json")
    if t: L.append(f"- **Throughlines:** {len(t['tracks'])} songs in {t['minChannels']}+ channels that are not in the library")

    # ---- library counts: the one place these numbers are written down ----
    # README.md, CLAUDE.md and AGENTS.md link here instead of quoting counts (they went stale).
    def rows(rel):
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p): return []
        with open(p, encoding="utf-8", newline="") as f: return list(csv.DictReader(f))
    ml = rows("public/data/masterlist.csv")
    with_id = sum(1 for r in ml if (r.get("Video ID") or "").strip())
    sc_only = sum(1 for r in ml if not (r.get("Video ID") or "").strip() and (r.get("Soundcloud ID") or "").strip())
    bc = J("public/data/bandcamp-ids.json", {})
    bc_only = sum(1 for r in ml if not (r.get("Video ID") or "").strip()
                  and f"{(r.get('Track Name') or '').strip().lower()}:::{(r.get('Artist Name(s)') or '').strip().lower()}" in bc)
    tv = J("public/data/tv/channels.json", {})
    tv = tv.get("channels", []) if isinstance(tv, dict) else tv
    L += ["", "## Library", "",
          f"- **{len(rows('public/data/artists.csv')):,} curated artists** (`public/data/artists.csv`)",
          f"- **{len(ml):,} masterlist songs** (`public/data/masterlist.csv`): {with_id:,} with a YouTube Video ID, "
          f"{sc_only:,} SoundCloud only, {bc_only:,} Bandcamp only, {len(ml) - with_id - sc_only - bc_only:,} found by search at play time",
          # distinct Video IDs: a liked song can sit on two masterlist rows
          f"- **{len({r.get('Video ID') for r in ml if (r.get('Liked') or '').lower() == 'yes'}):,} liked songs**",
          f"- **{len(rows('public/data/albums.csv')):,} saved albums** (`public/data/albums.csv`, `albums/*.json`)",
          f"- **{len(J('public/playlists/_index.json', {}).get('playlists', [])):,} playlists** (`public/playlists/`)",
          f"- **Pyaar.TV:** {len(tv)} channels, {sum(len(c.get('videos', [])) for c in tv):,} videos"]

    # ---- needs attention ----
    att = []
    ids = [c["id"] for c in channels]
    for i in sorted({i for i in ids if ids.count(i) > 1}): att.append(f"Duplicate channel id `{i}`")
    for c in channels:
        a = age(c.get("last_refreshed") or "")
        if c.get("recipe") == "collect" and (a is None or a > 40):
            att.append(f"Collector channel **{c['name']}** last refreshed {c.get('last_refreshed') or 'never'}")
        if c.get("recipe") == "research" and (a is None or a > 30):
            att.append(f"Crate **{c['name']}** is due an agent refresh (last {c.get('last_refreshed') or 'unknown'})")
        if c.get("playlistId") and songs.get(c["id"], 0) == 0 and not c.get("route"):
            att.append(f"Channel **{c['name']}** has no songs in its manifest")
    staged = [s for s, v in sources.items() if v.get("enabled", True) is not False
              and not os.path.exists(os.path.join(ROOT, "sources", "state", f"{s}.json"))]
    if staged: att.append(f"{len(staged)} sources are enabled but not built yet: " + ", ".join(f"`{s}`" for s in staged[:8]) + (" ..." if len(staged) > 8 else ""))
    for c, n in dups.most_common():
        if n >= 20: att.append(f"**{c}** has {n} duplicate rows in its playlists")
    q = []
    qp = os.path.join(ROOT, "data", "quarantine.csv")
    if os.path.exists(qp):
        with open(qp, encoding="utf-8", newline="") as f: q = list(csv.DictReader(f))
    qc = Counter((r.get("status") or "").strip().lower() for r in q)
    if qc.get("proposed"): att.append(f"{qc['proposed']} proposed removals wait for the owner (`data/quarantine.csv`)")
    if qc.get("approved"): att.append(f"{qc['approved']} approved removals not applied yet (`crates/audit/quarantine.py --apply --yes`)")
    inv = subprocess.run([sys.executable, os.path.join(ROOT, "tests", "test_invariants.py")], capture_output=True, text=True)
    for line in inv.stdout.splitlines():
        if line.startswith("FAIL"): att.append("Rule broken: " + line[5:])
    L += ["", f"## Needs attention ({len(att)})", ""] + ([f"- {a}" for a in att] or ["- Nothing."])

    # ---- collectors ----
    L += ["", "## Collectors", "", "| Source | Songs | In review | Not found | Blocked | Last run |", "|---|---|---|---|---|---|"]
    tot = defaultdict(int)
    for s in sources:
        st = J(f"sources/state/{s}.json")
        if not st: continue
        row = (len(st.get("songs", {})), len(st.get("review", {})), len(st.get("missing", {})), len(st.get("blocked", {})))
        for k, v in zip("srmb", row): tot[k] += v
        L.append(f"| `{s}` | {row[0]:,} | {row[1]} | {row[2]:,} | {row[3]} | {st.get('last_run') or 'unfinished'} |")
    L.append(f"| **Total** | **{tot['s']:,}** | **{tot['r']}** | **{tot['m']:,}** | **{tot['b']}** | |")

    # ---- channels ----
    L += ["", "## Channels", "", "| Channel | Kind | Songs | SoundCloud | Refreshed |", "|---|---|---|---|---|"]
    for c in sorted((c for c in channels if c.get("playlistId")), key=lambda c: (c.get("kind", ""), c["name"].lower())):
        L.append(f"| {c['name']} | {c.get('kind', '')} | {songs.get(c['id'], 0):,} | {sc.get(c['id'], 0) or ''} | {c.get('last_refreshed') or ''} |")

    L += ["", "## Rules that are enforced in code", "",
          "- Only `crates/approved_crates.json` makes a new crate; shows and labels are collector sources.",
          "- Playlists are add-only; `crates/audit/quarantine.py` is the one removal path and needs the owner's approval per row.",
          "- Every YouTube Music job waits in one queue (`group: ytmusic`, `queue: max`).",
          "- `python tests/test_invariants.py` checks these on every push.", ""]
    out = os.path.join(ROOT, "docs", "STATUS.md")
    # Leave the file alone when only the "Generated" date would change (it made a commit and a deploy a day).
    body = lambda lines: [l for l in lines if not l.startswith("Generated ")]
    old = open(out, encoding="utf-8").read().split("\n") if os.path.exists(out) else None
    if old is None or body(old) != body(L):
        open(out, "w", encoding="utf-8").write("\n".join(L))
    print(f"status: {len(att)} items need attention -> docs/STATUS.md")


if __name__ == "__main__":
    main()
