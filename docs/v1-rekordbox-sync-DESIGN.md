# V1 "Rekordbox Ready" Sync — Design

> **Status (checked 2026-12-18): design approved in part (decisions below); engine not yet built.** Written 2026-11-08.

## Context

V1 (the 123 GB DJ flash drive) is being restarted. The old `/Volumes/VISION 1/DJ`
library is decommissioned folder by folder; it was fully verified as backed up to
V3 first (parity pass 2026-11-08: of 13,863 V1 tracks, 0 were missing from V3 after
rescuing 11 recent crate adds + the Engine DB + one recording to V3).

New root: `/Volumes/VISION 1/DJ (Rekordbox Ready)`. It is rebuilt curated, to what
Prah actually DJs, and doubles as a Rekordbox import source.

- **V3** = master archive (keeps everything, forever).
- **V1** = curated DJ subset, Rekordbox-import-ready.

## Decisions (locked)

1. **Download to V3 first, then copy to V1.** YTM / SoundCloud land on V3 (complete
   archive), then V3 copies the curated subset to V1.
2. **Auto-sync is additive-only. It never deletes.** Trimming V1 to a playlist is a
   separate, explicit `prune` command (dry-run by default, guarded). Rationale: an
   on-mount auto-delete driven by a remote fetch is dangerous. Expired `browser.json`
   auth, a rate-limit, or a partial page could return fewer tracks than the truth and
   silently delete a set Prah always plays. The existing sync was deliberately
   keep-safe for exactly this reason.
3. **Matching reads actual audio filenames inside each specific folder, never folder
   names.** Same-named folders in different locations are distinct. (Canonical-stem,
   extension-blind, per-directory index — already how `pull`/`uplift` work.)
4. **SoundCloud Rips are sourced from SC likes, not a YTM playlist.** So that folder
   follows the SC-likes source, not the YTM-playlist model, and is NOT mirror-pruned
   against a YTM playlist. V1 gets the curated SC crate subfolders (~4.5 GB); `liked
   songs` stays current on V3; `liked playlists` (15 GB of long mixes) is V3-only.

## Sync chain (on mount, both drives present; all additive)

```
YTM playlist / SC likes ──1 download new──► V3 master (archive)
                                                 │ 2 copy new subset → V1 (format-dupe guarded)
                                                 ▼
                          V1 (Rekordbox Ready) ──3 regenerate rekordbox.xml (last step)
```

1. **YTM → V3**: mapped playlists download as MP3 320 into their V3 folders
   (`sync_folder.py` retargeted to V3). SC likes → V3 `Crates/Soundcloud Rips/liked
   songs` via `sc-liked-sync` (best-effort).
2. **V3 → V1**: `pull` the mapped folders + selected SC crate subfolders into the new
   root. Additive, format-dupe guarded, filename-scoped.
3. **Rekordbox export**: `v1_to_rekordbox.py --root "/Volumes/VISION 1/DJ (Rekordbox
   Ready)"`, writing the `.xml` **onto V1** (e.g. the V1 root) so it travels with the
   drive. One playlist per folder; BPM/artist/title carried; `.opus` is skipped
   (Rekordbox can't decode it). Regenerated as the final step of every sync. Import
   the xml in Rekordbox, then Analyze + Export for the CDJ device DB.

## Prune command (explicit, dry-run default)

`prune <folder>` trims a V1 folder to its YTM playlist membership. Guards:
- Abort if the playlist fetch errored OR returned 0 tracks.
- Never delete more than ~20% of a folder (or more than N files) in one pass.
- Log every file that would be removed.
- Compare against that folder's actual filenames only (folder-local, not global).
- Dry-run by default; `--apply` to execute. Never touches V3.

## Config

- `~/.config/pyaar-sync/drives.json`: `v1_root` / `v1_subpath` → `DJ (Rekordbox
  Ready)`. **DONE.**
- `scripts/setlist_sync_map.json`: `base` → new root. **Pending** (done with engine
  build, since the engine reads this map).

## Disabled agents (reset for the restart, 2026-11-08)

Booted out + renamed `.disabled`: `com.pyaar.v1-sync`, `com.pyaar.setlist-automount`,
`com.pyaar.uplift-on-v3-mount`. `com.pyaar.sync-monthlys` left active (targets V3
when mounted). The new on-mount orchestrator will replace the first two.

## Rollout

- **Pilot (physical copy DONE):** new root now holds
  - `Crates/Intros, Interludes, Loops, Waves` (31 files)
  - `Crates/Soundcloud Rips/{Desi Tech, benchod-x-rave, sahana-lofi, soundcloud desi,
    South Asian Mixes, rap, booty, ukg:bass}` (563 files, 4.5 GB)
- **Next (engine, pending go):** build the on-mount orchestrator (additive YTM→V3→V1
  + SC-likes rip + rekordbox.xml regen), the `prune` command, re-point
  `setlist_sync_map.json`, and re-enable an on-mount agent. Then add remaining DJ
  folders one at a time.
```
