# How the Pyaar Radio universe works

The system guide for Prahlaad and for every agent (Claude Code, Instinct, Gemini, Orca). Last
updated Dec 17, 2026. The shared source of truth is the **Crate Maker** Notion page
(`3d67064be6c8810fb5aafeb6e5ccbd3b`); this file explains the machinery behind it.

Diagram sources live in [`docs/diagrams/`](diagrams/) as `.mmd` files (paste into mermaid.ai to
edit), with rendered PNGs alongside. The same diagrams are on the Crate Maker page in the toggle
"🗺️ How the Pyaar Radio system works".

## 1. The big picture

```mermaid
---
title: "Pyaar Radio universe: how it fits together"
---
graph TD
  owner(["Prahlaad<br/>approves lanes + versions"])
  subgraph notion["Crate Maker (Notion): the shared source of truth"]
    toggles["Dated handoff toggles<br/>status + wait-for gates"]
    crates["Crate toggles<br/>Their songs + Inspo CSVs"]
    inbox["Crate Inbox DB<br/>proposed rows + evidence"]
    review["Crate Review: version check DB"]
    runlog["Refresh queue + run log"]
  end
  instinct["Instinct (research agent)<br/>finds tracks, writes specs"]
  claude["Claude Code (build agent)<br/>writes code, applies, verifies"]
  subgraph repo["pyaar-radio repo (public) + GitHub Actions"]
    cratesjob["crates.yml daily<br/>merge inbox, rebuild changed crates"]
    sourcesjob["sources.yml monthly<br/>collectors: labels, NTS, feeds"]
    auditjob["crate-audit.yml monthly<br/>coverage report only"]
  end
  subgraph mac["This Mac (one writer at a time: scripts/ytm_lock.py)"]
    runners["batch runners<br/>NTS archives, labels"]
    launchd["launchd writers<br/>ytm-sync, crate-ytm-sync"]
  end
  cfcron["Cloudflare gh-cron<br/>re-runs a skipped job"]
  ytm[("YouTube Music<br/>Pyaar.Records<br/>playlists tagged [radio] / [nts]")]
  sc[("SoundCloud<br/>fallback uploads")]
  subgraph site["radio.pyaarproject.org"]
    channels["Channels tab<br/>crates, labels, shows"]
    radar["/radar<br/>Artists | Labels"]
  end
  instinct -->|proposes rows| inbox
  instinct -->|writes| toggles
  claude -->|reads gates| toggles
  claude -->|builds + runs| repo
  owner -->|go / no-go| toggles
  owner -->|decides| review
  inbox --> cratesjob
  crates --> cratesjob
  crates --> auditjob
  cratesjob -->|add-only| ytm
  sourcesjob -->|add-only| ytm
  auditjob -->|ambiguous rows| review
  auditjob -->|coverage| runlog
  auditjob -->|not on YTM| sc
  ytm -->|snapshots| channels
  sc -->|channel-soundcloud files| channels
  sourcesjob -->|label feed| radar
  claude -->|progress logs| runlog
  claude -->|starts| runners
  runners -->|add-only| ytm
  launchd -->|add-only| ytm
  cfcron -.->|dispatch if overdue| repo
```

**Who does what**

| Who | Does | Never does |
|---|---|---|
| Prahlaad | Approves each new lane, decides ambiguous versions, ticks what to build | n/a |
| Instinct (research) | Finds tracks with evidence, proposes Crate Inbox rows, writes dated handoff toggles and specs | Writes to YouTube Music directly |
| Claude Code (build) | Writes and runs the code in this repo, applies changes after approval, verifies against live YouTube Music, logs progress on the page | Skips a toggle's "wait for / check back" gate |
| GitHub Actions | Runs the daily and monthly jobs without the laptop | Adds songs from the audit (report only) |

**Rules every agent follows**
- Start at the top of Crate Maker: dated toggles (newest first), each with a status line and a
  "wait for / check back" section. Obey the gates exactly.
- After any work: a progress log at the end of the toggle, one entry in the Refresh run log.
- YouTube Music writes are add-only, one writer at a time: `concurrency: ytmusic` in every
  workflow, and on the Mac a shared lock (`scripts/ytm_lock.py run -- <cmd>`) that the hourly
  launchd writers (`com.pyaar.ytm-sync` run.sh, `com.pyaar.crate-ytm-sync` plist) and the batch
  runners take; a busy lock makes a scheduled job skip its turn. Every add's response is
  checked; playlists are re-read to verify.
- This repo is **public**: private data (Instagram follows/saves, personal emails) never goes here.
- **One owner per lane.** Research agents only add Crate Inbox rows. Only code creates crates
  (`crates/approved_crates.json`), channels and playlists. Shows and labels are collector sources.
- **Rules are checks.** `tests/test_invariants.py` fails CI on a duplicate channel id, a show
  registered as a crate, a delete call outside the removal tool, or a job outside the writer queue.
- **Status is generated.** Read [`docs/STATUS.md`](STATUS.md) for the current state, not a
  hand-written note.

## 2. A crate's life: research to radio channel

```mermaid
---
title: "A crate's life: from research to radio channel"
---
graph LR
  A["Instinct finds a set / tracklist"] --> B["Crate Inbox row<br/>Status: Proposed"]
  B --> SH{"NTS show row?"}
  SH -->|yes| HOLD["held: shows are collector archives<br/>(sources/, nts_show)"]
  SH -->|no| C
  C{"Official or community<br/>source + Evidence?"}
  C -->|yes| D["auto-merge"]
  C -->|no| E["waits for owner:<br/>Approved / Rejected"]
  E -->|Approved| D
  D --> F["merge_inbox.py<br/>adds row to the crate's Inspo CSV"]
  F --> G["sync_crates.py (daily 06:00 UTC)<br/>rebuild only changed crates"]
  G --> H["resolve: cached title|artist to videoId"]
  H --> I["publish(): add-only<br/>check every add, never delete"]
  I --> J{"over 5,000?"}
  J -->|no| K["[sync][Artist] [radio]"]
  J -->|yes| L["Part 2 / Part 3 [radio]"]
  K --> M["snapshot public/playlists/{id}.json"]
  L --> M
  M --> N["radio channel card<br/>dated last refresh"]
  G -->|new crate toggle| AL{"listed in<br/>approved_crates.json?"}
  AL -->|yes| O["build + register_channel()"]
  AL -->|no| RP["reported, not built"]
  O --> N
```

- Auto-merge rule (decided Dec 6, 2026): rows that are Proposed with an official or community
  source and non-empty Evidence merge automatically; everything else waits for Approved.
- Playlists are additive with stable ids. Past 5,000 songs a crate spills into `Part 2`, `Part 3`;
  the channel's `parts` lists them and the radio plays them merged.
- Special builds skip the generic path: Four Tet (`crates/four_tet.py`: page Inspo + two goated
  crates + canton SoundCloud sets), Afro (7-crate union), Ilaiyaraaja (library, two-way sync).

## 3. Monthly crate audit: coverage without blind writes

```mermaid
---
title: "Monthly crate audit: find gaps, never write blind"
---
graph TD
  A["export_membership.py<br/>read every playlist + part (read-only)"] --> B["source_rows.py<br/>Crate Maker Inspo CSVs vs live playlists"]
  B --> C["rows.csv: songs with no clear counterpart"]
  C --> D["stage_candidates.py<br/>anonymous search, version-preserving match,<br/>playability check, cached"]
  D --> R["ready<br/>exact version on YTM"]
  D --> AM["ambiguous<br/>only another version"]
  D --> NF["not found on YTM"]
  D --> AP["already present / duplicate / blocked"]
  NF --> SC["soundcloud_fallback.py<br/>full streamable uploads, 90s to 12 min"]
  SC --> SCF["public/data/channel-soundcloud/{channel}.json"]
  AM --> RV["Notion: Crate Review: version check"]
  R --> RPT["audit_report.py<br/>numbers to the Refresh run log"]
  AM --> RPT
  NF --> RPT
  RPT --> OWN{"owner / agent reviews"}
  OWN -->|go| APPLY["apply_ready.py --apply<br/>fresh read, add-only, verify each id once"]
  RV -->|Add this version| APR["apply_review.py --apply"]
  APPLY --> YTM[("YouTube Music crate playlists")]
  APR --> YTM
```

- Runs on the 2nd of each month (`.github/workflows/crate-audit.yml`), report only.
- Matching is version-preserving: a remix, edit, dub, VIP, live take or a cappella (or a bare
  remixer name in parentheses) only matches the same version; artists match on whole words.
- First run (Dec 15, 2026): 389 songs added to 18 crates and verified; 138 ambiguous rows went to
  the Notion table "Crate Review: version check"; 1,188 of 2,557 songs missing from YouTube Music
  were found on SoundCloud.
- Full toolkit and commands: [`crates/audit/README.md`](../crates/audit/README.md).

## 4. Channel types

```mermaid
---
title: "Channel types, where each comes from, and how it refreshes"
---
graph LR
  subgraph research["Research crates (27)"]
    R1["Crate Maker toggle"] --> R2["[sync][Artist] [radio]"]
  end
  subgraph collect["Collectors (sources/, monthly)"]
    L1["Label Bandcamp catalogue<br/>bandcamp_label + label_rules"] --> L2["Label [sync] [radio]<br/>Tempa, Hessle, Habibi Funk, Principe"]
    N1["NTS show tracklists<br/>nts_show"] --> N2["Show - NTS [sync] [radio]<br/>Soup to Nuts + resident archives"]
    P1["pi.fyi threads<br/>pifyi"] --> P2["perfectly imperfect sync [sync] [radio]"]
  end
  subgraph manual["Manual / library"]
    M1["Existing playlist"] --> M2["20/20 LDN, Nai Palm,<br/>Ilaiyaraaja library"]
  end
  R2 --> CH["channels.json<br/>recipe, cadence, last_refreshed, parts"]
  L2 --> CH
  N2 --> CH
  P2 --> CH
  M2 --> CH
  CH --> SITE["Channels tab"]
  L1 -.->|label_releases.py| RADAR["/radar Labels lane"]
```

| Type | Channels (Dec 16, 2026) | Built by | Refresh |
|---|---|---|---|
| Research crates (27, plus Aroop Roy approved) | Afro, Anish Kumar, Baalti, Ben UFO, Bonobo, Caribou, DJ Swisha, Four Tet, Ilaiyaraaja (library), Ivy Lab, Machinedrum, Mala, Mia Koden, Nightmares on Wax, Nina Kraviz, O'Flynn, Oppidan, Overmono, Public Service, Ramon Pang, Rohaan, SBTRKT, Sam Gellaitry, Soulection, Villager, Zach Fox, salute | `crates/` | daily (changed crates) |
| Labels | Hessle Audio, Habibi Funk, Principe Discos, Ninja Tune, Cosmic Bridge, Good English, Former City, Wolf + Lamb, Heavenly Sweetness, DEEP MEDi, Hyperdub, Naya Beat, Brownswood (`bandcamp_label` + `label_rules`); DMZ, Jet Life (`discogs_label`); Tempa (`bandcamp_label`, built before label_rules, so comps are not excluded there); 20/20 LDN (manual) | `sources/` | monthly |
| Shows (NTS) | Soup to Nuts w/ Anu; resident archives: Flawless Victory w/ DJ Swisha, Bonobo, Four Tet, Passport w/ Pickpocket & Zack Fox, Daphni, Aquecimento w/ VHOOR | `sources/` `nts_show` (published tracklists only) | monthly |
| Feed | Perfectly Imperfect (pi.fyi threads) | `sources/` `pifyi` | monthly |
| Mine | Pyaar Records (Cumulative): every monthly playlist in one channel | `scripts/cumulative_sync.py` (add-only top-up in the daily library sync) | daily |
| Manual | Nai Palm listens to, 20/20 LDN | owner playlist | n/a |

- NTS residents get a **separate archive** each (owner decision Dec 15, 2026), never folded into
  the artist's crate. 61 more shows by saved-album artists are listed as a checklist in Crate
  Maker for the owner to pick.
- New collector sources can be staged with `"enabled": false`; a scheduled run skips them.

**Naming.** Every YouTube Music playlist that feeds a channel ends with ` [radio]` (search
`[radio]` in YouTube Music to list them all). Crate playlists keep the `[sync][Artist]` prefix,
collectors `<name> [sync]`. `crates/tag_radio_playlists.py` re-tags; the code finds playlists by
the tagged or the old title and creates new ones tagged.

## 5. Playback: one queue, two players

What Next plays, buffering, Bandcamp and the lock screen are described in
[`README.md` → Playback](../README.md#playback). The diagram below is the channel case.

```mermaid
---
title: "Channel radio: YouTube and SoundCloud in one queue"
---
sequenceDiagram
  participant U as Listener
  participant CP as Channels panel
  participant Q as Channel queue (page.tsx)
  participant P as Player
  participant YT as YouTube player
  participant SC as SoundCloud widget
  U->>CP: open channel
  CP->>CP: load playlist snapshots (all parts) + channel-soundcloud file, dedupe
  U->>CP: Radio (shuffle) or play a row
  CP->>Q: playChannel(tracks, start)
  Q->>P: track 1 (has videoId)
  P->>YT: play videoId (SoundCloud stopped)
  YT-->>Q: ended, next
  Q->>P: track 2 (SC badge: soundcloudId, no videoId)
  P->>SC: play exact upload, before any YouTube search (YouTube paused)
  SC-->>Q: FINISH, next
  Q->>P: track 3 (has videoId)
  P->>YT: play videoId (SoundCloud stopped)
```

- Songs that aren't on YouTube Music but are on SoundCloud live in
  `public/data/channel-soundcloud/{channel}.json` and show with an **SC** badge.
- The player plays a known SoundCloud id directly, before any YouTube search, so a lookalike
  never replaces the matched upload.

## 6. Jobs and schedules

The one table of every job (15 workflows and one worker). Other docs link here instead of repeating it. Times are US
Eastern in winter (an hour later in summer); GitHub often starts a schedule late. `ytmusic` in the queue column means the job
waits its turn in the `concurrency: ytmusic` group (one YouTube Music writer at a time).

| Job (`.github/workflows/`) | When | Queue | What it does and writes |
|---|---|---|---|
| `sync-masterlist.yml` Sync YouTube Music | daily, about 3:20 AM, started by the Cloudflare Worker (no GitHub schedule: it ran hours late and doubled every run) | ytmusic | liked songs + monthly playlists into `masterlist.csv`, saved albums (`albums/`, `albums.csv`), playlist snapshots (`public/playlists/`: only playlists whose song count changed, all of them on Sundays), NTS favourites and SoundCloud likes, channel manifests, `docs/STATUS.md`. One commit, one deploy |
| `crates.yml` Sync Crates | daily, about 3:20 AM, started by the Cloudflare Worker (no GitHub schedule) | ytmusic | merges the Crate Inbox, adds to changed crate playlists, `channels.json`, snapshots |
| `sync-nts.yml` Sync NTS Favourites | on demand (the daily run is a step in `sync-masterlist.yml`) | none | saved NTS episodes and hosts into `public/data/nts.json` |
| `sync-sc.yml` Sync SoundCloud Likes | on demand (the daily run is a step in `sync-masterlist.yml`) | none | SoundCloud likes and playlists into `public/data/sc.json` |
| `enrich-genres.yml` Enrich Genres | Tue + Fri, 4 AM | enrich-genres | fills blank genres on liked songs (Discogs, Last.fm fallback), section genre files. Songs with no match go in `data/genre-misses.json` and are retried every 30 days, so a normal run only looks up new songs |
| `radar-scan.yml` Radar Scan | Mondays, 9 AM, and the `/radar` Refresh button | ytmusic | new releases by curated artists: reconcile, Deezer verify, `radar-alerts.json`, a triage issue |
| `sync-tv-channels.yml` Sync TV Channels | Sundays, 7 AM | none | Pyaar.TV videos into `public/data/tv/channels.json` |
| `sources.yml` Sync Playlist Sources | monthly, 1st, 4 AM | ytmusic | label / NTS show / feed playlists, channel dates, genre maps, the `/radar` label feed |
| `crate-audit.yml` Crate Audit | monthly, 2nd, 4 AM | ytmusic | coverage report to Crate Maker, review-table rows, SoundCloud channel files (no playlist adds) |
| `triage-apply.yml` Apply Triage | on demand (`/radar` Apply button or by hand) | ytmusic | saves the picked albums and likes the picked songs on YouTube Music, writes `triage-runs/*.log.json` |
| `channels-like.yml` Channels: Like a song | on demand (♥ in a channel on the deployed site) | ytmusic | likes one song on YouTube Music |
| `resolve-video-ids.yml` Resolve Video IDs | on demand; dry run unless `apply` | ytmusic | fills empty Video IDs in `masterlist.csv`, `data/video-id-misses.json` |
| `test-sources.yml` Test sources framework | on a push or pull request touching `sources/`, `crates/`, `tests/`, the channel registry or the workflows | none | runs `sources/test_sources.py`; writes nothing |
| `check-app.yml` Check app | on a pull request touching `src/` or the build config | none | type-check and lint (errors fail, warnings do not); writes nothing |
| `smoke.yml` Browser smoke test | daily, about 7 AM, and on demand | none | the checks of `tests/e2e/smoke.py` that need no YouTube sound (YouTube refuses a GitHub-hosted browser; the full test runs from a laptop); writes nothing |
| Cloudflare Worker `pyaar-radio-gh-cron` | every 4 h | n/a | the daily trigger for the sync and crates jobs, and the backstop for the weekly and monthly ones: starts any watched job whose last success is overdue ([`workers/gh-cron/README.md`](../workers/gh-cron/README.md)) |

**Queued jobs start from the latest main.** Every job that commits checks out `ref: main`.
Without it a run that waited in the `ytmusic` queue began from the commit it was *requested*
on and collided with whatever the run ahead of it had just pushed (the Dec 18 and Dec 19
sync failures: playlist snapshots, `channels.json`).

**Jobs commit as the owner.** Every job that commits uses the owner's name and GitHub's
no-reply address for them, not `github-actions[bot]`. On Vercel's Hobby plan a private repo only
deploys [commits written by the account's owner](https://vercel.com/docs/deployments/troubleshoot-project-collaboration),
so a bot's commit would reach GitHub but not the site. `tests/test_invariants.py` checks this.

**When two jobs finish together.** Four jobs (`sync-masterlist`, `crates`, `sources`,
`crate-audit`) each rebuild and commit the same generated files (`docs/STATUS.md`,
`public/data/throughlines.json`, `data/channel-manifests/`). They push through
`scripts/git_push_generated.sh`: it rebases onto `main`, and if the only conflicts are in
those generated files it rebuilds them and carries on. A conflict in any other file
(`masterlist.csv`, a playlist snapshot, code) still fails the job and opens an issue.

## 7. Where things live

| Thing | Location |
|---|---|
| Channel registry | `public/data/channels.json` |
| Collector config + state | `sources/sources.json`, `sources/state/` |
| Crate pipeline | `crates/` (`sync_crates.py`, `merge_inbox.py`, `inspo_to_ytm.py`, `build_from_page.py`) |
| Audit toolkit | `crates/audit/` |
| Label feed for `/radar` | `scripts/label_releases.py` to `public/data/label-releases.json` |
| Discovery lanes and recipes | [`docs/discovery.md`](discovery.md) |
| Ambiguous versions | Notion DB "Crate Review: version check" (`4377064b-e6c8-8186-abe3-ce8370e888cf`) |

## 7b. Where every song is recorded (rebuild from scratch)

YouTube Music playlists are never the only copy. Everything needed to rebuild every channel
lives in this repo or on Crate Maker:

| Record | Location | What it holds |
|---|---|---|
| **Channel manifests (start here)** | `data/channel-manifests/<channel>.csv`, `ALL.csv` | every song in every channel: title, artist, album, duration, player, video id / SoundCloud id, playlist + part, source (release or episode date) |
| Crate intent + evidence | Crate Maker toggles: "Their songs" / "Inspo" CSVs | what each crate should contain and why (source, evidence links) |
| Playlist snapshots | `public/playlists/<id>.json` | live playlist contents, refreshed daily |
| Collector provenance | `sources/state/<id>.json` | per song: video id, release or NTS episode it came from; misses; review |
| SoundCloud-only songs | `public/data/channel-soundcloud/<channel>.json` | matched SoundCloud uploads |
| Label release index | `public/data/label-releases.json` | every label release, date, link, eligibility |
| Title to video lookups | `crates/resolve_cache.json`, `crates/audit/*cache*` | so a rebuild never re-searches |

The manifests regenerate (`scripts/export_channel_manifests.py`, no network) at the end of every
job that changes playlists: `crates.yml`, `sources.yml`, `crate-audit.yml`, `sync-masterlist.yml`.
To rebuild a lost playlist: create it, then add the `video_id` column of its manifest in order
(add-only, as `crates/audit/apply_ready.py` does).

## 8. Common tasks

| Task | How |
|---|---|
| Add songs to a crate | Instinct (or anyone) adds Crate Inbox rows with evidence; the daily job merges and publishes |
| New crate | Owner approves it: add the name to `crates/approved_crates.json`, then add a toggle with an Inspo CSV to Crate Maker; the daily job builds and registers it. A toggle that is not on the list is reported and never built |
| New show or label | A collector source in `sources/sources.json`, never a crate toggle |
| Build one big source in the cloud | `gh workflow run sources.yml -f source=<id>` (up to 320 minutes; resumes on the next run) |
| Remove a wrong song | Add a row to `data/quarantine.csv` (status `proposed`, with reason and evidence); the owner sets `approved`; then `python crates/audit/quarantine.py --apply --yes`. Removed songs are never re-added |
| See the state of everything | [`docs/STATUS.md`](STATUS.md), rebuilt after every job (`python scripts/build_status.py`) |
| Check the house rules | `python tests/test_invariants.py` and `python tests/test_matchers.py` (both run in CI) |
| Back up crate lists | `python crates/export_crate_csvs.py --out ~/Projects/01-web-apps/pyaar-crate-data`, then commit that private repo |
| New label | Add a `bandcamp_label` entry with `"label_rules": true, "enabled": false` to `sources/sources.json`, dry run, then enable |
| New NTS archive | Add an `nts_show` entry (`"show": "<alias>"`), run `python sources/core.py <id>`, add the channel |
| Fill coverage gaps | Read the monthly audit report, run `crates/audit/apply_ready.py`, then `--apply` |
| Apply version decisions | Owner marks rows in the review table, run `crates/audit/apply_review.py --apply` |
| Re-tag playlists | `python crates/tag_radio_playlists.py --apply` |
| Refresh the song manifests | `python scripts/export_channel_manifests.py` (runs automatically after every job) |
