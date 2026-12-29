#!/usr/bin/env python3
"""Write a "how this channel was curated" note into every channel.

Each channel in public/data/channels.json gets a `curation` text: where its songs come
from, the rule that lets a song in, what the last build did, and how to refresh it. The
Channels tab shows it (the info button on a card, and "How this was curated" inside a
channel), so anyone refreshing a channel later knows what it is made of.

The note is rebuilt from what the pipeline already records, never typed by hand:
  - sources/sources.json + sources/state/<id>.json   collectors (labels, NTS shows, feeds)
  - the Crate Maker Notion page                       artist crates: each Inspo row's Evidence
  - a few fixed notes below                           special builds and hand-made playlists
(Throughlines is made in the browser, so its note lives in src/components/channels-panel.tsx.)

    python scripts/channel_curation.py            # rewrite the notes
    python scripts/channel_curation.py --dry      # print them, write nothing

Crate evidence needs NOTION_API_TOKEN (read-only). Without it the last tally in
crates/curation_evidence.json is used, so jobs with no Notion access still produce
complete notes.
"""
import csv, io, json, os, re, sys, time, urllib.request
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHANNELS = os.path.join(ROOT, "public", "data", "channels.json")
EVIDENCE = os.path.join(ROOT, "crates", "curation_evidence.json")
PAGE = "3d67064be6c8810fb5aafeb6e5ccbd3b"            # Crate Maker
ALIAS = {"Zack Fox": "Zach Fox", "Caribou / Daphni": "Caribou", "Afro genre": "Afro"}   # page title -> channel name
DRY = "--dry" in sys.argv

GATE = ("A song is added only when its title, artist and version all match on YouTube Music; "
        "karaoke, covers, sped-up and similar results are rejected.")
ADD_ONLY = "Add-only: nothing is removed except owner-approved rows through crates/audit/quarantine.py."

# Channels that are not built by a generic collector or a plain crate toggle.
SPECIAL = {
    "four-tet": ("Special build (crates/four_tet.py): the Four Tet toggle's Inspo rows on Crate Maker, plus his two "
                 "'goated' crate playlists and his canton SoundCloud sets, combined into one playlist. "
                 "Rebuild with that script, not the generic crate builder."),
    "afro": ("Special build (crates/new_batch.py, run on the laptop): the union of seven Afro-lane artist crates, "
             "read from the Crate Maker files on Google Drive. Not rebuilt by the daily crate job."),
    "ilaiyaraaja": ("Library channel, not research: my own Ilaiyaraaja catalogue, kept in step both ways between "
                    "public/data/ilaiyaraaja.csv and the playlist by crates/ilaiyaraaja_sync.py. It grows when I add songs."),
    "ambient": ("My own playlist, 'Lounge (for a chill ambience)' on YouTube Music, kept by hand. To add a song, add it to "
                "that playlist in YouTube Music: the daily sync copies the playlist to the site, so it shows here the next "
                "morning. The /ambient page shows the same playlist plus every library song tagged Ambient. Nothing is added "
                "automatically."),
    "downtempo": ("My own playlist, 'Downtempo', kept by hand. Seeded on Dec 26, 2026 with every library song whose genres "
                  "include downtempo or trip hop and that has a YouTube Music ID (635 songs). To add a song, add it to that "
                  "playlist in YouTube Music: the daily sync copies it to the site. Nothing is added automatically."),
    "nai-palm-listens": "A playlist I keep by hand: what Nai Palm (Hiatus Kaiyote) has said she listens to. No job refreshes it.",
    "twenty-twenty": ("A playlist built by hand from Ivy Lab's Twenty Twenty London Recordings catalogue. "
                      "No collector refreshes it; a label source in sources/sources.json would."),
    "pyaar-records": ("Every song from every one of my monthly playlists, in one channel. scripts/cumulative_sync.py tops it up "
                      "after the daily sync from the playlist snapshots, skipping songs already there (same video, or same "
                      "title + artist + version). Add-only."),
}


def J(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def bucket(evidence):
    """One Evidence cell -> a short category."""
    e = (evidence or "").lower()
    if not e.strip():
        return "no evidence recorded"
    if "legacy" in e:
        return "legacy import, source not recorded"
    kinds = []
    if "official published tracklist" in e or "official" in e:
        kinds.append("official published tracklists")
    if "automated identification" in e or "automated id" in e or "set79" in e or "mixmachina" in e or "1001" in e:
        kinds.append("automated set identification")
    if "interview" in e or "said" in e or "quote" in e:
        kinds.append("interviews and statements")
    if "playlist" in e and "tracklist" not in e:
        kinds.append("the artist's own playlists")
    if "instagram" in e or "story" in e or "post" in e:
        kinds.append("the artist's posts")
    return kinds[0] if kinds else "other sources"


def crate_evidence():
    """{channel name lower: {"rows": n, "their": n, "mix": {category: n}, "note": str}} from Crate Maker."""
    tok = os.environ.get("NOTION_API_TOKEN")
    cached = J(EVIDENCE, {})
    if not tok:
        return cached
    H = {"Authorization": f"Bearer {tok}", "Notion-Version": "2022-06-28"}

    def children(bid):
        out, cur = [], None
        while True:
            time.sleep(0.34)
            u = f"https://api.notion.com/v1/blocks/{bid}/children?page_size=100" + (f"&start_cursor={cur}" if cur else "")
            r = json.load(urllib.request.urlopen(urllib.request.Request(u, headers=H)))
            out += r["results"]
            if not r.get("has_more"):
                return out
            cur = r["next_cursor"]

    def text(b):
        return "".join(x.get("plain_text", "") for x in b.get(b["type"], {}).get("rich_text", []))

    def csv_of(toggle_id):
        for g in children(toggle_id):
            if g["type"] == "file":
                f = g["file"]
                url = (f.get("file") or {}).get("url") or (f.get("external") or {}).get("url")
                return list(csv.DictReader(io.StringIO(urllib.request.urlopen(url).read().decode("utf-8", "replace"))))
        return None

    out = {}
    try:
        for b in children(PAGE):
            if b["type"] != "toggle":
                continue
            name = text(b).split(" - ")[0].strip()
            inspo = their = None
            note = ""
            for k in children(b["id"]):
                t = text(k)
                if k["type"] == "toggle" and t.lower().startswith("inspo"):
                    inspo = csv_of(k["id"])
                elif k["type"] == "toggle" and t.lower().startswith("their songs"):
                    their = csv_of(k["id"])
                elif k["type"] == "paragraph" and re.match(r"^(Refresh|Built|Rebuilt)\b", t) and not note:
                    note = t.strip()
            if inspo is None:
                continue
            out[ALIAS.get(name, name).lower()] = {
                "rows": len(inspo), "their": len(their) if their is not None else None,
                "mix": dict(Counter(bucket(r.get("Evidence")) for r in inspo).most_common()),
                # whole sentences only, up to about 400 characters
                "note": (note if len(note) <= 400 else note[:400].rsplit(". ", 1)[0] + "."),
            }
    except Exception as e:                    # Notion down: keep the last tally rather than lose the notes
        print(f"crate evidence: Notion read failed ({str(e)[:80]}), using the saved tally", flush=True)
        return cached
    if out and not DRY:
        with open(EVIDENCE, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=1, sort_keys=True)
            f.write("\n")
    return out or cached


def collector_note(c, sid, cfg, st):
    ad = cfg.get("adapter")
    if ad == "nts_show":
        origin = (f"Every track in the published episode tracklists of the NTS Radio show "
                  f"(nts.live/shows/{cfg.get('show')}). Episodes with no published tracklist add nothing.")
    elif ad == "bandcamp_label":
        origin = f"The label's Bandcamp discography ({cfg.get('subdomain')}.bandcamp.com), release by release."
        if cfg.get("label_rules"):
            origin += " Albums, EPs and singles only: Various Artists compilations and full DJ mixes are skipped."
    elif ad == "discogs_label":
        origin = (f"The label's catalogue from Discogs (label {cfg.get('label_id')}), one entry per release, represses and reissues "
                  "counted once. Various Artists compilations and full DJ mixes are skipped.")
    elif ad == "pifyi":
        origin = ("Songs people name in pi.fyi's weekly 'What have you been listening to?' threads"
                  + (f", from {str(cfg.get('since'))[:4]} on" if cfg.get("since") else "") +
                  ". Mentions are free text, so only clear title + artist mentions are added; the rest wait in review.")
    else:
        origin = cfg.get("description") or "Collector source."
    parts = [origin, GATE]
    if st:
        n = lambda v: len(v) if isinstance(v, (list, dict)) else (v or 0)     # state holds lists or dicts
        done = f"Last build {st.get('last_run', 'unknown')}: {n(st.get('video_ids')):,} songs added"
        if st.get("sealed") is not None:
            done += f" from {n(st['sealed']):,} " + ("episodes" if ad == "nts_show" else "threads" if ad == "pifyi" else "releases")
        done += f"; {n(st.get('review')):,} unclear matches parked for review, {n(st.get('missing')):,} not found on YouTube Music."
        parts.append(done)
    else:
        parts.append("Not built yet.")
    parts.append(f"Refresh: {cfg.get('schedule', 'monthly')} (sources.yml), new {'episodes' if ad == 'nts_show' else 'threads' if ad == 'pifyi' else 'releases'} only; "
                 f"or by hand: gh workflow run sources.yml -f source={sid}. {ADD_ONLY}")
    return " ".join(parts)


def crate_note(c, ev):
    name = c["name"]
    parts = [f"Artist crate, built from the {name} toggle on the Crate Maker Notion page. "
             f"'Inspo' rows are songs {name} has played, shared or named as an influence; each row carries its source and evidence. "
             "Research agents propose rows in the Crate Inbox; a row is merged when approved, or when it has an official or "
             "community source plus evidence."]
    if ev:
        mix = ", ".join(f"{n:,} {k}" for k, n in ev["mix"].items())
        parts.append(f"The Inspo file has {ev['rows']:,} rows: {mix}."
                     + (f" 'Their songs' ({ev['their']:,} rows) are kept on the page and are not in the channel." if ev.get("their") else ""))
        if ev.get("note"):
            parts.append(f"Page note: {ev['note']}")
    parts.append("Each row is matched on YouTube Music (no confident match = left out; songs only on SoundCloud play from there).")
    parts.append("Refresh: an agent researches new sets and adds Crate Inbox rows (see the Refresh queue on Crate Maker); "
                 f"the daily crate job (crates.yml) rebuilds the playlist when the page changes. {ADD_ONLY}")
    return " ".join(parts)


def main():
    d = J(CHANNELS)
    sources = J(os.path.join(ROOT, "sources", "sources.json"), {})
    ev = crate_evidence()
    changed = 0
    for c in d["channels"]:
        if not (c.get("playlistId") or c.get("dataFile")):
            continue                                   # views are pages, not collections
        sid = c.get("source")
        if c["id"] in SPECIAL:
            note = SPECIAL[c["id"]]
        elif c["id"].startswith("hk-"):
            note = ("Hiatus Kaiyote family channel: the official releases of a band member's or collaborator's own project, in "
                    "release order. Built on Dec 29, 2026 from the exact YouTube Music catalog IDs Instinct verified on the Crate "
                    "Maker page (Dec 20 to 22 handoff). Their songs only, no Inspo. Held tracks and open credit leads were left "
                    "out. No job refreshes it.")
        elif sid in sources and isinstance(sources[sid], dict):
            note = collector_note(c, sid, sources[sid], J(os.path.join(ROOT, "sources", "state", f"{sid}.json")))
        elif sid == "crate-maker" or c.get("kind") == "artist":
            note = crate_note(c, ev.get(c["name"].lower()))
        else:
            note = "No curation record: this channel is not tied to a collector or a Crate Maker toggle."
        note = note.replace("—", ", ")           # house rule: no em dashes, even from page notes
        if DRY:
            print(f"\n[{c['id']}] {note}")
        if c.get("curation") != note:
            c["curation"] = note
            changed += 1
    missing = [c["id"] for c in d["channels"] if (c.get("playlistId") or c.get("dataFile")) and not c.get("curation")]
    if not DRY:
        with open(CHANNELS, "w", encoding="utf-8") as f:
            json.dump(d, f, indent=2, ensure_ascii=False)
            f.write("\n")
    print(f"curation notes: {changed} changed, {len(missing)} channels without one {missing}", flush=True)


if __name__ == "__main__":
    main()
