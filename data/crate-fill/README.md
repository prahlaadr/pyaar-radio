# Crate fill candidates (2026-12-19)

Read-only findings from a scan of Crate Maker against the library. Nothing here has been
applied. These are inputs for a crate refresh: each row still goes through the Crate Inbox
and the normal approval rule before it reaches a channel.

| File | What it is |
|---|---|
| `inspo-rows-with-a-known-video-id.csv` | Inspo rows on Crate Maker that are **not in the crate's channel**, where the same song (title + first artist) already exists with a YouTube video ID in one of my playlists, another channel, or the masterlist. The match that failed on YouTube Music search can be filled with this ID. `found_in` says where, `places` in how many. |
| `songs-in-my-playlists-not-in-the-channel.csv` | Songs in my own playlists named after a crate (`SOULECTION TRACKLIST (Updated Regularly)`, the two `Four Tet's Crate (goated)` playlists) that are **not in that crate's channel**. Candidate new Inspo rows; the source is my playlist, not a published tracklist, so they need evidence or owner approval. |

Matching is by normalized title + first artist, so check versions (remix, live, edit) before
using a row.
