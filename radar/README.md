# Pyaar Radar

Release tracking for curated artists. Detects new albums/EPs and saves them to your YT Music library.

## Setup

```bash
cd ~/Documents/Projects/01-web-apps/pyaar-radio
uv venv && uv pip install duckdb ytmusicapi
```

Requires `browser.json` in the repo root (YT Music auth cookies). See main CLAUDE.md for refresh steps.

## Commands

```bash
# Scan all curated artists, report new releases
.venv/bin/python -m radar release

# Scan + auto-save new albums to YT Music library
.venv/bin/python -m radar release --save

# Check a single artist
.venv/bin/python -m radar release --artist "Flying Lotus"

# Full discography audit — flags every album not already in your library
.venv/bin/python -m radar audit

# Audit a single artist, only flag gaps from 2010+
.venv/bin/python -m radar audit --artist "Flying Lotus" --since 2010

# Audit + auto-save every gap (use sparingly — can save hundreds)
.venv/bin/python -m radar audit --save

# Classify audit_gap rows by signal quality (read-only report)
.venv/bin/python -m radar classify

# Bulk-dismiss derivative/compilation/themed_comp rows (clear noise)
.venv/bin/python -m radar classify --dismiss

# Dismiss every row from known label-channel artists (RAAJA BEATS, CHOR BAZAAR)
.venv/bin/python -m radar classify --dismiss-label-channels

# Verify new alerts are real official albums (Discogs + MusicBrainz cross-check)
.venv/bin/python -u -m radar verify

# Verify only the 40 most recent new alerts (default limit is 80)
.venv/bin/python -u -m radar verify --limit 40

# Re-check alerts that already have a verdict, or a single artist
.venv/bin/python -u -m radar verify --reverify
.venv/bin/python -u -m radar verify --artist "Kokoroko"

# Drop alerts you've ALREADY liked in YT Music from the queue (run sync_albums.py first)
.venv/bin/python sync_albums.py            # refresh albums/_index.json from current library
.venv/bin/python -u -m radar reconcile     # mark matching 'new' alerts as 'saved'
.venv/bin/python -u -m radar reconcile --exact   # browseId-only match (no title fuzzy)

# Seed known albums from albums/*.json (first run or reset)
.venv/bin/python -m radar seed

# View release alert history
.venv/bin/python -m radar report

# Ad-hoc DuckDB query against state
.venv/bin/python -m radar query "SELECT artist, COUNT(*) FROM known_albums GROUP BY artist ORDER BY 2 DESC LIMIT 10"

# Health check (deployed reachable + local/deployed parity + last scan): the Pando entrypoint
.venv/bin/python -m radar doctor
.venv/bin/python -m radar doctor --json   # machine-readable for Pando
```

## Verification (Deezer)

`radar verify` cross-checks each new alert against the Deezer catalog before you
triage, so you're not adding soundtracks / deluxe re-issues / phantom releases to
the library. It tags every alert one of three ways (persisted to `release_alerts`,
exported to `radar-alerts.json`, rendered as a badge in the `/radar` UI):

| Verdict | Badge | Meaning |
|---------|-------|---------|
| `verified` | `✓ real` (green) | Matched a Deezer album/EP **by that artist**. Safe to add. |
| `noise` | `⚠ skip` (amber) | Local pattern says soundtrack / deluxe / live / remix / compilation. Skip per original-releases-only. Caught offline, no API call. |
| `unconfirmed` | `· new?` (neutral) | Clean title but not in Deezer's catalog for that artist — **a weak signal, not a red flag**. Some new/niche releases just aren't indexed. |

The verdict is intentionally asymmetric: a positive match is a strong confirm, a
miss is only weak evidence. Verify is scoped to recent `new` alerts (`--limit 80`
by default) and caches per-artist, so a full batch is fast (~1s/artist) and a
re-run skips already-verified rows unless you pass `--reverify`. No API key
required — Deezer runs unauthenticated.

**Why Deezer:** benchmarked 2026-07-06 (`scripts/bench_verify_sources.py`) against
Discogs and MusicBrainz on the user's own saved albums. Deezer won on both speed
and accuracy — 88% recall on known-real + 70% on the hard niche/new set, vs
MusicBrainz 60%/0% and Discogs 36%/0%, at ~1s/lookup (Discogs was ~3s). The
Discogs/MusicBrainz helpers remain in `verify.py` for the bench + as fallbacks but
are out of the verify path.

## Health check (`radar doctor`): the Pando stem entrypoint

The radar is a **Pando stem** (`pando-radar`): Pando (the main agent) taps in by
calling `radar doctor`, which reports whether the radar is healthy without running
a full scan. Pure stdlib, no creds, safe to poll on a schedule.

```bash
.venv/bin/python -m radar doctor          # human-readable
.venv/bin/python -m radar doctor --json   # for Pando (exit 0 only when status == ok)
# with ADMIN_TOKEN set it logs in and also checks that the live site serves the latest scan
```

It checks two separate axes so it never false-alarms on expected local staleness:

- **Cloud / parity (what Pando monitors):** is `radio.pyaarproject.org/radar`
  reachable; is the deployed site **serving the latest committed scan** (deployed
  `radar-alerts.json` hash == the file at `origin/main` HEAD, so a failed/lagging
  Vercel deploy shows up); did the last `radar-scan.yml` run succeed and is it
  within the weekly cadence (stale after 9 days); the alert breakdown by status +
  Deezer verdict. Parity is measured against the **commit**, not your local
  checkout.
- **Local capability (informational):** `browser.json` / `.venv` / `state.db`
  presence, and whether the local checkout is current. These only matter for
  running scans *locally*; production is the cloud Action, so `state.db` being
  gitignored + rebuilt each run is expected, and a local checkout lagging the scan
  between `git pull`s is a note, never a failure (otherwise the monitor would cry
  wolf after every weekly scan).

Top-level `status` is `ok` / `degraded` / `down` (`down` = deployed unreachable;
`degraded` = out of sync, or the weekly scan failed or went stale). The stem is
declared in `_pando/stems/pando-radar.md` and registered in the Pando registry via
`annotations.stem: "pando-radar"` on the pyaar-radio project.

> `radar doctor` (functional health of the radar) is distinct from the umbrella
> `pando doctor` (which audits every project's git backup + docs). Different tools,
> different jobs.

## Triage Frontend

```bash
bun run dev
# open localhost:3000/radar
```

Shows new releases with Save/Skip buttons and the verify badge above. Save adds the
album to your YT Music library directly (likes it via `rate_playlist`). Only works
locally (needs `browser.json`).

> **Save ≠ instantly in your albums list.** Save likes the album in YT Music now,
> but the site's artist pages read `albums/*.json`, which only refreshes on the
> nightly `sync-masterlist.yml` Action or an explicit `python sync_albums.py`. Run
> that after triaging if you want saved albums to show up right away.

The whole flow is wrapped by the **`/radar`** Claude Code skill (scan → classify
→ verify → launch triage).

## Deployed triage (fully cloud, no localhost)

The deployed `/radar` (radio.pyaarproject.org) is a real triage surface:

- **⟳ Refresh** dispatches `radar-scan.yml` (scan → reconcile → verify) in the
  cloud, then commits a fresh `radar-alerts.json`. Reload after ~15 min.
- **Save / Skip** persist in the browser (localStorage), so they no longer reset
  on reload. On localhost, Save also likes the album instantly via the API.
- **✓ Apply** commits your picks to `triage-runs/web-<ts>.json` and dispatches
  `triage-apply.yml`, which saves the albums to YT Music, no terminal needed.
- `radar-scan.yml` also runs on a **weekly** cron (Mondays), so the page stays
  fresh even without a manual refresh.

Refresh + Apply call `POST /api/radar/refresh` and `/api/radar/apply`, which
trigger the workflows via the GitHub API. **Setup (one-time):**

1. Create a **fine-grained PAT** scoped to `prahlaadr/pyaar-radio` only, with
   **Actions: Read and write** (dispatch workflows) + **Contents: Read and write**
   (commit the picks file).
2. Add it to Vercel as env var **`GITHUB_DISPATCH_TOKEN`** (all environments).
   Optionally `GITHUB_REPO` (defaults to `prahlaadr/pyaar-radio`).
3. Redeploy. The page, its data and the routes need the owner's login (`ADMIN_TOKEN`, see
   the main README), and the token stays server-side (never sent to the browser).

For local testing, put `GITHUB_DISPATCH_TOKEN=...` in `.env.local` (gitignored).

## Weekly Workflow

A GitHub Action (`.github/workflows/radar-scan.yml`) runs **every Monday at 9 AM Eastern** (and when Refresh is pressed on `/radar`):

1. Scans all curated artists for new albums/EPs
2. Exports new alerts to `radar-alerts.json`
3. Commits and pushes — Vercel deploys with updated triage list
4. Opens one triage issue: how many albums are waiting and how many this scan found first
5. If the scan fails, opens an issue labelled `sync-failure` (`triage-apply.yml` does the same)

An album keeps the `detectedAt` of the scan that first found it, read from the last committed
`radar-alerts.json`, so waiting albums don't look new every week.

Then when you're ready to triage:

```bash
bun run dev
# open localhost:3000/radar
# Save or Skip each album
```

Or save everything at once:
```bash
.venv/bin/python -m radar release --save
```

You can also trigger a scan manually from GitHub Actions → "Radar Scan" → "Run workflow".

## How It Works

1. Loads the curated artists from `public/data/artists.csv`
2. For each artist, searches YT Music for their artist page
3. Gets the latest album/EP from the albums section
4. Compares against `known_albums` table in `state.db` (DuckDB)
5. New albums get logged as `release_alerts` and exported to `public/data/radar-alerts.json`
6. With `--save`, new albums are also saved to YT Music library via `yt.rate_playlist()`
7. Next daily sync picks up saved albums into `albums/` and `masterlist.csv` automatically

## After Saving Albums

Run album sync to immediately update `albums.csv`:
```bash
.venv/bin/python sync_albums.py
```
Or wait for the daily 3 AM sync to pick them up automatically.

## Filters

- **Albums and EPs only** — singles are skipped (too noisy: features, remixes, loosies)
- **`release` command:** 2024 onward only (`OLDEST_RELEASE_YEAR` in `release.py`): older albums are skipped (avoids rereleases in the weekly scan). The year is fixed, so albums waiting for triage don't drop off at New Year. Walks down the album list to find the first non-noise release.
- **`audit` command:** No year filter by default: it fetches the *full* discography per artist via `get_artist_albums` and flags every album not in `known_albums`. Use `--since YEAR` to constrain. Audit gaps log with `release_type = 'audit_gap'` so they can be filtered separately from weekly release alerts.
- **Noise filter (both commands):** Titles matching derivative patterns (`(Instrumentals)`, `Deluxe Edition`, `Remastered`), compilation patterns (`Greatest Hits`, `Best Of`, `Anthology`, `20th Century Masters`), and themed-comp patterns (`Christmas`, `Workout`, `Eid Mubarak`, `Maestro Melodies`, etc.) are skipped at scan time. Patterns live in `release.py:NOISE_PATTERN`; the `classify` command mirrors the same patterns for retroactive cleanup of existing alerts.

## Cleanup workflow (when audit produces too much noise)

```bash
# 1. See the breakdown
.venv/bin/python -m radar classify

# 2. Dismiss the obvious noise
.venv/bin/python -m radar classify --dismiss

# 3. If a label-channel artist (e.g. an aggregator/film-composer label) is in artists.csv, drop it
#    and clear its queue:
.venv/bin/python -m radar classify --dismiss-label-channels
```

Dismissals update `release_alerts.status='dismissed'` and re-export `radar-alerts.json` so the triage UI reflects the cleanup immediately.

## State

`radar/state.db` (gitignored) — DuckDB database with three tables:

| Table | Purpose |
|-------|---------|
| `known_albums` | Every album we've seen (seeded from `albums/*.json`, ~3,067 rows) |
| `release_alerts` | Log of detected new releases with status (new/saved/dismissed) |
| `discovery_suggestions` | Future: artist discovery candidates |

If `state.db` is lost, run `python -m radar seed` to rebuild from the album JSONs.

## Files

```
radar/
  __init__.py
  __main__.py      # CLI entrypoint
  db.py            # DuckDB schema, seed, helpers
  release.py       # Release detection + YT Music save
  state.db         # DuckDB state (gitignored)
```

Frontend:
- `src/app/radar/page.tsx` — triage UI
- `src/app/api/radar/triage/route.ts` — save/dismiss API (calls YT Music)
- `public/data/radar-alerts.json` — exported alerts for frontend

## Pyaar Crate (Discovery)

The Crate is a holding zone for artists/albums you want to explore but haven't committed to yet.

```bash
python -m radar crate                                    # List entries
python -m radar crate add "Artist" --source "NTS"        # Add to crate
python -m radar crate add "Artist" --album "Album Title" # With album
python -m radar crate promote "Artist"                   # Ready for artists.csv
python -m radar crate skip "Artist"                      # Dismiss
```

Frontend at `localhost:3000/crate` — add, promote, or skip with the same UI pattern.

Data lives in `public/data/crate.csv` with columns: artist, album, year, source, status, added_at, notes.

**Promote** marks an artist as ready — you then manually add them to `artists.csv` with channel, samay, desi, vibes, and BPM range to fully curate them.
