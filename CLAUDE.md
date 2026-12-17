# Pyaar Radio

DJ music library and setlist tool. **GitHub is the source of truth** — no Obsidian vault needed.

## README Maintenance

When making changes to the Pyaar ecosystem (Radio, Radar, Crate, or Core), update the relevant README before committing:

| Change to | Update |
|-----------|--------|
| Radio features, data, automation | `README.md` |
| Radar CLI, release detection, triage | `radar/README.md` |
| Crate discovery flow | `radar/README.md` (Crate section) |
| Core hydration scripts | `~/03-music-audio/pyaar-core/README.md` |
| Ecosystem-wide changes | `README.md` (ecosystem diagram) |

**Live:** [radio.pyaarproject.org](https://radio.pyaarproject.org) | **Branch:** `main` | **Vercel:** auto-deploys on push

## Channels / crates / labels / NTS (read first for that work)

The channel system is documented in `docs/radio-system.md` (diagrams) and the Crate Maker Notion
page (`3d67064be6c8810fb5aafeb6e5ccbd3b`): read its dated toggles and their "wait for / check
back" gates before changing anything. Rules:
- YouTube Music writes are add-only; one writer at a time: `concurrency: ytmusic` in workflows,
  and locally `python scripts/ytm_lock.py run -- <command>` (launchd writers and batch runners use it).
- New artist crates only via `crates/approved_crates.json`. Labels (`bandcamp_label`,
  `discogs_label`) and NTS shows (`nts_show`) are collector sources in `sources/sources.json`,
  never crate toggles; NTS show Inbox rows are held.
- Every playlist feeding a channel ends ` [radio]` (NTS also ` [nts]`); `crates/tag_radio_playlists.py`.
- Removals only via `crates/audit/quarantine.py` for owner-approved rows.
- `data/channel-manifests/*.csv` is the readable record of every song in every channel.
- Secrets: `GITHUB_DISPATCH_TOKEN` (Vercel + Cloudflare worker `pyaar-radio-gh-cron`), `NOTION_API_TOKEN`,
  `DISCOGS_KEY/SECRET`, `YTMUSIC_BROWSER_AUTH` as GitHub secrets; local copies in `~/Projects/.secrets/secrets.env`.
- This repo is PUBLIC: never commit private data (Instagram follows, emails, tokens).

## Architecture Overview

```
YouTube Music (Pyaar Radio account, @PyaarRadio)
  │
  ├─ Liked Music (9,370+ songs)
  ├─ Monthly Playlists (53, e.g. "Feb 26", "Mirch 26", "Jooli '25")
  │     │
  │     ▼
  │   sync_liked.py ──▶ public/data/masterlist.csv (40K+ tracks)
  │     │                  Append-only, dedup by Video ID
  │     └─ Runs daily at 3 AM EST via GitHub Actions
  │
  ├─ Saved Albums (500+)
  │     │
  │     ▼
  │   sync_albums.py ──▶ albums/*.json (each album as JSON, incremental)
  │     │
  │     └─ Runs daily via GitHub Actions
  │
  └─ ~430 playlists (all playlists)
        │
        ▼
      sync_playlists.py ──▶ public/playlists/*.json (incremental snapshot)
        │                      Browser-accessible for playlist picker
        └─ Runs daily via GitHub Actions

masterlist.csv ◀── hydrate_bpm.py (BPM/Key via essentia)
               ◀── hydrate_release_date.py (Release Date from album JSONs, no API)
               ◀── manual edits (Tags, SoundCloud IDs)

artists.csv ── manually curated (587 artists, gatekeeper for imports)
```

### Three Separate Data Stores

| Store | Source | Script | Location |
|-------|--------|--------|----------|
| **masterlist.csv** | Liked songs + monthly playlists | `sync_liked.py` | `public/data/` |
| **albums/*.json** | Saved/liked albums | `sync_albums.py` | `albums/` |
| **playlists/*.json** | All playlists (~430) | `sync_playlists.py` | `public/playlists/` |
| **artists.csv** | Manually curated (587, see PRs for additions) | Direct edit | `public/data/` |

Each is synced independently. They never bleed into each other.

### What goes in the masterlist

The masterlist is composed of two YT Music sources, merged and deduped by Video ID:
1. **Liked songs** — everything in the "Liked Music" library
2. **Monthly playlists** — personal playlists named by month+year (e.g. "Feb 26", "Mirch 26", "Jooli '25", "Dec 25")

Monthly playlists are identified by regex patterns that match both standard month abbreviations and creative spellings (Mirch, Febyouary, Jooli, etc.).

### What does NOT go in the masterlist

- **Saved albums** → `albums/*.json` (each album as its own JSON file with tracks)
- **Other playlists** (e.g. "shroomy (goated)", "Four Tet's Crate") → `playlists/*.json`

## YouTube Music Sync

### How it works

Both sync scripts use **ytmusicapi** with **browser cookie authentication** (not OAuth — Google killed OAuth for YT Music's InnerTube API in late 2024).

The browser cookies are extracted from a Chrome incognito session signed into the **Pyaar Radio** brand account (not the personal `@prah1aadr` account). Cookies last ~2 years.

### Auth files

| File | Location | Purpose |
|------|----------|---------|
| `browser.json` | repo root (gitignored) | Browser cookies for local runs |
| `YTMUSIC_BROWSER_AUTH` | GitHub Secret | Same cookies for CI runs |

### Refreshing auth (when cookies expire)

1. Open **incognito** Chrome window
2. Go to `music.youtube.com`, sign in
3. **Switch to Pyaar Radio account** (profile icon → Switch account)
4. Open DevTools → Network tab → click around → filter by `browse`
5. Right-click a POST request → Copy → Copy as cURL (bash)
6. Run:
```bash
cd ~/Documents/Projects/03-music-audio/pyaar-core
.venv/bin/python setup_browser_auth.py --from-file <(pbpaste)
```
7. Copy to pyaar-radio: `cp browser.json ~/Documents/Projects/01-web-apps/pyaar-radio/`
8. Update GitHub Secret: `cat browser.json | gh secret set YTMUSIC_BROWSER_AUTH --repo prahlaadr/pyaar-radio`

### sync_liked.py (daily, automated)

Fetches liked songs and monthly playlists from YT Music and appends new ones to `masterlist.csv`.

- **Two sources**: liked songs + monthly playlists (identified by regex)
- **Append-only**: existing rows are never modified or deleted
- **Deduplicates by Video ID**: same song won't be added twice
- **Backs up** before every write to `backups/`

```bash
python sync_liked.py --yes          # Auto-confirm + push
python sync_liked.py --dry          # Preview only
python sync_liked.py --yes --no-push # Sync without git push (CI mode)
```

### sync_albums.py (daily, automated)

Fetches all saved albums and saves each as a JSON file in `albums/`. Incremental — only fetches albums not already synced.

```bash
python sync_albums.py        # Incremental sync
python sync_albums.py --full # Force re-fetch all albums
python sync_albums.py --dry  # Preview only
```

Output structure:
```
albums/
  _index.json              # Metadata: album names, artists, track counts
  MPREb_abc123....json     # Each album's tracks
```

### sync_playlists.py (daily, automated)

Fetches all playlists (~430) and saves each as a JSON file. Incremental — only re-fetches playlists whose track count changed.

```bash
python sync_playlists.py        # Incremental sync
python sync_playlists.py --full # Force re-fetch all playlists
python sync_playlists.py --dry  # Preview only
```

Output structure:
```
playlists/
  _index.json              # Metadata: playlist names, track counts, sync time
  PL6LTKg9AoNs2lITk....json  # Each playlist's full track list
  PL6LTKg9AoNs2YPrW....json
  ...
```

Each playlist JSON contains:
```json
{
  "playlistId": "PL6LTKg9...",
  "title": "shroomy (goated)",
  "trackCount": 496,
  "syncedAt": "2026-03-08T...",
  "tracks": [
    {"title": "...", "artist": "...", "album": "...", "videoId": "...", "duration": "..."},
    ...
  ]
}
```

### GitHub Actions

**Workflow:** `.github/workflows/sync-masterlist.yml`

| Trigger | What runs |
|---------|-----------|
| Daily cron (3 AM EST) | Masterlist sync + all playlists to JSON |
| Manual dispatch | Same as above |

The Action:
1. Verifies auth before syncing (catches expired cookies early)
2. Runs masterlist sync (liked + monthly playlists)
3. Runs album sync (saved albums → `albums/*.json`, incremental)
4. Runs playlist sync (all playlists → `playlists/*.json`, incremental)
5. Commits and pushes if there are changes
6. On failure: auto-creates a GitHub Issue labeled `sync-failure` with a link to the failed run

### Local runs (pyaar-core)

The pyaar-core repo at `~/Documents/Projects/03-music-audio/pyaar-core/` has a mirrored `sync_masterlist.py` (same 3-source approach) plus hydration scripts. It can be run manually but is not needed for daily sync — GitHub Actions handles that.

### History of sync approaches (for context)

1. **ytmusicapi + OAuth** (Jan–Feb 2026): Broke when Google blocked OAuth for InnerTube API. Every run returned 0 songs.
2. **Playwright browser automation** (Feb–Mar 2026): Worked but only captured ~1,400 of 9,370 songs due to DOM virtualization during scrolling.
3. **ytmusicapi + browser cookies** (Mar 2026, current): Fetches all 9,370 songs reliably via direct API calls. No browser needed.

## Playlist Picker (Setlists Tab)

The Setlists tab includes a **Playlist Picker** that lets you browse and load any of your 238 YT Music playlists as a setlist.

**How it works:**
1. Playlist JSONs live in `public/playlists/` (deployed with the app, synced daily)
2. `_index.json` is fetched on mount, individual playlist JSONs fetched on click
3. Tracks are batch-matched against masterlist via DuckDB for BPM/key enrichment (chunked in groups of 200)
4. Unmatched tracks are kept as playable stubs (they have video IDs from YT Music)
5. Loaded playlist auto-saves as a browser setlist

**Sections** (categorized automatically):
| Section | Color | Contents | Sort |
|---------|-------|----------|------|
| Archive | amber | Month/year playlists (Mar 26, Febyouary '22, etc.) | Newest first |
| Pyaar Radio | red | PYAAR.Radio sets (001, 002, 003) | As-is |
| DJ Sets | purple | Goated playlists, DJ-themed, USB sets | As-is |
| Curated | green | Mood/vibe playlists (10+ tracks) | As-is |
| Discovery | blue | External/large playlists (NTS, RA, Four Tet, 500+ tracks) | As-is |
| Other | gray | Small misc playlists (<10 tracks) | As-is |

**Key files:**
- `src/components/playlist-picker.tsx` — UI component with categorization logic
- `src/lib/playlists.ts` — fetch utilities (cached index, individual playlist fetch)
- `src/lib/types.ts` — `PlaylistIndexEntry`, `PlaylistData` interfaces

## Drive Model: V3 master, V1 subset + staging

**V3** (vision 3.0, `/music/RAAMI RADIO/`) is the canonical archive — every track ever downloaded lives here. **V1** (vision 1, `/DJ/`) plays two roles:
1. **Subset** — curated folders pulled for upcoming DJ sets (`./pull`)
2. **Staging** — downloads land here when V3 isn't plugged in, then get promoted to V3 on next reconnect (`./uplift`)

V3 (~155 GB and growing) exceeds V1's 115 GB by design — there is **no full mirror**. Drive paths come from `~/.config/pyaar-sync/drives.json` (override via `PYAAR_V1_ROOT` / `PYAAR_V3_ROOT` env vars) — never hardcoded. The resolver is `pyaar_drives.py`; `get_write_root()` returns V3 if mounted else V1.

### Three commands

| Direction | Command | When |
|---|---|---|
| V3 → V1 | `./pull "<subpath>"` | Before a set, pulling a folder onto the working drive |
| external → V3 (or V1 fallback) | `sync_usb.py`, `dive*.py`, `chart_to_setlist.py` | New music arriving |
| V1 → V3 | `./uplift` | After V3 reconnects, promote V1-staged downloads |

### `./pull` — V3 → V1 selective copy

```bash
./pull --list                                    # show V3 top-level + 2nd-level paths with sizes
./pull "Setlists/Underground ATL"                # pull one folder
./pull "Crates/Trivia Night" "Setlists/Charcoal" # pull multiple
./pull --dry "In Focus/Producers/Hudson Mohawke" # preview first
```

Wraps `sync_v1_v3.py` → `rsync -au --inplace --exclude='._*' --exclude='.DS_Store'`. No `--delete`. Pre-flight free-space check aborts if V1 would overflow (5% buffer). Refuses to full-mirror — explicit folder args required.

### `./uplift` — V1 → V3 promotion (additive)

```bash
./uplift                          # walk all 4 canonical V1 folders
./uplift "PYAAR.Radio/Monthlys"   # restrict to one subpath
./uplift --dry                    # preview only
./uplift --verbose                # log every file (incl. skips)
```

Walks only the 4 V3-canonical V1 folders (Crates, In Focus, PYAAR.Radio, Setlists) — V1-only content (Engine Library etc.) is left alone. Dedup is exact-path AND same-directory canonical-stem (so V1 `Track (168).mp3` is recognized as already-on-V3 `Track.mp3` and skipped). V1 files stay after uplift (no destructive ops).

### Monthly archive auto-download chain

`sync_monthlys.sh` orchestrates:
1. `git pull` — catches GitHub Action commits from daily cron
2. `sync_monthly_playlists.py` — **targeted incremental fetch of only "Month YY" playlists** (faster than walking all ~430)
3. `sync_usb.py --flat` — downloads to V3 PYAAR.Radio/Monthlys/ (or V1 fallback)

> Full operational guide + troubleshooting + planned any-playlist/two-way sync design: [`docs/playlist-folder-sync.md`](docs/playlist-folder-sync.md). The wrapper prepends `/opt/homebrew/bin` to PATH (launchd's minimal PATH otherwise can't find `yt-dlp`), and `download_ytdlp` tolerates per-track timeouts so one slow download can't abort the run (fixed 2026-06-06).

```bash
.venv/bin/python sync_usb.py --dry                                    # preview
.venv/bin/python sync_usb.py --months "March 26"                      # one month
.venv/bin/python sync_monthly_playlists.py <playlist_id>              # one-shot ID fetch (fastest)
.venv/bin/python sync_usb.py --usb /override/path                     # override target
```

### LaunchAgents

| Plist | Status | What it does |
|---|---|---|
| `com.pyaar.sync-v1-v3.plist` | **DELETED 2026-06-01** | Full mirror is impossible by design. Use `./pull` manually. |
| `com.pyaar.sync-monthlys.plist` | **LOADED** (fires on mount; verified 2026-06-06) | Auto-fires `sync_monthlys.sh` on disk mount. Toggle with `launchctl load/unload`. |
| `com.pyaar.uplift-on-v3-mount.plist` | **LOADED** (fires on mount; verified 2026-10-25) | Auto-fires `uplift_to_v3.py` (V1→V3, additive, stem-dedup). Toggle with `launchctl load/unload`. |
| `com.pyaar.sync-usb.plist` | **DISABLED 2026-10-25** (renamed `.disabled`) | Ran bare `sync_usb.py` on every mount, re-downloading a full year into empty nested husks and failing ~796 tracks/run; redundant with `sync-monthlys`. Re-enable: rename back + `launchctl load`. |
| `com.pyaar.v1-sync.plist` | **LOADED 2026-10-25** (fires on mount) | Auto-fires `v1_sync.py`. Keeps current-year Monthlys + the Intros/Interludes/Loops/Waves crate persistent on V1 (additive, both-drives-mounted guard, silent no-op otherwise). |

### Key files (this repo)

- `sync_v1_v3.py` + `pull` — V3 → V1 selective pull (carries the mp3-preferred `stem_variant_excludes` format-dupe guard)
- `v1_sync.py`: on-mount persistent V1 set (current-year Monthlys + Intros crate); run by `com.pyaar.v1-sync`
- `dedupe_v1.py`: one-time V1-only format de-dupe (keeps mp3, drops same-stem flac/m4a), walks the 4 canonical roots
- `uplift_to_v3.py` + `uplift` — V1 → V3 staged-uplift with canonical-stem dedup
- `sync_usb.py` — YT Music → V3 (or V1 fallback) Monthlys downloader
- `sync_monthly_playlists.py` — targeted monthly-playlist sync (cheap)
- `sync_monthlys.sh` — chain wrapper (git pull → monthly sync → usb download)
- `pyaar_drives.py` — `get_root()`, `get_root_optional()`, `get_write_root()` (V3-then-V1)
- `scripts/in_focus_audit.py` — drive-resolved producer-list audit
- `~/.config/pyaar-sync/drives.json` — canonical drive paths config

## Quick Reference — What to Do When User Says...

| Request | What to do |
|---------|------------|
| "Add a song" / "Add this track" | Add row to `public/data/masterlist.csv` — fill Artist Name(s), Track Name, and either Video ID (YouTube) or Soundcloud ID |
| "Add an artist" | Add row to `public/data/artists.csv` — fill artist, samay, vibes, bpm_low, bpm_high, **pillar_v2** (one of Soullaad/Hypelaad/Perclaad/Rowdylaad/Crowdlaad/Traplaad), optional zone, and **desi_bool** (`true`/`false`). `channel`/`pillar`/`desi` legacy columns can be left blank. |
| "Change vibes for X" | Edit the `vibes` column in `artists.csv` (pipe-separated) |
| "Re-label a pillar/zone/desi" | Easiest in-app: **⇧⌃A** → click artist → edit (writes through to CSV locally). Or edit `pillar_v2`/`zone`/`desi_bool` directly. |
| "Tag tracks" | Edit the `Tags` column in `masterlist.csv` (pipe-separated) |
| "Add BPM/key" | Edit `Tempo` and `Key` columns in `masterlist.csv` |
| "Sync from YT Music" | Run `python sync_liked.py --yes` in pyaar-radio, or trigger the GitHub Action |
| "Triage new releases" | Open the GH issue auto-opened by radar-scan, then either click through `/radar` UI or run the bulk HTML triage. See "Radar & Triage Pipeline" section. |
| "Apply my triage picks" | Commit export to `triage-runs/YYYY-MM-DD.json`, then `gh workflow run triage-apply.yml -f triage_path=… -f mode=apply -f run_sync=true` |
| "Find missing albums" | Local: `.venv/bin/python -m radar audit --save` (or without `--save` for report-only). Heavy — runs against full discographies. |
| "Refresh In Focus producer albums" | Local: `.venv/bin/python scripts/in_focus_audit.py` → writes `triage-runs/in-focus-YYYY-MM-DD.json`. Then `gh workflow run triage-apply.yml -f triage_path=… -f mode=apply -f run_sync=true`. Producer list: `data/in_focus_producers.txt`. Multi-source: Discogs → MusicBrainz → YT artist page. |
| "Run radar manually" | `gh workflow run radar-scan.yml --repo prahlaadr/pyaar-radio` (or hit **⟳ Refresh** on `/radar`) |
| "Verify alerts are real albums" | `.venv/bin/python -m radar verify --all` (Deezer). Runs automatically in `radar-scan.yml`. |
| "Drop albums I already liked" | `.venv/bin/python sync_albums.py && .venv/bin/python -m radar reconcile`. Runs automatically in `radar-scan.yml`. |
| "Songs take a second to start" / "wrong version plays" | The song has no Video ID and is being searched at play time. `python scripts/resolve_video_ids.py --limit 200` (dry run), then `--apply`, or `gh workflow run resolve-video-ids.yml -f limit=500 -f apply=true` |
| "Sync playlists" | Run `python sync_playlists.py` or trigger Action with `sync_playlists=true` |
| "Hydrate metadata" | Run hydration scripts in pyaar-core (see below) |
| "Deploy" | Just push to `main` — Vercel auto-deploys |
| "Here's an export" / CSV of songs | **Only add tracks whose artist is already in `artists.csv`**. Match artist names (+ aliases) against the export. Ignore everything else. Set `Source` to the platform (SoundCloud, Tamil, etc.) |
| "Add this artist and their songs" | First add to `artists.csv`, then pull matching tracks from any provided export into `masterlist.csv` |
| "Auth expired" / "Sync returning 0" | Follow the "Refreshing auth" steps above |
| "Add a TV channel" | Add to `STANDARD_CHANNELS` in `scripts/build-tv-channels.py`, run `python3 scripts/build-tv-channels.py` |
| "Add this YouTube channel to TV" | Same as above — use `https://www.youtube.com/@handle/videos` as source |
| "I liked a video, add it to TV" | Add playlist URL to `PRIORITY_PLAYLISTS` in `build-tv-channels.py`, or add video directly to `channels.json` |
| "Refresh TV channels" | Run `python3 scripts/build-tv-channels.py` or trigger `sync-tv-channels` Action |

### Import Rule

**`artists.csv` is the gatekeeper.** When importing tracks from any source (SoundCloud export, Bandcamp, manual list):
1. Match against artists already in `artists.csv` (check aliases too)
2. Only add tracks for matched artists to `masterlist.csv`
3. New artists must be added to `artists.csv` FIRST before their tracks can enter
4. Always set the `Source` column (`SoundCloud`, `Tamil`, `YT Music`, etc.)
5. Never bulk-import unmatched tracks — the masterlist is curated, not a dump

## Data Files

All in `public/data/`:

### masterlist.csv (40K+ tracks)
Auto-synced from YT Music daily at 3AM (liked songs + monthly playlists). **Safe-to-edit columns:**

| Column | Format | Notes |
|--------|--------|-------|
| Genres | text | From Spotify hydration |
| Tempo | number | BPM, from essentia hydration |
| Key | text | Musical key, from essentia hydration |
| Popularity | number | From Spotify hydration |
| Release Date | date | From Spotify hydration |
| Instrumentalness | number | From Spotify hydration |
| Tags | pipe-separated | YT Music playlist names, e.g. `Chill\|Late Night` |
| Soundcloud ID | number | SoundCloud track ID for SC-only tracks |
| Source | text | Provenance: `YT Music`, `SoundCloud`, or `Tamil` |

**Do NOT edit:** Track Name, Artist Name(s), Album Name, Liked, Playlist 1-5, Playlist Count, Video ID: these are overwritten by daily sync. The one exception: `scripts/resolve_video_ids.py` fills in an **empty** Video ID (it never changes one that is set).

### artists.csv (587 curated artists)
Edited directly. Columns:

| Column | Format | Example |
|--------|--------|---------|
| artist | text | `Flying Lotus` |
| aliases | pipe-separated | `FlyLo\|Steven Ellison` (for matching tracks with alternate artist names) |
| channel | Rave/Rap/Soul *(deprecated)* | `Rave` |
| samay | Day/Night/Day/Night | `Night` |
| desi | Desi/Non-Desi *(legacy — see `desi_bool`)* | `Non-Desi` |
| vibes | pipe-separated | `Bass\|Psych\|Future Beats` |
| bpm_low | number | `80` |
| bpm_high | number | `170` |
| pillar | legacy numbered pillars *(superseded by `pillar_v2`)* | `1 Mellow\|3 Desi Uptempo` |
| **pillar_v2** | pipe-separated __laad pillars | `Soullaad\|Hypelaad` |
| **zone** | within-pillar sub-bucket (optional) | `ambient` |
| **desi_bool** | `true`/`false` (orthogonal desi tag) | `true` |

The app reads **`pillar_v2` / `desi_bool` first, falling back to the legacy `pillar` / `desi`** columns (dual-read). `channel` is no longer used by the UI.

### Filter UI — genre-first

The browse filter (`src/components/filter-panel.tsx`) is **genre-first** (as of the redesign):

- **Genre (primary):** Ambient, Soul, Future Beats, Boom Bap, Electronica, Club, Garage, Afro, Bass, Dub, Dubstep, DnB, Rave, Trap, Pop — backed by the `vibes` column. Every artist has ≥1 genre (`scripts/backfill_genre.py` seeds the untagged from `pillar_v2`+`zone`).
- **Mood (secondary):** Groove, Soulful, Rowdy, Nodders, Dark, Percussive — also `vibes`.
- **🪷 Desi** prominent toggle (`desi_bool`), **Day/Night** (`samay`), **Tamil / Downtempo / Ambient** sections, **BPM**.
- Vibes matching is **exact pipe-token** + **OR within the facet** (so "Soul" ≠ "Soulful", and selecting multiple genres broadens). See `buildArtistQuery` in `src/lib/queries.ts`.
- The `__laad` pillar row and the old Stations row were **removed** from the UI.

### Taxonomy — `__laad` pillars (data layer, not a filter)

`pillar_v2` is no longer a filter, but still powers **artist-list ordering**, the **admin re-label** editor, and **seeds genre backfill**. The 6 energy-ordered pillars (stillest → most kinetic):

- **Soullaad** · **Hypelaad** · **Perclaad** · **Rowdylaad** · **Crowdlaad** *(wildcard)* · **Traplaad** *(wildcard)*
- **zone** — sub-bucket: `ambient`, `beats`, `soul`, `dub`, `dnb`, `leftfield`, `rave`, `support`.

Pillar definitions + colors: `src/lib/types.ts` (`PILLARS_V2`). Scripts: `backfill_pillars_v2.py` (seeds pillar/zone/desi from `~/Downloads/pyaar-laad-system.jsx`), `add_missing_laad_artists.py` (add JSX-only artists), `backfill_genre.py` (genre from pillar+zone).

### Admin re-label (in-app)

Toggle with **⇧⌃A** or `?admin=1`, then click any artist to edit its pillar/zone/desi. Persistence is hybrid (`src/lib/artist-overrides.ts`): instant localStorage override (works on the read-only deployed site) + a dev-mode write-through to `artists.csv` via `PATCH /api/artists` when running locally. **Export overrides** downloads a JSON patch to commit. On Vercel the write-through 500s by design and the localStorage layer takes over.

## Crate Scripts (for hydration/sync)

Located in `~/Documents/Projects/03-music-audio/pyaar-core/`:

```bash
cd ~/Documents/Projects/03-music-audio/pyaar-core
.venv/bin/python sync_masterlist.py --yes      # Full sync + auto-push to deck
.venv/bin/python sync_masterlist.py --no-push   # Sync without pushing
.venv/bin/python sync_masterlist.py --dry        # Preview only
.venv/bin/python hydrate_bpm.py --vault-only     # BPM+Key for curated artists
# hydrate_spotify.py removed 2026-04-27 — Spotify Premium required on dev account
# For Release Date use: cd ~/Documents/Projects/01-web-apps/pyaar-radio && .venv/bin/python hydrate_release_date.py --apply
```

After hydration, `sync_masterlist.py --yes` will push the updated masterlist to this repo automatically.

## Stack

- **Runtime:** Bun (not npm)
- **Framework:** Next.js 16 + React 19 + TypeScript + Tailwind CSS v4
- **Data:** DuckDB WASM (SQL in browser). The masterlist is loaded as Parquet, built from the CSV on every build by `scripts/build-parquet.mjs` (CSV is the fallback); the same script writes `artists.json` and `radio-seed.json` so the grid and the first radio pick don't wait for DuckDB
- **Player:** YouTube IFrame API (two players: one playing, one buffering the next song) + SoundCloud + Mixcloud. Behaviour is documented in `README.md` → Playback
- **UI libs:** fuse.js, @tanstack/react-virtual, hotkeys-js, dnd-kit
- **Auth:** Cookie-based, `SITE_PASSWORD` env var
- **State:** All in `page.tsx` as `useState` — no global store

## Key Patterns

- Masterlist loaded with `all_varchar=true` — numbers cast with `TRY_CAST` in SQL
- Artist-to-track join via case-insensitive name match + alias expansion
- Camelot key system for harmonic mixing transitions
- YouTube search via innertube API (`/api/search-yt`), no API key needed; used only for songs with no stored Video ID, cached a week at the CDN
- One rule for next / previous / auto-advance (`advanceNext`, `advancePrev`, `handleAutoNext` in `src/app/page.tsx`): setlist, then channel, then the list the song was started from (`playInList`), then radio / random. Start a song from a list with `playInList(track, list)`, never a bare `setNowPlaying`, or Next will leave the list
- Bandcamp-only songs: IDs in `public/data/bandcamp-ids.json` (`scripts/resolve_bandcamp_ids.py`), joined into the parquet's "Bandcamp ID" column at build. The embed is shown in the bar and started by hand; see `README.md` → Playback
- `upNext` (page.tsx) is what the player buffers ahead; whatever picks the next song must also be what Next then plays (see `listPickRef`, `prefetchRef`)

## Radar & Triage Pipeline

How new music gets into the library. Three-stage loop: **scan → triage → apply**.

### Stage 1: Scan (automatic weekly, or on-demand from the page)

`.github/workflows/radar-scan.yml` runs **weekly (Mondays 9 AM EST)** and on `workflow_dispatch` (the `/radar` **Refresh** button triggers it). It:

1. Loads the 587 artists in `public/data/artists.csv`
2. For each, fetches their latest album/EP from YT Music
3. Filters out noise (compilations, anniversary editions, instrumentals — see `radar/release.py:NOISE_PATTERN`)
4. Compares against `known_albums` table in `radar/state.db` (DuckDB)
5. New ones get logged to `release_alerts` and exported to `public/data/radar-alerts.json`
6. **`radar reconcile`** — drops alerts for albums already in the YT library (compares against `albums/_index.json`), so you don't re-see what you own
7. **`radar verify --all`** — tags each remaining alert `verified` / `unconfirmed` / `noise` against the **Deezer** catalog (see `radar/verify.py`; benchmarked fastest + most accurate vs Discogs/MusicBrainz in `scripts/bench_verify_sources.py`)
8. Commits + pushes (Vercel auto-deploys); **auto-opens a GitHub issue** with the verdict breakdown + suggested-skips

`radar/README.md` is the authoritative doc for the `radar` CLI (`seed`/`release`/`reconcile`/`verify`/`audit`/`classify`). `state.db` is gitignored — CI rebuilds it via `radar seed` from the committed `albums/_index.json` each run (so each weekly scan compares against the current library).

### Stage 2: Triage (in the browser — `/radar` and `/radar/audit`)

**Deployed = fully cloud, no localhost** (see `radar/README.md` "Deployed triage"):
- **⟳ Refresh** → `POST /api/radar/refresh` dispatches the scan (Stage 1) in the cloud.
- **Save / Skip** persist in the browser (localStorage via `src/lib/radar-triage.ts`), so they no longer reset on reload.
- **✓ Apply** → `POST /api/radar/apply` commits picks to `triage-runs/web-<ts>.json` and dispatches `triage-apply.yml` (Stage 3) — saves to YT Music in the cloud.
- `/radar/audit` = same picks store, grouped by Deezer verdict, ▶ listen links, skip-candidates first.
- Requires Vercel env **`GITHUB_DISPATCH_TOKEN`** (fine-grained PAT, Actions RW + Contents RW on this repo). The write routes (`/api/radar/refresh`, `/api/radar/apply`, `/api/channels/like`) are gated by `isAdmin()` (`src/lib/admin-auth.ts`): **open to anyone until `ADMIN_TOKEN` is set in Vercel**; once set, log in at `/login` with that token (sets the `pyaar-admin` cookie). `src/lib/github-dispatch.ts` is the server-only helper.

**Localhost** (`bun run dev`): Save *also* likes the album instantly via `/api/radar/triage` (needs `browser.json`).

**Bulk HTML triage** (radar + audit + manual catch-up): Regenerate `~/Desktop/pyaar-triage.html`.

**Option B — Bulk HTML triage** (combines radar + audit + manual catch-up): Regenerate `~/Desktop/pyaar-triage.html` (the standalone keyboard-driven triage tool). Combines:
- Fresh radar alerts (`public/data/radar-alerts.json`)
- Audit gaps (full discography sweep — see Stage 3 below)
- Manual additions

Spacebar saves, `x` skips, `↑/↓` (or `j/k`) navigates. Persists in localStorage. Click *Export picks ↓* to download `pyaar-triage-YYYY-MM-DD.json`.

### Stage 3: Apply (semi-automatic)

Commit the exported triage JSON to `triage-runs/YYYY-MM-DD.json`, then run the apply workflow:

```bash
gh workflow run triage-apply.yml --repo prahlaadr/pyaar-radio \
  -f triage_path=triage-runs/2026-05-15.json -f mode=dry
# review the .log.json that gets committed
gh workflow run triage-apply.yml --repo prahlaadr/pyaar-radio \
  -f triage_path=triage-runs/2026-05-15.json -f mode=apply -f run_sync=true
```

`scripts/triage_apply.py` does the work:
- For each album: searches YT Music (or uses `browseId` if from radar), then `yt.get_album → yt.rate_playlist(audioPlaylistId, "LIKE")`
- For each single: searches → `yt.rate_song(videoId, "LIKE")`
- Writes `triage-runs/YYYY-MM-DD.log.json` with every match decision + status (`saved` / `liked` / `no-match` / `error`)
- With `run_sync=true`, immediately runs `sync_liked.py` + `sync_albums.py` to refresh CSVs (instead of waiting for the 3 AM daily sync)

**Both modes require auth** — unauthenticated YT Music search misses ~85% of albums. The workflow always writes `browser.json` from the `YTMUSIC_BROWSER_AUTH` secret.

### The `in_focus_audit.py` script (curated-list sweep)

`scripts/in_focus_audit.py` runs a multi-source album sweep against a curated producer list (default `data/in_focus_producers.txt`, mirrors `/Volumes/vision 1/DJ/In Focus/Producers/`). Different from `radar audit` — which walks every artist in `artists.csv` — this targets a specific producer list and is the right tool for "make sure all my favorite producers have catalog in Pyaar Radio".

```bash
cd ~/Documents/Projects/01-web-apps/pyaar-radio
.venv/bin/python scripts/in_focus_audit.py                  # default: top 5, min 3 tracks
.venv/bin/python scripts/in_focus_audit.py --top-n 3        # tighter
.venv/bin/python scripts/in_focus_audit.py --lexar-cross-check  # also scan Lexar folder filenames for held-back albums
```

Output: `triage-runs/in-focus-YYYY-MM-DD.json` — feeds directly into `triage-apply.yml` (same as radar triage). Pipeline: Discogs (artist-ID disambiguated, format=Album) → MusicBrainz (release-groups, album+ep) → YT Music artist page → optional Lexar folder filenames. Filters to `trackCount >= min_tracks` to drop singles. Dedupes against existing `albums.csv` + `albums/_index.json`.

To refresh the producer list from Lexar:
```bash
ls "/Volumes/vision 1/DJ/In Focus/Producers/" | grep -v "^\." > data/in_focus_producers.txt
```

### The `audit` command (deeper sweep, local-only)

`radar audit` walks every artist's full discography (not just the latest), flags every album not in `known_albums`. Use this to catch up on back-catalogue, not for monthly cadence. **Local only** (CI doesn't run audit — too heavy).

```bash
cd ~/Documents/Projects/01-web-apps/pyaar-radio
.venv/bin/python -m radar audit                     # full discography sweep
.venv/bin/python -m radar audit --since 2010        # year-bound
.venv/bin/python -m radar audit --artist "Yaeji"    # single artist
.venv/bin/python -m radar audit --save              # save every gap (use sparingly)
.venv/bin/python -m radar classify --dismiss        # bulk-clean derivative/comp noise
```

Audit output drops into `release_alerts` with `release_type='audit_gap'` so it filters separately from monthly release alerts. The standalone `~/Desktop/pyaar-triage.html` reads from a one-off `~/Desktop/missing-albums.md` produced by an audit run (regenerate as needed).

### Triage troubleshooting

| Failure mode | Cause | Fix |
|---|---|---|
| Album → `error: no audioPlaylistId` | Album is unreleased / pre-save / placeholder ("Upcoming Album") | Skip; re-triage next month after release |
| Album → `error: Unable to find 'contents' using path …` | YT Music returned an unexpected schema | Try `yt.get_album(browseId)` manually; usually a single-track release misclassified as album |
| Album → `NO MATCH` | Search returned no result with matching artist+title | Save manually in YT Music, or check spelling/aliases in artists.csv |
| Workflow → `auth failed` | Browser cookies expired (~2 years) | Refresh per "Refreshing auth" section above + update `YTMUSIC_BROWSER_AUTH` secret |
| All matches NO MATCH in dry-run | Script ran without auth | Already fixed in `de5517d` — dry-mode now requires auth too |

### Workflow orchestration (one place)

| Workflow | Schedule | Purpose | Output |
|---|---|---|---|
| `sync-masterlist.yml` | Daily 3 AM EST | Pull liked + monthly playlists + saved albums + all playlists from YT Music | `masterlist.csv`, `albums.csv`, `albums/*.json`, `public/playlists/*.json` |
| `radar-scan.yml` | Weekly Mon @ 9 AM EST (+ `/radar` Refresh button) | Scan 587 artists → reconcile vs likes → Deezer verify → open triage issue | `radar-alerts.json` + GitHub issue |
| `triage-apply.yml` | Manual dispatch | Apply triage picks (save albums, like singles); refresh CSVs | YT Music library mutations + `triage-runs/*.log.json` |
| `sync-tv-channels.yml` | Weekly Sunday 7 AM EST | Refresh Pyaar.TV channel videos | `public/data/tv/channels.json` |
| `resolve-video-ids.yml` | Manual dispatch (dry run unless `apply`) | Fill in missing Video IDs via YT Music search + the sources match gate | `masterlist.csv`, `data/video-id-misses.json` |

All workflows: `permissions: contents: write` (commit), `issues: write` (open issues on failure or triage-ready). Both monthly + apply use `YTMUSIC_BROWSER_AUTH` secret for YT Music auth.

## Pyaar.TV

Channel Surfer-inspired TV guide at `/tv`. Simulates live TV with YouTube videos.

**Live:** `radio.pyaarproject.org/tv` | **Docs:** `docs/pyaar-tv-requirements.md`

### How it works

- 85 channels, ~1770 videos with real YouTube IDs and exact durations
- "Live" scheduling: `position = Date.now() % totalPlaylistDuration` — everyone sees the same content at the same time
- Skip button to advance to next video in playlist
- TV button in header bar, hides setlist sidebar when active
- Auto-refreshed weekly via GitHub Actions (`sync-tv-channels.yml`)

### Channel data pipeline

```
artists.csv (587 curated artists)
  │
  ├─ Standard channels: yt-dlp pulls latest from YouTube channel URLs
  │
  ├─ Personalized channels (6): cross-references artists.csv
  │     Boiler Room, Tiny Desk, COLORS, Like a Version, KEXP, Coke Studio
  │     For each artist → ytsearch "{artist} {platform}" → validate artist in title
  │
  ├─ Priority playlists: user's YouTube liked videos playlists
  │     Videos matched to channels by keywords (e.g. "tiny desk" → Tiny Desk channel)
  │     Checked BEFORE artist search — liked videos get priority
  │
  └─ Output: public/data/tv/channels.json
```

### Adding channels/videos

| Task | How |
|------|-----|
| Add a new channel | Add entry to `STANDARD_CHANNELS` in `scripts/build-tv-channels.py`, run script |
| Add a personalized channel | Add to `PERSONALIZED_CHANNELS` with platform query + min duration |
| Add a priority playlist | Add YouTube playlist URL to `PRIORITY_PLAYLISTS` in the script |
| Refresh all channels | `python3 scripts/build-tv-channels.py` (or wait for weekly Action) |
| Add a single video to existing channel | Edit `public/data/tv/channels.json` directly |

### Key files

| File | Purpose |
|------|---------|
| `scripts/build-tv-channels.py` | Channel builder — source of truth for channel definitions |
| `public/data/tv/channels.json` | Generated output — real video IDs + exact durations |
| `.github/workflows/sync-tv-channels.yml` | Weekly auto-refresh (Sundays 7 AM EST) |
| `src/components/tv-player.tsx` | Full-size YouTube player with skip button |
| `src/components/tv-guide.tsx` | Channel guide with live progress bars |
| `src/lib/tv-types.ts` | TypeScript interfaces |
| `src/lib/tv-schedule.ts` | Scheduling algorithm |
| `src/lib/youtube-api.ts` | Shared YouTube IFrame API loader |
| `docs/pyaar-tv-requirements.md` | Full feature spec and architecture docs |
