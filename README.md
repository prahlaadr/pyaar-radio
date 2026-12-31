# Pyaar Radio

DJ setlist planning tool + music ecosystem hub. Browse a curated artist/track library, filter by channel/vibes/BPM, preview tracks via YouTube/SoundCloud, build setlists with harmonic mixing, track new releases, and manage a discovery crate.

**Stack:** Next.js 16 + React 19 + TypeScript + Tailwind CSS v4 + DuckDB WASM + YouTube IFrame API

**Live:** [radio.pyaarproject.org](https://radio.pyaarproject.org) (visitors get the channels, monthly playlists, NTS, TV and set pages, the library needs a login; the old pyaar-radio.vercel.app URL still resolves)

### Channels and the radio universe (Dec 2026)

The **Channels** tab is the heart of the app, grouped into
Mine (Pyaar Records, every monthly playlist), Artist crates, Labels, NTS shows and Feeds. Each
channel is a YouTube Music playlist on the Pyaar.Records account (name ends ` [radio]`; NTS shows
also ` [nts]`), plus SoundCloud fallbacks for songs YouTube Music doesn't have. Label and show
channels carry an info card (bio). `/radar` has Artists and Labels lanes, with releases that play
inline.

Current counts (artists, songs, albums, playlists, channels) are in [`docs/STATUS.md`](docs/STATUS.md), which
is regenerated after every job. No other doc quotes a count.

| Start here | For |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Index of every doc, the rules, and where things are |
| [`docs/STATUS.md`](docs/STATUS.md) | Generated: counts and what needs attention |
| [`docs/radio-system.md`](docs/radio-system.md) | How it all works, with diagrams: Crate Maker, agents, jobs, audit, playback |
| [`docs/discovery.md`](docs/discovery.md) | Discovery lanes, recipes, refresh model, channel registry |
| [`crates/README.md`](crates/README.md), [`crates/audit/README.md`](crates/audit/README.md) | Crate pipeline; monthly coverage audit, SoundCloud fallback, removal path |
| [`sources/`](sources/) | Collectors: labels (Bandcamp / Discogs), NTS shows, feeds |
| [`data/channel-manifests/`](data/channel-manifests/) | Every song in every channel as CSV (rebuild-from-scratch record) |
| [`workers/gh-cron/README.md`](workers/gh-cron/README.md) | Cloudflare backstop that re-runs a daily job GitHub skipped |

Rules every agent follows: Crate Maker (Notion) is the source of truth; YouTube Music writes
are add-only and one writer at a time (`concurrency: ytmusic` in Actions, `scripts/ytm_lock.py`
on the Mac); new crates only via `crates/approved_crates.json`; labels and NTS shows come from
collectors, never crate toggles; this repo is public, so no private data.

---

## The Pyaar Music Ecosystem

> **How the whole system works, with diagrams** (Crate Maker, agents, jobs, channels, playback): see [`docs/radio-system.md`](docs/radio-system.md).
>
> **How discovery works end to end** (radar, label/show/community channels, DJ crates, recipes, refresh model, agent-agnostic research): see [`docs/discovery.md`](docs/discovery.md).

```
Pyaar Crate (discover)         Pyaar Core (enrich)
  /crate — artists to explore    ~/03-music-audio/pyaar-core/
  crate.csv — candidates         hydrate_bpm.py, hydrate_release_date.py, hydrate_metadata.py
        │                               │
        │  promote                      │  BPM, key, release date
        ▼                               ▼
┌─────────────────────────────────────────────────┐
│              Pyaar Radio (this repo)             │
│                                                  │
│  artists.csv (curated artists)                   │
│  masterlist.csv (every song)                     │
│  albums/ (saved albums as JSON + albums.csv)     │
│  playlists/ (every playlist as JSON)             │
│                                                  │
│  Daily sync: GitHub Actions, about 3:20 AM EST   │
│  └─ sync_liked.py → sync_albums.py →            │
│     sync_playlists.py → commit + push            │
│                                                  │
│  Pyaar Radar (track releases)                    │
│  /radar — new releases from curated artists      │
│  Monthly scan: 1st of each month via Actions     │
└─────────────────────────────────────────────────┘
        │
        │  Vercel auto-deploys
        ▼
  radio.pyaarproject.org: the DJ tool
```

| Project | Location | What | Page |
|---------|----------|------|------|
| **Pyaar Radio** | This repo | DJ tool — browse, mix, play, share | `/` |
| **Pyaar Radar** | `radar/` in this repo | Release tracking + triage | `/radar` |
| **Pyaar Crate** | `crate.csv` + `/crate` page | Discovery holding zone | `/crate` |
| **Pyaar Core** | `~/03-music-audio/pyaar-core/` | Hydration scripts (BPM, genres) | CLI only |

---

## Features

### Radio (`/`)
- Curated artists with genre/mood/samay metadata
- Genre-first filter (genre and mood from `vibes`), desi, samay (Day/Night), BPM range
- Radio mode: BPM-aware, key-compatible shuffle play
- YouTube + SoundCloud playback with volume persistence (see [Playback](#playback))
- Setlist builder: drag-and-drop, Camelot key transitions, import/export CSV
- Sidebar (setlist / crates / Recently Played): hide it with **Sidebar ▶** in its header, bring it back from the thin tab on the right edge; remembered per browser. Recently Played rows play on click
- Albums tab: **All songs** lists every song from the albums matching the current search and genre filter as one list; **▶ Shuffle** plays them at random and Next stays inside them (first 300 albums of a filter)
- In song lists (Liked, albums, sections) and the player bar, clicking an **artist** opens the Albums tab narrowed to the albums I have saved by them, and clicking an **album** opens that album; if nothing is saved, a short message says so. The header has a **Radar** link
- Every YouTube Music playlist behind a channel has a **description** saying what it is, what it sounds like (its most common genres), how it was curated, and its radio link. `scripts/playlist_descriptions.py` writes them (dry run by default; `--apply` under `scripts/ytm_lock.py`); run it again after adding a channel
- Song lists show a small cover, hide the BPM / Key columns when no song has them, and mark the playing song with a grey band
- Every channel carries a **How this was curated** note (the info button on a card, or the button inside a channel): where its songs come from, the rule that lets a song in, what the last build did, and how to refresh it. Written by `scripts/channel_curation.py` from the collector state and, for artist crates, the Evidence column of the Crate Maker Inspo files; rebuilt by the crate and source jobs
- **Two themes**, switched with the Cream / Dark button in the header and remembered per browser: Dark (the original near-black and red, Rajdhani) and Cream (the Pyaar brand: Kasavu cream, charcoal, madder red, Karma + General Sans). Both run off one set of colour tokens in `src/app/globals.css`; components never use a hex value
- Channels tab: search (name, description, and how the channel was curated), filter by Monthlys / Artists / Labels / NTS shows / Other and by "updated in the last 30 days", cards or a compact list, order by default, A to Z, recently updated or most songs; remembered per browser
- Tamil and Ambient sections with dedicated accent colors (Downtempo is a channel)
- Pyaar.TV: channel surfer with 85 YouTube channels
- Mobile: swipe to add/play, collapsible filters, responsive layout

### Playback

How a song starts, and what plays next. Code: `src/components/youtube-player.tsx` (the
player) and the "next / previous" block in `src/app/page.tsx`.

**What "Next" plays.** Next, Previous, the `N` key, the lock-screen buttons and the
automatic advance at the end of a song all follow one rule, in this order:

| The song was started from | Next plays | Previous plays |
|---|---|---|
| A setlist (including a playlist loaded from the picker) | the next row; stops at the end | the row before |
| A channel | the next song of the channel's shuffle; reshuffles at the end | the one before in the shuffle |
| A list: Liked, an album, Tamil, Ilaiyaraaja, Ambient, a SoundCloud or NTS grid | the next row **as shown on screen** (search and sort included), wrapping round | the row before |
| An artist page, search results, the filtered Tracks view, Albums ▶ Shuffle | a random song from that same list | the last one played from it |
| Anywhere else, Radio on | BPM and key matched pick from the artists in view | the last song played |
| Anywhere else, Radio off | a random pick (nothing plays automatically at the end) | the last song played |

With Radio on inside a list, the pick is BPM-matched but stays inside the list. A song
started from somewhere else ends the list/channel/setlist run.

**Speed.**
- Two hidden YouTube players are created when the page loads, so the first song does not
  wait for YouTube's player script.
- One second into a song the page works out what comes next and the second player buffers
  it, muted. On Next the two players swap, which takes about 0.1 s instead of about 1 s.
  Turn the buffering off with `localStorage["pyaar-preload"] = "0"` (saves data).
- Radio picks read from a `radio_pool` DuckDB table (the songs of the artists in view),
  built once per artist set, so choosing the next song takes milliseconds instead of
  re-matching every curated artist's name against the masterlist each time.
- A song with no stored Video ID is searched for at play time (`/api/search-yt`, about
  1 s). Answers are cached for a week at Vercel's CDN and in the browser
  (`localStorage["pyaar-yt-search"]`). `scripts/resolve_video_ids.py` removes the search
  for good by writing the ID into the masterlist (see Automation).
- **The song library loads only when it is needed.** DuckDB and the masterlist are the
  biggest downloads on the site (about 8 MB compressed for the engine alone), so a visit to
  Channels, NTS, SoundCloud, TV or Liked does not fetch them. They start on the first
  query (search, an artist, an album, a genre filter on Liked), on the first radio pick, or
  1.5 s after Browse, Albums or Setlists has settled (skipped when the browser asks to save
  data). See `warmMasterlist()` in `src/lib/duckdb.ts`.
- The artist grid and its filters read `artists.json` (`src/lib/artist-filter.ts`), and the
  first radio pick reads `radio-seed.json`. Both are written at build time by
  `scripts/build-parquet.mjs`, so after editing `artists.csv` locally restart `bun run dev`.
  Channels marks liked songs from `liked-ids.json` (`scripts/build-liked-ids.mjs`).
- The DuckDB engine and `masterlist.parquet` are requested with a `?v=` version tag and
  cached for a year (`next.config.ts`); the tag changes when the package or the data does.

**When a song cannot be played** (removed, blocked from embedding, not found on YouTube or
SoundCloud): the player shows "Not found" for about a second and moves on as if the song
had ended. After 5 failures in a row it stops, so a dead network does not spin forever.

**Lock screen / headset.** Title, artist, cover, play, pause, next, previous, seek and the
progress position are all set (Media Session API). Bandcamp and Mixcloud embeds cannot be
controlled from outside, so play/pause and seek do nothing for those.

**Bandcamp-only songs.** Masterlist rows with Source = Bandcamp and no Video ID play in
Bandcamp's own embedded player, which appears in the player bar. That embed has no
autoplay and cannot be controlled or watched from the page, so:
- you press play inside it (the bar says so); the page notices the press and starts the
  progress bar and the end-of-song timer from the song's known length;
- if play is not pressed within 30 s, playback moves on, so radio or a channel does not
  sit silent;
- pausing inside the embed is not seen: the timer keeps running;
- a song with no Duration in the masterlist does not advance by itself (press Next).

The track IDs come from `scripts/resolve_bandcamp_ids.py` (Bandcamp's public search;
title, artist and version must match) and live in `public/data/bandcamp-ids.json`. The
build copies them into the parquet's "Bandcamp ID" column; `masterlist.csv` is not
touched. A Bandcamp song that also has a Video ID plays from YouTube instead.

```bash
python scripts/resolve_bandcamp_ids.py            # dry run
python scripts/resolve_bandcamp_ids.py --apply    # write public/data/bandcamp-ids.json
```

### Who sees what
Visitors get the **channels** (Ambient and Tamil among them), every **monthly playlist**, the
**NTS** tab, **TV** and the **set pages** (`src/components/public-home.tsx`). Everything else needs
the owner's login at `/login`: Browse, search, Liked, Albums, Setlists, radio, every other playlist,
the SoundCloud tab, Radar, Crate, Throughlines, and the data files and API routes behind them.

- `src/lib/access.ts` holds the rules and `src/middleware.ts` applies them to every request,
  files in `public/` included. It is an **allow list**: a new page or data file is private until
  it is added there
- Playlist files: visitors can read the ones behind a channel and the monthly ones, which the
  Channels tab lists under **Monthlys**, newest first. `scripts/build-public-data.ts` works the
  list out on every build, so a new channel or month becomes public by itself. Visitors asking
  for `/playlists/_index.json` get a copy that names only those
- Tamil has no playlist, so the same script turns `tamil.csv` into its channel. Visitors who open
  `/ambient` or `/tamil`, which also hold library songs or tools, are sent to the channel
- `/login` also logs you out, which shows the site as visitors see it
- This locks the site, not the GitHub repository: while that is public, the same files can be read there

### Sets (`/sets`, `/sets/<slug>`)
- One shareable page per recorded mix: cover, Mixcloud's player, description, the artists or the tracklist, and a **Copy link** button. Links show a preview (title, description, cover) when shared
- `/sets` lists them all; the header has a **Sets** link
- To add one: upload the mix to Mixcloud, then add an entry to `src/lib/sets.ts`. Give it a `tracklist` and the page shows that instead of the "Featuring" line
- The mix plays only in Mixcloud's player on that page: it does not join the radio queue

### Radar (`/radar`)
- Weekly scan of all curated artists for new albums/EPs
- DuckDB state tracks every known album, so only new releases alert
- Triage UI: Save (adds to YT Music library) or Skip
- Filters: albums/EPs only (no singles), 2024 onward only (no old rereleases)
- CLI: `python -m radar release`, `python -m radar release --save`
- See `radar/README.md` for full docs

### Crate (`/crate`)
- Discovery holding zone for artists/albums you want to explore
- Add via UI or CLI: `python -m radar crate add "Artist" --source "NTS"`
- Promote (ready for artists.csv) or Skip
- Feeds from: SoundCloud finds, NTS sets, friend recommendations, Radar discovery (future)

---

### Terminal radio (`cli/`)
- The channels, playable from a terminal: `pyaar-channels` lists every channel, you pick one, and it plays shuffled in a full-window player in the Pyaar colors with a seek bar, volume meter and playlist (`Space` pause, `n` / `p` next / previous song, arrows for volume, `c` change channel, `q` quit)
- The list opens with the starred channels (★): this month's playlist, Pyaar Records (Cumulative), then the ones starred from the owner's terminal with Ctrl-S, which are saved in `public/data/starred.json` so everyone's list shows them
- A visualizer under the playing song: `v` switches between bars, mirror, wave, ring, scope, flame, rain and off; `t` switches colors; `[` and `]` line the picture up with the sound
- Anyone can install it: `curl -fsSL https://radio.pyaarproject.org/cli/install.sh | sh`
- The site serves the installer and the program (`/cli/install.sh`, `/cli/pyaar-channels`), copied from `cli/` on every build
- It reads the channel list and songs live from the site and streams from YouTube; nothing is downloaded and no login is used
- The only record of use is an anonymous daily count kept by the `workers/cli-ping` Cloudflare Worker (see `cli/README.md`)

## Data

| File | Holds | Updated by |
|------|-------|------------|
| `public/data/masterlist.csv` | every song | Daily sync from YT Music; `resolve_video_ids.py` fills missing Video IDs |
| `public/data/artists.csv` | curated artists | Manual edit |
| `public/data/masterlist.parquet`, `artists.json`, `radio-seed.json` | build output (gitignored) | `scripts/build-parquet.mjs` on every build |
| `public/data/liked-ids.json` | build output (gitignored): Video IDs of the liked songs | `scripts/build-liked-ids.mjs` on every build |
| `public/data/albums.csv` | saved albums | Generated by `sync_albums.py` |
| `albums/_index.json` + `*.json` | one JSON per saved album | Daily sync |
| `public/playlists/_index.json` + `*.json` | one JSON per playlist | Daily sync |
| `public/data/crate.csv` | Discovery candidates | Manual / CLI / UI |
| `public/data/radar-alerts.json` | Release alerts | `python -m radar release` |
| `radar/state.db` | Radar DuckDB state | Radar CLI (gitignored) |

### masterlist.csv columns

| Column | Source | Safe to edit |
|--------|--------|:---:|
| Track Name, Artist Name(s), Album Name | YT Music | No |
| Liked, Playlist 1-5, Playlist Count, Video ID | YT Music | No |
| Genres, Popularity, Release Date, Instrumentalness | Spotify hydration | Yes |
| Tempo, Key | Audio analysis (essentia) | Yes |
| Tags | YT Music playlists | Yes |
| Soundcloud ID, Source | Manual | Yes |

### artists.csv columns

| Column | Format | Example |
|--------|--------|---------|
| artist | text | `Flying Lotus` |
| aliases | pipe-separated | `FlyLo\|Steven Ellison` |
| channel | Rave/Rap/Soul | `Rave` |
| samay | Day/Night/Day/Night | `Night` |
| desi | Desi/Non-Desi | `Non-Desi` |
| vibes | pipe-separated | `Bass\|Psych\|Future Beats` |
| bpm_low, bpm_high | number | `80`, `170` |

---

## Automation

Every job, its schedule and what it writes, is in one table:
[`docs/radio-system.md` section 6](docs/radio-system.md#6-jobs-and-schedules). The sections
below describe the main ones.

### Daily (GitHub Actions, about 3:20 AM EST, started by the Cloudflare Worker)

`.github/workflows/sync-masterlist.yml`

1. Sync masterlist (liked + monthly playlists + library albums)
2. Sync albums to JSON + generate `albums.csv`
3. Sync all playlists to JSON
4. Commit + push → Vercel auto-deploys

### Weekly (GitHub Actions: Mondays, 9 AM EST)

`.github/workflows/radar-scan.yml`

1. Scan all curated artists for new releases
2. Export triage list to `radar-alerts.json`
3. Commit + push → triage at `/radar`

### Monthly (GitHub Actions — 1st of month)

`.github/workflows/sources.yml` — the **playlist-source framework**. Each source
scrapes some corner of the net into one YT Music playlist (named with a trailing
`[sync]`), idempotently. pi.fyi listening threads and the Tempa label discography
are the first two; adding another is a ~40-line adapter plus a registry row. See
[`docs/sources/`](docs/sources/README.md).

Every `[sync]`-marked playlist (the 2 scraped here + the artist inspo sets synced
by the Crate Maker agent) surfaces in the app's **Channels** tab for browse-to-
curate (click a channel, play its songs, ♥ add to Liked), registered in
[`public/data/channels.json`](public/data/channels.json). Framework tests:
`python sources/test_sources.py` (CI: `test-sources.yml`).

### On drive mount (LaunchAgent)

`com.pyaar.sync-monthlys` fires `sync_monthlys.sh` on drive mount: live-fetches
month-named YT Music playlists and downloads missing tracks to
`PYAAR.Radio/Monthlys/` (additive only). See
[`docs/playlist-folder-sync.md`](docs/playlist-folder-sync.md) for the full
chain, operations, troubleshooting, and the planned any-playlist / two-way sync
design.

**Any playlist → any folder.** `scripts/sync_folder.py <playlistId> "<folder>"`
downloads a playlist into an arbitrary Lexar folder as `Artist - Title.mp3`
(additive, no numbering). `scripts/setlist_sync_map.json` registers
playlist→folder mappings and `scripts/sync_setlists.py [--only ID | --auto-only]`
drives them; entries flagged `autoMount` are re-synced by the
`com.pyaar.setlist-automount` LaunchAgent on drive mount (so an interrupted sync
resumes on reconnect). Private/self-made playlists resolve via `browser.json`
(ytmusicapi) when yt-dlp can't list them. As a safety net, a sync skips a folder
that is already full but where a large fraction of the playlist doesn't match by
name (filled by another pipeline under different filenames) — override with
`--force`. Folders can be moved freely: on auto-mount a mapping whose recorded
path is missing is skipped (the old path is never re-created); update its `folder`
in `setlist_sync_map.json` to resume syncing at the new location.

> yt-dlp downloads need a **current** binary — a stale one 403s. Keep it updated
> (`brew upgrade yt-dlp`). For headless/launchd runs a keychain-independent
> `~/.config/pyaar-radio/yt-cookies.txt` (exported via
> `yt-dlp --cookies-from-browser chrome --cookies <path> --skip-download <url>`)
> is used as a throttle fallback when present.

### On demand: fill in missing Video IDs

`.github/workflows/resolve-video-ids.yml` runs `scripts/resolve_video_ids.py`. Many older
masterlist rows have no Video ID, so the app has to search YouTube
when you press play. The script looks each song up once on YouTube Music with the
channel sources' match gate (`sources/core.py`: title, artist and version must all
match) and writes the ID into `masterlist.csv`. Liked songs and songs in the most
playlists go first. Misses are kept in `data/video-id-misses.json` and retried after
90 days.

```bash
python scripts/resolve_video_ids.py --limit 200           # dry run: prints what it would write
python scripts/resolve_video_ids.py --limit 200 --apply   # write into masterlist.csv
gh workflow run resolve-video-ids.yml -f limit=500 -f apply=true
```

Manual only, and a dry run unless `apply` is set. It only searches YouTube Music; nothing
is liked or added.

### Auth

Both workflows use YT Music browser cookies stored as `YTMUSIC_BROWSER_AUTH` GitHub Secret. Cookies last ~2 years. See `CLAUDE.md` for refresh steps.

---

## Testing

| Test | What it covers | Run |
|---|---|---|
| `tests/e2e/smoke.py` | **Playback in a real browser**: first sound from an autoplay link, Next speed, Next / Previous stay in the list or channel, unplayable songs are skipped, albums list and play in album order, Albums "All songs" + Shuffle, Bandcamp's player, sidebar hide/show, channel filter, and that visitors get the channels but not the library | `uv run --with playwright python tests/e2e/smoke.py` (live site), or add `http://localhost:3000` for a local build |
| `sources/test_sources.py` | Collector framework: match gate, parsing, wiring, channel registry | `python sources/test_sources.py` (CI) |
| `tests/test_invariants.py` | The house rules as checks (one writer queue, add-only playlists, approved crates) | `python tests/test_invariants.py` (CI) |
| `tests/test_matchers.py` | Song matcher against a golden list | `python tests/test_matchers.py` (CI) |

Run the smoke test after any change to `src/app/page.tsx` or `src/components/youtube-player.tsx`.
It needs Google Chrome and the internet, takes about 4 minutes, and exits 1 on a failure.
Set `ADMIN_TOKEN` in the environment to test the library on the deployed site (without it only
the two visitor checks run).
`--only liked,channel` runs some checks, `--headed` shows the browser. Run it from a laptop:
YouTube refuses to play for a GitHub-hosted browser, so the Actions job ("Browser smoke
test", manual) runs only the visitor checks and the five that need no YouTube sound (album order,
Albums All songs + Shuffle, Bandcamp, sidebar, channel filter; these five need the secret).

## Environment variables and secrets

The one list. Nothing here is committed; local copies live in `~/Projects/.secrets/secrets.env`
and `.env.local` (gitignored).

**App (Vercel project settings)**

| Variable | Needed | What it does |
|---|---|---|
| `GITHUB_DISPATCH_TOKEN` | yes, for `/radar` Refresh / Apply and the channel ♥ | Fine-grained token (Actions read/write, Contents read/write on this repo) the server uses to start workflows and commit picks. Also used by the Cloudflare worker |
| `ADMIN_TOKEN` | **yes** | The owner's password. Log in once per browser at `/login` (`pyaar-admin` cookie, a year) to get the library and the write routes. **Unset on the deployed site = nobody can log in and the library stays hidden.** Not needed by `bun run dev`. A change takes effect on the next deployment |
| `SITE_PASSWORD` | optional | Set = even the public part asks for this password at `/login` (`pyaar-auth` cookie), which also stops the terminal radio. Unset = the public part is open |
| `GITHUB_REPO` | optional | `owner/name` the dispatch helper targets; defaults to this repo |
| `NEXT_PUBLIC_RADAR_LABELS` | optional | `0` hides the Labels tab on `/radar`. Shown by default |
| `NEXT_PUBLIC_DUCKDB_V`, `NEXT_PUBLIC_DATA_V` | set by the build | Cache tags for the DuckDB engine and the masterlist parquet (`next.config.ts`). Never set by hand |

**GitHub Actions secrets**

| Secret | Used by | What it is |
|---|---|---|
| `YTMUSIC_BROWSER_AUTH` | every job that talks to YouTube Music | Contents of `browser.json` (browser cookies, last about 2 years; refresh steps in `CLAUDE.md`) |
| `ADMIN_TOKEN` | `smoke.yml` | Same value as in Vercel, so the smoke test can log in. Without it the library checks are skipped |
| `NOTION_API_TOKEN` | `crates.yml`, `crate-audit.yml`, `sources.yml` | Reads and writes the Crate Maker page |
| `DISCOGS_KEY`, `DISCOGS_SECRET` | `sources.yml`, `enrich-genres.yml`, `crate-audit.yml` | Discogs app credentials (60 requests/min) |
| `DISCOGS_TOKEN` | `enrich-genres.yml` | Optional personal token; the key/secret pair is used when it is absent |
| `LASTFM_API_KEY` | `enrich-genres.yml` | Artist tags as the genre fallback |
| `NTS_REFRESH_TOKEN` | `sync-nts.yml` | Signs in to NTS to read saved episodes |

**Script switches (environment, all optional)**

| Variable | Used by | Effect |
|---|---|---|
| `PYAAR_V1_ROOT`, `PYAAR_V3_ROOT` | `pyaar_drives.py` | Override the drive paths in `~/.config/pyaar-sync/drives.json` |
| `PYAAR_UA` | collectors | User-Agent string for outside requests |
| `PYAAR_NO_SOULSEEK` | download scripts | Skip Soulseek, go straight to the fallback |
| `RETRY_MISSES` | `sources/` | Search again for songs that missed last time |
| `SOURCES_WATCHDOG_MIN` | `sources/` | Minutes before a collector run gives up |
| `DRY` | several scripts | Preview without writing |

**Cloudflare worker `pyaar-radio-gh-cron`:** secret `GITHUB_TOKEN` (set with `wrangler secret put`), vars `REPO` and `WATCH` in `workers/gh-cron/wrangler.toml`.

## Development

```bash
bun install
bun run dev          # localhost:3000

# Python (for radar + sync scripts)
uv venv && uv pip install duckdb ytmusicapi
```

### Radar CLI

```bash
.venv/bin/python -m radar seed              # Seed known albums
.venv/bin/python -m radar release           # Scan for new releases
.venv/bin/python -m radar release --save    # Scan + save to YT Music
.venv/bin/python -m radar report            # View alert history
.venv/bin/python -m radar crate             # List crate entries
.venv/bin/python -m radar crate add "Artist" --source "NTS"
.venv/bin/python -m radar query "SELECT ..."
```

### Manual sync

```bash
python sync_liked.py --yes          # Sync masterlist
python sync_albums.py               # Sync albums + generate albums.csv
python sync_playlists.py            # Sync playlists
```

### Hydration (via Pyaar Core)

```bash
cd ~/Documents/Projects/03-music-audio/pyaar-core
.venv/bin/python hydrate_bpm.py --vault-only     # BPM + key
cd ~/Documents/Projects/01-web-apps/pyaar-radio
python hydrate_release_date.py --apply           # Release Date from album JSONs (no API)
LASTFM_API_KEY=<key> python hydrate_metadata.py --apply --vault-only  # Genres (Last.fm) + Popularity (YT Music)
# Note: hydrate_spotify.py removed 2026-04-27 — Spotify Premium required on dev account
#       hydrate_metadata.py replaces the Genres + Popularity portions using Last.fm + ytmusicapi
```

---

## File Structure

```
pyaar-radio/
├── src/app/
│   ├── page.tsx              # Main Radio page
│   ├── radar/page.tsx        # Radar triage page
│   ├── sets/                 # Recorded mixes (list + one page each; data in src/lib/sets.ts)
│   ├── crate/page.tsx        # Crate discovery page
│   ├── tv/                   # Pyaar.TV
│   └── api/
│       ├── radar/triage/     # Save/dismiss radar alerts
│       ├── crate/            # Add/promote/skip crate entries
│       ├── search-yt/        # YouTube search proxy
│       └── search-sc/        # SoundCloud search proxy
├── src/components/           # UI components
├── src/lib/                  # DuckDB, queries, types, camelot
├── radar/                    # Pyaar Radar module (Python)
│   ├── __main__.py           # CLI entrypoint
│   ├── db.py                 # DuckDB schema + seed
│   ├── release.py            # Release detection
│   ├── crate.py              # Crate management
│   └── state.db              # DuckDB state (gitignored)
├── cli/                      # Terminal radio (pyaar-channels) + installer
├── workers/cli-ping/         # Use counter for the terminal radio
├── public/data/              # CSVs + JSON data
├── albums/                   # Album JSONs
├── public/playlists/         # Playlist JSONs
├── sync_liked.py             # Daily masterlist sync
├── sync_albums.py            # Daily album sync + albums.csv
├── sync_playlists.py         # Daily playlist sync
└── .github/workflows/        # Daily sync + monthly radar
```

**Runtime:** Bun | **Deploy:** Vercel (auto on push to `main`) | **Python:** uv venv
