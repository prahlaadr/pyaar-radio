# crate-maker

Crate Maker (Notion page 3d67064be6c8810fb5aafeb6e5ccbd3b) -> YouTube Music [sync] playlists -> Pyaar Radio channels.
See README.md for scripts; pyaar-radio docs/discovery.md for the system map.

- Notion is the source of truth. Agents propose rows in the Crate Inbox DB; merge_inbox.py merges Approved rows.
- Anything hitting ytmusicapi runs one at a time (never concurrent).
- Secrets come from env (NOTION_API_TOKEN, ~/Projects/.secrets/secrets.env). Never commit them.
