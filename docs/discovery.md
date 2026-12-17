# How Pyaar Radio finds music

> System guide with diagrams: [`docs/radio-system.md`](radio-system.md).

Pyaar Radio (radio.pyaarproject.org) is a **music sourcing and organization agent**: its
job is to keep surfacing new music that grows out of what I already listen to, and to make it
easy to pull the keepers into my library. This doc is the map of every discovery lane, where
each one's instructions (its **recipe**) live, how often it refreshes, and who runs it (code,
an agent, or me).

Technical detail lives in the linked docs; this is the one place that explains how the pieces
connect.

## The discovery lanes

| Lane | What it finds | How it decides | Where | Status |
|---|---|---|---|---|
| **Radar** | New albums from artists I already like | Any artist with **2+ albums saved** in my library is followed; radar finds their other/new albums, verifies them on Deezer, I Save/Skip | `/radar` ([`radar/README.md`](../radar/README.md)) | Built, weekly scan (Mon) + Refresh button |
| **Pyaar Records** | Releases from the artists on my label roster | Roster tab of radar | `/radar/records` ([`pyaar-records-SPEC.md`](pyaar-records-SPEC.md)) | Built |
| **Label channels** | Everything a label I trust has released | Label's full catalogue (e.g. its Bandcamp) | Channels tab | Built: Tempa |
| **Show channels** | Everything a radio host has played | Aggregate of every tracklist from one NTS show | Channels tab | Built: Soup to Nuts w/ Anu |
| **Community feed** | What other people are listening to, *not* based on my taste | pi.fyi "What have you been listening to?" threads | Channels tab | Built: Perfectly Imperfect |
| **DJ / artist crates** | What a DJ plays out, which is what shaped them | Their own songs that surfaced in sets + their **inspo** (tracks they play, like, repost) | Channels tab, fed by Crate Maker (Notion) | Built: 27 crates, refreshed manually |
| **Views** | Slices of my own library | Filters over the library | Channels tab | Built: Ambient, Tamil |

Each lane widens the net a different way: radar goes **deeper** on artists I already have,
labels and shows go **sideways** to their neighbours, crates go **upstream** to what my artists
were inspired by, and pi.fyi goes **outside** my taste entirely.

Every channel ends the same way: a `[sync]` YouTube Music playlist on the Pyaar Radio account,
surfaced in the Channels tab, where I play through it and ♥ the keepers into Liked. The keepers'
artists then feed radar, which closes the loop.

```
 recipe (Notion / sources.json)
        │  run by code (collect) or an agent (research)
        ▼
 [sync] YT Music playlist ──▶ Channels tab ──▶ ♥ Liked / saved albums ──▶ Radar follows the artist
        │
        └──▶ V3 hard-drive library (the [sync] prefix drives the drive sync)
```

## Recipes: four kinds

A **recipe** is the instruction for how one channel gets its songs. The recipe type decides who
runs it.

| Type | Meaning | Who runs it | Refresh | Examples |
|---|---|---|---|---|
| **Collect** | A fixed rule over a structured source. No judgment needed. | Code: an adapter in [`sources/`](../sources) ([docs](sources/README.md)) | Scheduled (monthly GitHub Action), automatic | pi.fyi, Tempa, Soup to Nuts (NTS show) |
| **Research** | Needs judgment: finding a DJ's sets across setlist sites, weighing evidence, deduping. | An agent: Instinct, Gemini, Claude, Orca, or any other | On demand, or a weekly agent pass; I approve before it lands | Every DJ / artist crate (Ben UFO, Caribou, Machinedrum, ...) |
| **Library** | My own catalog of one artist, surfaced as a channel. Not research: it grows as my library does. | `ilaiyaraaja_sync.py` (two-way: `public/data/ilaiyaraaja.csv` <-> `[sync][Ilaiyaraaja]` playlist) | With library syncs; never "due" | Ilaiyaraaja |
| **Manual** | A playlist I curate myself. | Me | None needed | Nai Palm listens to, Trivia Night |

**Rule of thumb:** if a script can get the full answer from one structured source, it is a
collect recipe; build an adapter, not an agent. Agents are for the recipes where the sources are
scattered (MixesDB, NTS, TrackID, 1001Tracklists, SoundCloud likes, Reddit threads, YouTube
comments) and each row needs evidence.

## The anchor: Crate Maker (Notion)

The [Crate Maker page](https://app.notion.com/p/prahlaad/Crate-Maker-3d67064be6c8810fb5aafeb6e5ccbd3b)
is the **source of truth for research recipes and crates**:

- One toggle per artist / DJ / label / genre, holding a `Their songs` CSV and an `Inspo` CSV.
- The **Handoff guide** toggle (written by Instinct, Dec 6 2026) is the instruction set any agent
  follows: my rules, the 6-column CSV schema, the source order, how each crate was built, and the
  new-crate checklist.
- Each crate toggle carries a refresh note recording what was scanned and when.

Pipeline from page to channel: `crates/` in this repo (`crates/README.md`), run daily in the cloud by `.github/workflows/crates.yml`
in `~/Projects/03-music-audio/crate-maker/` (`build_from_page.py` reads a toggle's Inspo CSV and
rebuilds its `[sync][Artist]` playlist).

### Rules every research agent follows (summary of the Handoff guide)

- **Inspo means what they play**, not their whole discography. Their songs = their own tracks that
  surfaced in sets.
- **Every row needs Source + Evidence** (the set, episode, tracklist or URL). Never invent evidence.
  Old rows without it are labelled `Legacy - source unverified`.
- **Confidence tiers:** official (published tracklist) > community (MixesDB) > automated
  (TrackID, set79, mixgoat) > likes-only (SoundCloud) > unverified.
- Skip unreleased tracks and unidentified IDs. Dedupe strictly; remixes / VIPs stay separate.
- **Build only what I name.** Propose before writing to Notion.
- CSV schema: `Category, Title, Artist, Search, Source, Evidence`.

### Agent-agnostic by design

Any agent can do research because the contract is plain text and plain CSV:

1. **Read** the Handoff guide + the crate toggle (current CSV and last refresh note).
2. **Research** new rows since the last refresh, using the source order in the guide.
3. **Propose:** add one row per track to the **Crate Inbox (agent proposals)** database at the
   bottom of the Crate Maker page (Title, Artist, Crate, Category, Source, Evidence, Confidence,
   Agent, Status = Proposed), plus a run note. Handoff guide section 8 tells agents this.
4. **Approval:** rows backed by a published tracklist (Confidence `official` or `community`, with
   Evidence) merge **automatically**. Automated IDs, likes-only and unverified rows wait for me to set
   Status to Approved (or Rejected).
5. **Merge + rebuild (automatic, daily 06:00 UTC):** `crates/sync_crates.py` in the
   `crates.yml` workflow merges mergeable inbox rows into the crate CSVs (dedupe on the
   Search key, rows without Evidence skipped, legacy CSVs upgraded to 6 columns), rebuilds
   only the changed crates, registers any new crate toggle (one with an Inspo CSV) as a
   channel, snapshots the touched playlists, and commits. Rebuilds are **additive**: the
   live playlist is read, only missing songs are added, past 5,000 they spill into
   Part 2/3, and playlist ids never change (so channels and Notion labels never break).
   Four Tet is routed to `crates/four_tet.py` (page Inspo + goated crates A/B + canton
   SoundCloud sets); Afro and Ilaiyaraaja are skipped (special builds, run locally).
   Every YT Music workflow shares the `ytmusic` concurrency group: one writer at a time.
6. **Manual run:** Actions > Sync Crates > Run workflow (tick "dry" for a report only),
   or locally `python crates/sync_crates.py [--dry]` from the repo root.

Instinct can write to Notion directly; Claude via the Notion MCP; Gemini via the API.
Whichever agent ran a refresh is recorded in the run note.

## Refresh model

Every channel card on the Channels tab shows its recipe type and last refresh, from three
`channels.json` fields: `recipe` (collect / research / manual / view), `cadence` (monthly / agent /
none / live) and `last_refreshed` (ISO date). Collect channels read "auto · monthly · <date>"; research
crates read "agent refresh · <date>" and turn amber with "due" after 30 days (or when the date is
unknown); manual and view channels need no refresh.

Who stamps `last_refreshed`: collect sources record `last_run` in `sources/state/<id>.json` at the
end of every run (a run that adds nothing still counts), and `sources/stamp_channels.py` copies it
into `channels.json` (the `sources.yml` workflow runs it and commits). Research crates are stamped
by `merge_inbox.py`; their starting dates were backfilled from the Crate Maker refresh notes (8 crates
have no recorded date and show as due).

| Cadence | Applies to | Trigger |
|---|---|---|
| Monthly, automatic | Collect channels (pi.fyi, Tempa, NTS shows) | `.github/workflows/sources.yml`, 1st of month |
| Agent pass (weekly target, on demand today) | Research crates | I ask an agent, or the planned weekly loop |
| Fixed schedule | Anish Kumar (Spotify playlists re-pulled every ~2 weeks) | Agent / manual |
| Monthly coverage audit (report only) | All crates: missing songs, SoundCloud fallback | `.github/workflows/crate-audit.yml`, 2nd of month; see [`crates/audit/README.md`](../crates/audit/README.md) |
| None | Manual channels, views | n/a |

## Channel registry

Display registry: [`public/data/channels.json`](../public/data/channels.json). Collect sources:
[`sources/sources.json`](../sources/sources.json).

| Channel | Lane | Recipe type | Recipe lives in | Last refresh |
|---|---|---|---|---|
| Perfectly Imperfect | Community feed | Collect | `sources.json` `pifyi` | see `channels.json` |
| Tempa | Label | Collect | `sources.json` `tempa` | see `channels.json` |
| 20/20 LDN | Label | Manual (existing Pyaar.Records catalogue playlist) | `channels.json` `twenty-twenty` | n/a |
| Hessle Audio, Habibi Funk, Principe Discos | Label (pilot) | Collect, `enabled: false` until switched on | `sources.json` `label-*` | not yet |
| Soup to Nuts w/ Anu | Show | Collect (`nts_show`, show `soup-to-nuts-anu`) | `sources.json` `soup-to-nuts` | see `channels.json` |
| 27 DJ / artist crates (Afro ... salute) | Crates | Research | Crate Maker toggles | Oct 19-Nov 26, 2026; 8 unknown |
| Ilaiyaraaja | Library | Library | `ilaiyaraaja.csv` + crate-maker `ilaiyaraaja_sync.py` | last library sync |
| Nai Palm listens to | Manual | Manual | n/a | n/a |
| Ambient, Tamil | View | Library filter | app | live |

## Adding a channel

1. **Decide the recipe type.** One structured source with the whole answer: collect. Scattered
   sources and judgment: research. My own playlist: manual.
2. **Collect:** write an adapter or reuse one (`bandcamp_label` takes any label subdomain;
   `nts_show` takes any NTS show alias, e.g. `{"adapter": "nts_show", "show": "<alias>"}`), add a `sources.json` row, backfill once. See
   [`sources/README.md`](sources/README.md).
3. **Research:** add a toggle to Crate Maker with the recipe (seed, sources, exclusions), have an
   agent build the first crate per the Handoff guide checklist, approve, then
   `build_from_page.py "<Artist>"`.
4. **Register** the playlist in `public/data/channels.json` (`synced`, `source`, `kind`, `recipe`,
   `cadence`).
5. **Record it here** in the channel registry table.

## Status and next steps

Decided Dec 6 2026: tracklist-backed rows (official / community) auto-merge.


Built:
- Radar (2+-saved-albums rule) and Pyaar Records roster.
- Collect framework with three sources (pi.fyi, Tempa, Soup to Nuts w/ Anu), monthly in the cloud.
  Soup to Nuts adds to the existing playlist `PL6LTKg9AoNs2hPjLdf1GTrTzTuw9lFDBW` (its 2,203
  existing videos were seeded into state so only missing songs get added).
- 27 crate channels, Crate Maker page + Handoff guide (Instinct) + section 8 (inbox flow).
- Freshness on every channel card (`recipe` / `cadence` / `last_refreshed`).
- Crate Inbox database + `merge_inbox.py` (tested end to end on a temporary crate, Dec 6 2026).

Dec 15 2026 (Crate Maker toggles "youtube music audit and add-only backfill" and "label
channels and radar build handoff"):
- Audit + add-only backfill: 389 exact-version songs added to 18 crate playlists, verified.
  Toolkit and rules: [`crates/audit/README.md`](../crates/audit/README.md). Ambiguous versions go to
  the Notion table "Crate Review: version check".
- Crate playlist adds now check every response (YouTube Music silently rejects a whole batch if one
  id is unplayable); the collector spills past 5,000 into Part 2+ and never seals a partly processed
  release; a bare scheduled collector run skips `enabled: false` sources.
- SoundCloud fallback: crate songs that aren't on YouTube Music are matched on SoundCloud
  (`public/data/channel-soundcloud/<channel>.json`), shown with an SC badge in the channel, and channel
  radio plays them, handing off between YouTube and SoundCloud per song.
- Labels lane on `/radar?lane=labels` (read-only; header tab shown by default; `NEXT_PUBLIC_RADAR_LABELS=0` hides it),
  fed by `scripts/label_releases.py`. Label archives skip Various Artists compilations and full DJ mixes.
- Private data rule: this repo is public. Instagram follows/saves (label spec) never go in it.

Next:
1. ~~Cloud merge + rebuild~~ done Dec 14 2026 (`crates.yml`).
2. **Per-channel recipe blocks** on Crate Maker (seed, sources, exclusions, last checked), so a
   refresh only scans sets newer than the last run.
2. **Scheduled agent pass:** run a research agent weekly over crates marked due, then merge after
   approval.
3. Migrate the 8 legacy 2-column crates (merge_inbox upgrades a crate the first time it merges into it).
4. Collect my other channel recipes here and sort each into collect / research / manual.

Open decisions: reject agent rows with no evidence (implemented as the default, override with
`--allow-no-evidence`, pending confirmation); confirm "Sirene" is S!RENE (Amsterdam).
