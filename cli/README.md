# Pyaar Radio in the terminal

Browse the Pyaar Radio channels (the artists, labels and radio shows on
[radio.pyaarproject.org](https://radio.pyaarproject.org)) and play them from a terminal.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/prahlaadr/pyaar-radio/main/cli/install.sh | sh
```

The installer puts one file, `pyaar-channels`, in `~/.local/bin`. It needs `python3`,
`yt-dlp`, `ffmpeg` and `fzf`, and installs the missing ones with Homebrew when it can.

## Use

```bash
pyaar-channels            # pick a channel and it plays, shuffled
pyaar-channels dubstep    # start with a search already typed
pyaar-channels --list     # print every channel
```

In the list: type to search, arrow keys to move, Enter to play, Esc to quit.
While a song plays: `n` next song, `c` change channel, `q` quit.

## Starred channels

The list opens with Prahlaad's picks, marked ★, in this order:

1. This month's playlist (the newest monthly playlist, so "Dec 26" gives way to "Jan 27" when that one is made).
2. Pyaar Records (Cumulative), every song from every monthly playlist.
3. The channels he has starred, in the order he starred them.

Everyone sees the same stars: they live in `public/data/starred.json` and are read through the site.

**Starring (owner only).** Add `"owner": true` to `~/.config/pyaar-channels.json`. The list then
shows a Ctrl-S hint: Ctrl-S on a channel stars or unstars it by committing `starred.json` to `main`
with `gh` (needs `gh` logged in with push access). Each change is one commit and one site deploy,
and other people see it once the deploy finishes, a minute or two later.

## Visualizer

A visualizer is drawn under the song from the sound that is playing.

| Key | What it does |
|---|---|
| `v` | switch visualizer: `bars` (spectrum), `mirror` (spectrum with the bass in the middle), `wave` (the sound wave), `off` |
| `t` | switch colors: `mural` (the Pyaar palette), `rainbow`, `mono` |

The last choice is remembered in `~/.config/pyaar-channels.json`. To set it from the command
line: `pyaar-channels --vis wave --color rainbow`.

## How it works

The channel list and each channel's songs are read live from the site
(`/data/channels.json` and `/playlists/<id>.json`), so the terminal always matches the
website after the daily sync. Songs stream from YouTube through `yt-dlp`; `ffmpeg` decodes them
so the visualizer can read the sound, and `ffplay` plays it.
Nothing is downloaded to disk and no account or login is used.

## Privacy

The installer sends one anonymous count when it finishes, and `pyaar-channels` sends one
each time it starts. The counter (`workers/cli-ping`) stores a date and a number: no name,
no IP address, no channel. Set `PYAAR_NO_PING=1` to send nothing.

## Uninstall

```bash
rm ~/.local/bin/pyaar-channels
```
