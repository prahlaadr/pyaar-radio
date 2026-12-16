# Crate Maker → Pyaar Radio sync

**The Pyaar universe stems from the music these artists play and are inspired by.**
Each toggle on the [Crate Maker Notion page](https://app.notion.com/p/prahlaad/Crate-Maker-3d67064be6c8810fb5aafeb6e5ccbd3b)
is one artist's crate: their **own songs** plus the **inspo** they've spun, shared, or been shaped by.
Those inspo tracks are what feed the Pyaar Radio library, so the whole universe is downstream of
these crates.

## Pipeline (what's BUILT, Dec 2026)

```
Crate Maker toggle (Their songs + Inspo CSVs)  <-  Crate Inbox rows (Instinct, evidence)
        |  merge_inbox.py: Approved, or Proposed with an official/community source + Evidence
        |  (NTS show rows are held: shows are collector archives, not crates)
        v
sync_crates.py  (GitHub Action crates.yml, daily; Cloudflare gh-cron re-runs it if GitHub skips)
        |  rebuilds only crates that changed; a NEW crate only if listed in approved_crates.json
        v
[sync][<Artist>] [radio]  YouTube Music playlist (Pyaar.Records), add-only, stable id,
        |                 Part 2 / Part 3 past 5,000, every add checked + verified
        v
public/playlists/<id>.json snapshot  ->  radio channel  ->  data/channel-manifests/<channel>.csv
```

- **27 artist crates** are live (every crate toggle except Trivia Night; Four Tet, Afro and
  Ilaiyaraaja are special builds). Aroop Roy is approved and builds once his Inspo CSV has rows.
- **Add-only:** `publish()` never deletes or recreates; it tops up existing parts and spills into
  `Part N`. Removal happens only through `audit/quarantine.py` for owner-approved rows.
- **Coverage:** `audit/` (monthly report, version-preserving matching, SoundCloud fallback for songs
  YouTube Music lacks, the "Crate Review: version check" table). See `audit/README.md`.
- **One writer at a time:** Actions share `concurrency: ytmusic`; on the Mac, wrap any manual
  write in `python scripts/ytm_lock.py run -- <command>`.
- The old notes below about replace semantics and a launchd plan are history; the pipeline above
  is current. Full system guide: `docs/radio-system.md`.

### Scripts

| Script | Role |
|---|---|
| `build_from_page.py` | Primary, non-destructive page→YTM builder. Reads each toggle's Inspo CSV live off the page, resolves (cached), publishes a single capped `[sync]` playlist. Name aliases (`Zack Fox`→`Zach Fox`, `Caribou / Daphni`→`Caribou`), 30s cooldowns, 3-round retry loop. `SKIP = {Trivia Night, Four Tet, Afro genre, Ilaiyaraaja}`. |
| `merge_inbox.py` | Merges **Approved** rows (and, automatically, Proposed rows with Confidence official/community + Evidence) from the *Crate Inbox (agent proposals)* Notion DB (child of the page) into the crate CSVs: dedupe on Search key (→ Duplicate), skip rows with no Evidence, prepend, upgrade legacy 2-col → 6-col, re-upload, update counts + refresh date, mark Merged, stamp pyaar-radio `channels.json`. Dry run by default; `--apply`. Never rebuilds playlists (prints the `build_from_page.py` command). Agent flow: Handoff guide §8; system map: pyaar-radio `docs/discovery.md`. |
| `inspo_to_ytm.py` | gdrive-direct builder + the shared `resolve()`/`publish()`/cache. 5,000 cap, 60s socket timeout. Registry maps stems → gdrive file IDs. |
| `sync_page.py` | Two-way page sync that **rewrites** the page CSV (adds Video ID col). Not used for curated crates (it would clobber the Source/Evidence columns). |
| `crate_maker_sync.py` | gdrive crate CSV → Notion toggle (splits Category into Their/Inspo subtoggles, native upload). |
| `ilaiyaraaja_sync.py` / `new_batch.py` | Special hand-built playlists (Ilaiyaraaja two-way; Four Tet / Afro / Nina / Soulection unions). |

### Page conventions

- **Toggle title** = `<Artist> - N their songs / M inspo` + a status marker:
  - **bold + ✓ synced** → live `[sync]` playlist (qualifiers: `(gdrive, not page)` = Public Service,
    built from gdrive since its CSV isn't on the page; `(special build)` = Four Tet / Afro / Ilaiyaraaja).
  - ~~strikethrough~~ **✗ manual (don't sync)** → Trivia Night (user-managed, not a `[sync]` playlist).
- **Each artist toggle** holds a `Their songs (N)` + `Inspo (N)` subtoggle, each a native CSV upload.
- **CSV schema** (standardize on this for any new/updated crate):
  `Category, Title, Artist, Search, Source, Evidence` — `Category ∈ {Their songs, Inspo}`.
  8 legacy crates are still bare `Title, Artist`; the builder reads both, but an automated writer
  should emit the 6-column schema.
- **Master index** toggle = an aggregate CSV of every crate; not a crate, not synced.

## Planned (NOT built yet)

The intended weekly loop, this is the design, not current reality:

1. **Instinct** (discovery agent) updates each crate weekly with newly-played / newly-discovered
   inspo tracks, writing the 6-column CSV back to each toggle.
2. A scheduled **launchd** job then re-syncs to YTM. To stay under YTM's rate limit (a weekly
   full-replace of ~24 playlists trips it), it must:
   - **change-detection** — hash/row-count per toggle; rebuild only the crates Instinct actually
     touched (typically a handful), skip the rest;
   - **incremental add via an authoritative per-playlist manifest** — add only the new videoIds
     rather than rebuilding (avoids playlistId churn and the rate-limit wall). Note `_add_all` uses
     `duplicates=True`, so the manifest must be authoritative or it will add dup tracks.
3. launchd is **time-scheduled, not event-triggered** — run it after Instinct's weekly pass, or have
   Instinct invoke the sync at the end of its run.

Until that's built, syncing is manual: `python build_from_page.py "Artist A" "Artist B" …`
(run from `~/Projects/01-web-apps/pyaar-radio` so `browser.json` resolves).

## Known gotchas

- `add_playlist_items(duplicates=False)` **silently drops new tracks** when a batch overlaps tracks
  already in the playlist → incremental refresh no-ops. Hence replace semantics + `duplicates=True`.
- Delete-then-recreate can **duplicate a playlist** if the delete throttles (it's `try/except pass`,
  and `library_map()` is title-keyed so it can't see the second copy). Re-list and delete the stale one.
- Heavy write volume → **account-level YTM rate limiting** (even reads return empty in bursts).
  Mitigate with cooldowns + retry loop + the 60s socket timeout (ytmusicapi/requests have none, so a
  bad window can hang a call forever).
