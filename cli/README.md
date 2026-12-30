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

## How it works

The channel list and each channel's songs are read live from the site
(`/data/channels.json` and `/playlists/<id>.json`), so the terminal always matches the
website after the daily sync. Songs stream from YouTube through `yt-dlp` into `ffplay`.
Nothing is downloaded to disk and no account or login is used.

## Privacy

The installer sends one anonymous count when it finishes, and `pyaar-channels` sends one
each time it starts. The counter (`workers/cli-ping`) stores a date and a number: no name,
no IP address, no channel. Set `PYAAR_NO_PING=1` to send nothing.

## Uninstall

```bash
rm ~/.local/bin/pyaar-channels
```
