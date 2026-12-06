# How Pyaar Radio finds music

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
| **Show channels** | Everything a radio host has played | Aggregate of every tracklist from one NTS show | Channels tab | Planned: Soup to Nuts w/ Anu |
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

## Recipes: three kinds

A **recipe** is the instruction for how one channel gets its songs. The recipe type decides who
runs it.

| Type | Meaning | Who runs it | Refresh | Examples |
|---|---|---|---|---|
| **Collect** | A fixed rule over a structured source. No judgment needed. | Code: an adapter in [`sources/`](../sources) ([docs](sources/README.md)) | Scheduled (monthly GitHub Action), automatic | pi.fyi, Tempa, Soup to Nuts (NTS show) |
| **Research** | Needs judgment: finding a DJ's sets across setlist sites, weighing evidence, deduping. | An agent: Instinct, Gemini, Claude, Orca, or any other | On demand, or a weekly agent pass; I approve before it lands | Every DJ / artist crate (Ben UFO, Caribou, Machinedrum, ...) |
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

Pipeline from page to channel: `crate-maker/README.md`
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

1. **Read** the Handoff guide + the channel's recipe and existing CSV on the Crate Maker page.
2. **Research** new rows since the last refresh, using the source order in the guide.
3. **Propose** the rows plus a short run note (what was scanned, what was blocked, counts).
4. **I approve.** Approved rows merge into the crate CSV, the toggle's counts and refresh date
   update, and `build_from_page.py` rebuilds that one playlist.

Instinct can write to Notion directly; Claude via the Notion MCP; Gemini via the API.
Whichever agent ran a refresh is recorded in the run note.

## Refresh model

Every channel should show **when it last refreshed** and **whether it needs an active refresh**.

| Cadence | Applies to | Trigger |
|---|---|---|
| Monthly, automatic | Collect channels (pi.fyi, Tempa, NTS shows) | `.github/workflows/sources.yml`, 1st of month |
| Agent pass (weekly target, on demand today) | Research crates | I ask an agent, or the planned weekly loop |
| Fixed schedule | Anish Kumar (Spotify playlists re-pulled every ~2 weeks) | Agent / manual |
| None | Manual channels, views | n/a |

## Channel registry

Display registry: [`public/data/channels.json`](../public/data/channels.json). Collect sources:
[`sources/sources.json`](../sources/sources.json).

| Channel | Lane | Recipe type | Recipe lives in | Last refresh |
|---|---|---|---|---|
| Perfectly Imperfect | Community feed | Collect | `sources.json` `pifyi` | Dec 2, 2026 |
| Tempa | Label | Collect | `sources.json` `tempa` | Dec 2, 2026 |
| Soup to Nuts w/ Anu | Show | Collect (planned `nts_show` adapter) | `sources.json` (to add) | Not yet a channel |
| 27 DJ / artist crates (Afro ... salute) | Crates | Research | Crate Maker toggles | Nov 5-26, 2026 (per toggle note) |
| Nai Palm listens to | Manual | Manual | n/a | n/a |
| Ambient, Tamil | View | Library filter | app | live |

## Adding a channel

1. **Decide the recipe type.** One structured source with the whole answer: collect. Scattered
   sources and judgment: research. My own playlist: manual.
2. **Collect:** write an adapter or reuse one (`bandcamp_label` takes any label subdomain; a
   planned `nts_show` takes any NTS show alias), add a `sources.json` row, backfill once. See
   [`sources/README.md`](sources/README.md).
3. **Research:** add a toggle to Crate Maker with the recipe (seed, sources, exclusions), have an
   agent build the first crate per the Handoff guide checklist, approve, then
   `build_from_page.py "<Artist>"`.
4. **Register** the playlist in `public/data/channels.json` (`synced`, `source`, `kind`).
5. **Record it here** in the channel registry table.

## Status and next steps

Built:
- Radar (2+-saved-albums rule) and Pyaar Records roster.
- Collect framework with two sources (pi.fyi, Tempa), monthly in the cloud.
- 27 crate channels, Crate Maker page + Handoff guide.

Planned:
1. **`nts_show` adapter** + Soup to Nuts w/ Anu as its first channel (48 episodes, ~1,228
   tracklisted tracks as of Dec 2026; existing playlist `PL6LTKg9AoNs2hPjLdf1GTrTzTuw9lFDBW`
   holds 2,582).
2. **Last-refreshed + recipe type on each channel** (`channels.json` fields `recipe`, `cadence`,
   `last_refreshed`), shown in the Channels tab.
3. **Proposal inbox** for research agents (a Notion database of proposed rows I approve), then a
   merge script that updates the crate CSV and rebuilds only changed playlists.
4. **Per-channel recipe blocks** on Crate Maker (seed, sources, exclusions, last checked), so a
   refresh only scans sets newer than the last run.
5. Migrate the 8 legacy 2-column crates to the 6-column schema.
6. Collect my other channel recipes here and sort each into collect / research / manual.

Open decisions: reject agent rows with no source/evidence (proposed: yes); confirm "Sirene" is
S!RENE (Amsterdam).
