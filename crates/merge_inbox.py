#!/usr/bin/env python3
"""Merge APPROVED rows (plus auto-mergeable ones: Proposed + official/community
confidence + Evidence) from the Crate Inbox Notion database into the crate CSVs.

Research agents (Instinct, Claude, Gemini, Orca, ...) never edit a crate CSV
directly: they add rows to the "Crate Inbox (agent proposals)" database on the
Crate Maker page with Status=Proposed. Prahlaad flips the good ones to Approved.
This script then, per crate + category:

  1. downloads the crate's current CSV off the page (Their songs / Inspo subtoggle)
  2. drops rows already in the crate or repeated in the batch (normalized Search key)
     -> marks those inbox rows Duplicate
  3. rejects rows with no Evidence (house rule: never add an unsourced row;
     override with --allow-no-evidence) -> left Approved, reported
  4. prepends the new rows (newest first), upgrading a legacy 2-column CSV to the
     6-column schema (old rows get Evidence "Legacy - source unverified")
  5. re-uploads the CSV natively, swaps the file block, updates the subtoggle +
     crate toggle counts and refresh date, marks inbox rows Merged
  6. stamps last_refreshed for the matching channel in pyaar-radio's channels.json

It does NOT rebuild YouTube Music playlists (replace-under-throttle has duplicated
playlists before). It prints the build_from_page.py command to run afterwards.

Dry run by default. Usage:
    python merge_inbox.py                # report what would merge
    python merge_inbox.py --apply        # do it
    python merge_inbox.py --apply --allow-no-evidence
Env: NOTION_API_TOKEN (~/Projects/.secrets/secrets.env)
"""
import csv, io, json, os, re, subprocess, sys, tempfile, time, unicodedata, urllib.error, urllib.request
from datetime import date

PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"
INBOX = "42f7064b-e6c8-81c2-a151-e63943a21d01"
TOK = os.environ["NOTION_API_TOKEN"]
H = {"Authorization": f"Bearer {TOK}", "Notion-Version": "2022-06-28", "Content-Type": "application/json"}
SCHEMA = ["Category", "Title", "Artist", "Search", "Source", "Evidence"]
CHANNELS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "data", "channels.json")
CHANNEL_ALIAS = {"caribou / daphni": "caribou", "zack fox": "zach fox", "afro genre": "afro"}

# On hold (review Dec 16, 2026): 24 NTS show toggles were added to the page as crates
# on Dec 15 while the same shows were being built as collector archives (sources/
# nts_show; owner decision Dec 15: shows are separate collector archives). Until the
# owner settles the lane, their Inbox rows stay Proposed and no crate playlist or
# channel is built for them. Remove a name here to release it.
HOLD = {"passport", "aquecimento", "enchufada na zona", "acemo", "badbadnotgood", "khruangbin",
        "dj harrison", "stereolab", "sam wilkes radio hour", "smerz", "ganavya tinnai",
        "ahadadream", "kiefer", "raveena", "jessica pratt", "mura masa", "clairo",
        "plz make it ruins", "floating points nts", "nick hakim nts", "mount kimbie nts",
        "bob mob grand-prix", "the recording angel", "disco pickles"}


def api(method, url, body=None, tries=5):
    for a in range(tries):
        time.sleep(0.35)  # Notion averages ~3 req/s
        req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                     headers=H, method=method)
        try:
            return json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e:
            if e.code in (429, 502, 503) and a < tries - 1:
                time.sleep(int(e.headers.get("Retry-After", 0) or 0) or 5 * (a + 1)); continue
            raise SystemExit(f"Notion {e.code}: {e.read().decode()[:300]}")


def children(bid):
    out, cur = [], None
    while True:
        r = api("GET", f"https://api.notion.com/v1/blocks/{bid}/children?page_size=100" + (f"&start_cursor={cur}" if cur else ""))
        out += r["results"]
        if not r.get("has_more"): return out
        cur = r["next_cursor"]


def text(b):
    return "".join(x.get("plain_text", "") for x in b.get(b["type"], {}).get("rich_text", []))


def prop(p):
    t = p["type"]
    if t in ("title", "rich_text"): return "".join(x["plain_text"] for x in p[t]).strip()
    if t == "select": return (p["select"] or {}).get("name", "")
    return ""


def search_key(title, artist):
    s = unicodedata.normalize("NFKD", f"{title} {artist}").encode("ascii", "ignore").decode().lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())


def crate_name(toggle_text):
    return toggle_text.split(" - ")[0].strip()


# Mergeable = Approved by Prahlaad, OR auto: still Proposed but backed by a published
# tracklist (Confidence official/community) with Evidence filled in (his rule, Dec 6 2026).
# Automated IDs, likes-only and unverified rows always wait for approval.
AUTO_TIERS = ("official", "community")
MERGEABLE = {"or": [{"property": "Status", "select": {"equals": "Approved"}}] + [
    {"and": [{"property": "Status", "select": {"equals": "Proposed"}},
             {"property": "Confidence", "select": {"equals": t}},
             {"property": "Evidence", "rich_text": {"is_not_empty": True}}]} for t in AUTO_TIERS]}


def approved_rows():
    rows, cur = [], None
    while True:
        body = {"filter": MERGEABLE, "page_size": 100}
        if cur: body["start_cursor"] = cur
        r = api("POST", f"https://api.notion.com/v1/databases/{INBOX}/query", body)
        for pg in r["results"]:
            p = pg["properties"]
            rows.append({"id": pg["id"], **{k: prop(p[k]) for k in
                         ("Title", "Artist", "Crate", "Category", "Source", "Evidence", "Confidence", "Agent", "Status")}})
        if not r.get("has_more"): return rows
        cur = r["next_cursor"]


def set_status(pid, status):
    api("PATCH", f"https://api.notion.com/v1/pages/{pid}", {"properties": {"Status": {"select": {"name": status}}}})


def find_file(sub):
    for g in children(sub["id"]):
        if g["type"] == "file":
            f = g["file"]
            url = (f.get("file") or {}).get("url") or (f.get("external") or {}).get("url")
            return g, url, f.get("name") or "crate.csv"
    return None, None, None


def upload(path, fname):
    r = api("POST", "https://api.notion.com/v1/file_uploads", {"mode": "single_part", "filename": fname, "content_type": "text/csv"})
    out = subprocess.run(["curl", "-s", "-X", "POST", r["upload_url"], "-H", f"Authorization: Bearer {TOK}",
                          "-H", "Notion-Version: 2022-06-28", "-F", f"file=@{path};type=text/csv"],
                         capture_output=True, text=True)
    assert json.loads(out.stdout).get("status") == "uploaded", out.stdout[:200]
    return r["id"]


def retitle(block, counts, today):
    """Rewrite counts / refresh date inside the toggle's rich text, keeping its formatting."""
    rt = block["toggle"]["rich_text"]
    whole = "".join(x.get("plain_text") or x.get("text", {}).get("content", "") for x in rt)
    for x in rt:
        if x["type"] != "text": continue
        c = x["text"]["content"]
        for label, n in counts.items():
            c = re.sub(rf"[\d,]+(\s+{label})", lambda m: f"{n:,}{m.group(1)}", c)
        c = re.sub(r"refreshed [A-Z][a-z]{2} \d{1,2}, \d{4}", f"refreshed {today}", c)
        x["text"]["content"] = c
    if "refreshed" not in whole:
        for x in rt:
            if x["type"] == "text" and re.search(r"inspo|their songs|\)", x["text"]["content"]):
                x["text"]["content"] = re.sub(r"((?:[\d,]+ inspo|\([\d,]+\)))", rf"\1 - refreshed {today}", x["text"]["content"], count=1)
                break
    return [{"type": "text", "text": {"content": x["text"]["content"], "link": x["text"].get("link")},
             "annotations": x["annotations"]} if x["type"] == "text" else x for x in rt]


def stamp_channel(crate, iso):
    if not os.path.exists(CHANNELS): return False
    d = json.load(open(CHANNELS))
    want = CHANNEL_ALIAS.get(crate.lower(), crate.lower())
    hit = False
    for c in d["channels"]:
        if c.get("recipe") == "research" and c["name"].lower() == want:
            c["last_refreshed"] = iso; hit = True
    if hit:
        with open(CHANNELS, "w") as f: json.dump(d, f, indent=2, ensure_ascii=False); f.write("\n")
    return hit


def main():
    """Returns the list of crate names whose CSV changed (empty on a dry run)."""
    apply = "--apply" in sys.argv
    allow_no_ev = "--allow-no-evidence" in sys.argv
    rows = approved_rows()
    if not rows:
        print("No Approved (or auto-mergeable official/community) rows in the Crate Inbox."); return []
    today, iso = date.today().strftime("%b %-d, %Y"), date.today().isoformat()
    top = {crate_name(text(b)).lower(): b for b in children(PAGE) if b["type"] == "toggle"}
    # Afro genre holds sub-artist crates (Sango, Danifox, ... and a "Deep Cuts" group), each with
    # its own Their songs / Inspo; rows for those artists merge into the sub-toggle. Afro's playlist
    # is a special build, so these land in the CSVs and reach the Afro channel on its next rebuild.
    for name in ("afro genre",):
        for k in (children(top[name]["id"]) if name in top else []):
            if k["type"] != "toggle": continue
            kids = [k] + ([g for g in children(k["id"]) if g["type"] == "toggle"] if crate_name(text(k)).lower() == "deep cuts" else [])
            for g in kids:
                top.setdefault(crate_name(text(g)).lower(), g)
    groups = {}
    for r in rows:
        groups.setdefault((r["Crate"], r["Category"] or "Inspo"), []).append(r)

    touched = []
    for (crate, cat), items in groups.items():
        if crate.strip().lower() in HOLD:
            print(f"-- {crate} / {cat}: on hold (NTS show = collector archive, not a crate), {len(items)} rows left Proposed"); continue
        tog = top.get(crate.lower())
        if not tog:
            print(f"!! crate '{crate}' not found on the page ({len(items)} rows left Approved)"); continue
        subs = [k for k in children(tog["id"]) if k["type"] == "toggle"]
        sub = next((k for k in subs if text(k).lower().startswith(cat.lower())), None)
        if not sub:
            print(f"!! {crate}: no '{cat}' subtoggle ({len(items)} rows left Approved)"); continue
        fblock, url, fname = find_file(sub)
        if not url:
            print(f"!! {crate}/{cat}: no CSV file block ({len(items)} rows left Approved)"); continue

        old = list(csv.DictReader(io.StringIO(urllib.request.urlopen(url).read().decode("utf-8", "replace"))))
        legacy = bool(old) and "Evidence" not in old[0]
        existing = []
        for o in old:
            t, a = o.get("Title", ""), o.get("Artist", "")
            existing.append({"Category": o.get("Category") or cat, "Title": t, "Artist": a,
                             "Search": o.get("Search") or search_key(t, a),
                             "Source": o.get("Source", ""),
                             "Evidence": o.get("Evidence") or "Legacy - source unverified"})
        have = {e["Search"] for e in existing}
        new, dup, noev = [], [], []
        for r in items:
            if not (r["Title"] and r["Artist"]):
                noev.append(r); continue
            if not r["Evidence"] and not allow_no_ev:
                noev.append(r); continue
            k = search_key(r["Title"], r["Artist"])
            if k in have: dup.append(r); continue
            have.add(k)
            new.append((r, {"Category": cat, "Title": r["Title"], "Artist": r["Artist"], "Search": k,
                            "Source": r["Source"], "Evidence": r["Evidence"]}))

        print(f"{crate} / {cat}: {len(old)} existing{' (legacy 2-col, will upgrade)' if legacy else ''} "
              f"+{len(new)} new, {len(dup)} duplicate, {len(noev)} missing title/artist/evidence")
        for r, _ in new: print(f"    + {r['Title']} - {r['Artist']}  [{'auto ' + r['Confidence'] if r['Status'] == 'Proposed' else 'approved'}; {r['Agent'] or '?'}; {r['Evidence'][:60]}]")
        for r in noev: print(f"    ! skipped (no evidence or title/artist): {r['Title']} - {r['Artist']}")
        if not apply: continue

        for r in dup: set_status(r["id"], "Duplicate")
        if not new: continue
        rows_out = [n for _, n in new] + existing
        with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, newline="", encoding="utf-8") as fh:
            w = csv.DictWriter(fh, fieldnames=SCHEMA); w.writeheader(); w.writerows(rows_out)
        fid = upload(fh.name, fname)
        api("PATCH", f"https://api.notion.com/v1/blocks/{sub['id']}/children", {"children": [
            {"object": "block", "type": "file", "file": {"type": "file_upload", "file_upload": {"id": fid},
             "caption": [{"type": "text", "text": {"content": f"{fname} | refreshed {today} | Source + Evidence"}}]}}]})
        api("DELETE", f"https://api.notion.com/v1/blocks/{fblock['id']}")
        api("PATCH", f"https://api.notion.com/v1/blocks/{sub['id']}",
            {"toggle": {"rich_text": [{"type": "text", "text": {"content": f"{cat} ({len(rows_out):,})"}}]}})
        label = "inspo" if cat == "Inspo" else "their songs"
        tog["toggle"]["rich_text"] = retitle(tog, {label: len(rows_out)}, today)
        api("PATCH", f"https://api.notion.com/v1/blocks/{tog['id']}", {"toggle": {"rich_text": tog["toggle"]["rich_text"]}})
        for r, _ in new: set_status(r["id"], "Merged")
        stamped = stamp_channel(crate, iso)
        touched.append(crate)
        print(f"  merged -> {crate} / {cat} now {len(rows_out):,}" + ("  (channel stamped)" if stamped else ""))

    if not apply:
        print("\nDry run. Re-run with --apply to merge.")
        return []
    elif touched:
        names = " ".join(f'"{c}"' for c in dict.fromkeys(touched))
        print("\nNext:\n  1. rebuild playlists (one at a time):  cd <pyaar-radio> && "
              f"python crates/build_from_page.py {names}\n"
              "  2. commit pyaar-radio public/data/channels.json (last_refreshed)")
    return list(dict.fromkeys(touched))


if __name__ == "__main__":
    main()
