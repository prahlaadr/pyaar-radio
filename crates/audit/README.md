# Crate audit

Checks every Crate Maker crate against its live `[sync]` YouTube Music playlist, finds
songs that are missing, and fills the gaps without ever removing anything. First run
Dec 15, 2026 (389 songs added across 18 crates). Runs monthly as a report
(`.github/workflows/crate-audit.yml`); adding songs is always a separate, reviewed step.

Run everything from the repo root (`browser.json` lives there).

## The pipeline

| Step | Script | Writes | Touches YouTube Music? |
|---|---|---|---|
| 1. Export live playlists | `export_membership.py` | `membership.csv`, `playlists.json` | reads only |
| 2. Source rows | `source_rows.py` (needs `NOTION_API_TOKEN`) | `rows.csv` | no |
| 3. Stage | `stage_candidates.py` | `staged.csv` (+ caches) | no (anonymous search) |
| 4. SoundCloud fallback | `soundcloud_fallback.py` | `public/data/channel-soundcloud/<channel>.json` | no |
| 5. Report | `audit_report.py` (needs `NOTION_API_TOKEN`) | Crate Maker run log + review table | no |
| 6. Apply ready rows | `apply_ready.py` then `apply_ready.py --apply` | `apply_plan.json` / `applied.json` | **adds** (after review) |
| 7. Apply review picks | `apply_review.py` then `--apply` | Notion row status | **adds** (after review) |

- **Step 1** keeps duplicates and unavailable rows. A playlist that can't be read completely is marked incomplete, and its crate is blocked from staging.
- **Step 2** reads each crate's Inspo CSV from the Crate Maker page and keeps rows with no clear counterpart in the playlist. It skips Ilaiyaraaja, Afro genre and Trivia Night.
- **Step 3** sorts every row into one bucket: ready, already_present, duplicate_source, ambiguous, not_found, mapping_blocked or deferred.
- **Step 4** finds full, streamable SoundCloud uploads for songs that aren't on YouTube Music. The channel panel merges them in, and channel radio plays them.
- **Step 5** also adds new ambiguous rows to the **Crate Review: version check** table.
- **Step 6** adds only the ready video IDs. It does a fresh complete read first, never goes past 5,000, checks every add, re-reads to verify each ID landed exactly once, and pauses the local writers while it runs.
- **Step 7** adds the rows marked "Add this version" in the review table, then marks each row Applied or Failed.

## Matching rules (`matching.py`)

- **Versions must match.** A remix, edit, dub, VIP, live take or a cappella, or a bare remixer name in parentheses, only matches the same version, and a plain title never matches a remix. feat., prod. and remaster notes don't count as versions.
- **Artists** match when the names are near-identical or one name's words are a whole-word subset of the other's: "Frankie Valli" matches "Frankie Valli & The Four Seasons", but "Self" does not match "Selfsays".
- **Swapped rows:** sources sometimes put the artist in the title column and the title in the artist column, so both orders are tried.
- **Candidates are re-checked against every part of the playlist** by video ID and by version-preserving title and artist, which catches a second upload of the same song.
- **Ready means playable:** each ready match is checked with `get_song`, and anything that isn't playable is excluded.

Searches are cached (`stage_cache.jsonl`, `play_cache.json` and `sc_cache.jsonl`, all committed), so each audit only searches rows it hasn't seen before. Email addresses that people use as SoundCloud names are dropped before `sc_cache.jsonl` is written, because this repo is public.

## Known behaviour

- YouTube Music sometimes stores an added song under its own video ID: a song swapped for its music-video version, or an alternate upload. Verification checks counts, and the ID lists flag these. On Dec 15, 13 of 15 were confirmed present under a substituted ID, and 2 were covered by the exact count.
- Ben UFO Part 1 and Nina Kraviz always read one song short, which looks like a deleted video. Their reads are accepted when two consecutive reads are identical.
- Public Service's Inspo CSV is a Google Drive link rather than a Notion upload, so `source_rows.py` doesn't see it yet.
