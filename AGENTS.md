# AGENTS.md: Pyaar Radio

Entry point for any coding agent (and any human) working in this repo. It says what the
project is, the rules that must not be broken, and where every piece of documentation
lives. Detail is in the linked docs, not here.

## What this is

A personal music library and radio at [radio.pyaarproject.org](https://radio.pyaarproject.org).
A Next.js app (run with Bun) reads static data files committed to this repo; scheduled jobs
(GitHub Actions) keep those files in step with a YouTube Music account, NTS, SoundCloud and
a Notion page called Crate Maker. Pushing to `main` deploys (Vercel).

- **Counts** (artists, songs, albums, playlists, channels): only in
  [`docs/STATUS.md`](docs/STATUS.md), generated. Do not write a count into any other doc.
- **Jobs and schedules:** only in [`docs/radio-system.md` section 6](docs/radio-system.md#6-jobs-and-schedules).
- **Environment variables and secrets:** only in [`README.md`](README.md#environment-variables-and-secrets).

## Rules

1. **This repo is public.** Never commit private data (tokens, cookies, emails, Instagram
   follows). `browser.json` and `.env*` are gitignored; keep it that way.
2. **YouTube Music writes are add-only and one at a time.** In workflows use
   `concurrency: ytmusic`; on the Mac run writers through `python scripts/ytm_lock.py run -- <command>`.
3. **Removals from playlists** only through `crates/audit/quarantine.py`, for rows the owner approved.
4. **`artists.csv` is the gatekeeper.** Add an artist there before importing their songs.
   Never bulk-import songs by artists that are not in it.
5. **Synced columns of `masterlist.csv` are not hand-edited** (Track Name, Artist Name(s),
   Album Name, Liked, Playlist 1-5, Playlist Count, Video ID). Exception:
   `scripts/resolve_video_ids.py` fills in an empty Video ID.
6. **New artist crates** only through `crates/approved_crates.json`. Labels and NTS shows
   are collector sources in `sources/sources.json`, never crate toggles.
7. **Playback:** start a song from a list with `playInList(track, list, random, label)` in
   `src/app/page.tsx`, never a bare `setNowPlaying`, or Next will leave the list. After any
   change to that file or the player, run `tests/e2e/smoke.py`.
8. **Colour:** style with the tokens in `src/app/globals.css` (`bg-surface`, `text-muted`, `border-border`, `bg-accent` ...), never a hex value, so both themes keep working. Check a change in both Dark and Cream.
9. **Writing:** no em dashes anywhere (docs, comments, commit messages).
   `sources/test_sources.py` enforces this for the channel files.
10. **Update the docs with the change.** Feature or data change: `README.md`. Radar: `radar/README.md`.
   A new job: the table in `docs/radio-system.md` section 6. A new env var: the table in `README.md`.

## Run it

```bash
bun install
bun run dev            # localhost:3000 (builds the parquet + seed files first)
bun run build          # production build
bunx tsc --noEmit -p . # type-check
python sources/test_sources.py   # framework tests (also run in CI)
uv run --with playwright python tests/e2e/smoke.py   # playback in a real browser (live site; add a URL for local)
```

Python scripts use the repo `.venv` (`uv venv && uv pip install -r requirements.txt`).
YouTube Music scripts need `browser.json` at the repo root (see `CLAUDE.md`, "Refreshing auth").

## Where things are

| Path | What |
|---|---|
| `src/app/page.tsx` | The whole main app (every tab, the queue, next / previous rules) |
| `src/components/youtube-player.tsx` | The player: two YouTube players, SoundCloud, Mixcloud, Bandcamp |
| `src/lib/duckdb.ts`, `src/lib/queries.ts` | In-browser database load and every SQL query |
| `src/app/radar/`, `src/app/api/` | Radar pages; server routes (search, radar, likes, login) |
| `scripts/build-parquet.mjs` | Build step: masterlist parquet, Bandcamp IDs, track numbers, `artists.json`, `radio-seed.json` |
| `scripts/build-liked-ids.mjs` | Build step: `liked-ids.json`, the liked songs' Video IDs for the Channels tab |
| `public/data/` | Data the app reads (masterlist, artists, albums, channels, NTS, SoundCloud, TV) |
| `albums/`, `public/playlists/` | One JSON per saved album / per playlist |
| `sync_*.py` (root) | YouTube Music sync scripts run by the daily job |
| `radar/` | New-release scanner (CLI + state) |
| `crates/`, `sources/` | Crate Maker pipeline; label / NTS / feed collectors |
| `data/` | Channel manifests, quarantine list, lookup misses |
| `scripts/channel_curation.py` | Writes each channel's "how this was curated" note into `channels.json` (do not hand-edit `curation`) |
| `workers/gh-cron/` | Cloudflare worker that re-runs a job GitHub skipped |
| `pull`, `uplift`, `v1_sync.py`, `sync_usb.py` | Lexar drive tools (local only, not part of the web app) |

## Documentation index

**Reference (kept current)**

| Doc | Covers |
|---|---|
| [`README.md`](README.md) | Features, playback behaviour, data files, automation, env vars, file tree |
| [`CLAUDE.md`](CLAUDE.md) | Operating manual: sync scripts, auth refresh, drive model, "when the owner says X" table, radar triage |
| [`DESIGN.md`](DESIGN.md) | Visual design: colours, type, components |
| [`docs/radio-system.md`](docs/radio-system.md) | How the system works, with diagrams; the jobs table |
| [`docs/discovery.md`](docs/discovery.md) | Discovery lanes, recipes, refresh model, channel registry |
| [`docs/cross-platform-hub.md`](docs/cross-platform-hub.md) | NTS and SoundCloud tabs, how a new source is added |
| [`docs/playlist-folder-sync.md`](docs/playlist-folder-sync.md) | Playlists to folders on the Lexar drive |
| [`docs/pyaar-tv-requirements.md`](docs/pyaar-tv-requirements.md) | Pyaar.TV (`/tv`) |
| [`docs/sources/`](docs/sources/README.md) | The playlist-source framework and each source |
| [`radar/README.md`](radar/README.md) | Radar CLI and triage |
| [`crates/README.md`](crates/README.md), [`crates/AGENTS.md`](crates/AGENTS.md), [`crates/audit/README.md`](crates/audit/README.md) | Crate pipeline and monthly audit |
| [`workers/gh-cron/README.md`](workers/gh-cron/README.md) | The cron backstop worker |

**Generated (do not edit)**

| Doc | Made by |
|---|---|
| [`docs/STATUS.md`](docs/STATUS.md) | `scripts/build_status.py`, after every job |
| `docs/diagrams/*.png` | rendered from the `.mmd` files beside them |

**Plans and specs (each opens with a dated status line)**

| Doc | State |
|---|---|
| [`docs/SPEC-multi-playlist-shuffle.md`](docs/SPEC-multi-playlist-shuffle.md) | built |
| [`docs/pyaar-records-SPEC.md`](docs/pyaar-records-SPEC.md), [`docs/pyaar-records-DESIGN.md`](docs/pyaar-records-DESIGN.md) | part built (`/radar/records` not built) |
| [`docs/v1-rekordbox-sync-DESIGN.md`](docs/v1-rekordbox-sync-DESIGN.md) | not built |
| [`docs/channel-removal-plan.md`](docs/channel-removal-plan.md) | not executed, out of date |
