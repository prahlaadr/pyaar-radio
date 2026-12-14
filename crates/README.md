# Crate Maker → Pyaar Radio sync

**The Pyaar universe stems from the music these artists play and are inspired by.**
Each toggle on the [Crate Maker Notion page](https://app.notion.com/p/prahlaad/Crate-Maker-3d67064be6c8810fb5aafeb6e5ccbd3b)
is one artist's crate: their **own songs** plus the **inspo** they've spun, shared, or been shaped by.
Those inspo tracks are what feed the Pyaar Radio library, so the whole universe is downstream of
these crates.

## Pipeline (what's BUILT)

```
artist crate (Notion toggle: Their songs + Inspo CSVs)
        │   build_from_page.py  (reads the Inspo CSV, resolves each track on YouTube Music)
        ▼
[sync][<Artist>] YouTube Music playlist   (one-way; the page is the source of truth)
        │   the [sync] prefix is the key the drive-sync watches
        ▼
V3 hard-drive library  (Pyaar Radio)
```

- **27 crates are live** as `[sync][…]` playlists on the Pyaar Radio YTM account (every page toggle
  except Trivia Night). Capped at **5,000 tracks/playlist** (YTM's hard limit; no part-splitting).
- Sync is **one-way, replace semantics**: `publish()` rebuilds a playlist fresh from the current
  Inspo CSV. The drive-sync keys on the playlist **title**, so a new playlistId each run is fine.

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
