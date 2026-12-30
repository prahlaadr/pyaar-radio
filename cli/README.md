# Pyaar Radio in the terminal

Browse the Pyaar Radio channels (the artists, labels and radio shows on
[radio.pyaarproject.org](https://radio.pyaarproject.org)) and play them from a terminal.

## Install

```bash
curl -fsSL https://radio.pyaarproject.org/cli/install.sh | sh
```

The installer puts one file, `pyaar-channels`, in `~/.local/bin`. It needs `python3`,
`yt-dlp`, `ffmpeg` and `fzf`, and installs the missing ones with Homebrew when it can.

The site serves both files: every build copies `install.sh` and `pyaar-channels` from here to
`public/cli/` (`scripts/copy-data.sh`), so installing works whether or not this repo is public.
A change reaches new installs with the next deploy.

## Use

```bash
pyaar-channels            # pick a channel and it plays, shuffled
pyaar-channels dubstep    # start with a search already typed
pyaar-channels --list     # print every channel
```

In the list: type to search, arrow keys to move, Enter to play, Esc to quit.

## The player

Playing a channel opens a full window in the Pyaar colors, laid out like a Winamp-style player:
the title bar and channel, the song, the time and a seek bar, the visualizer, the volume meter,
the playlist with the songs coming up, and the keys along the bottom.

| Key | What it does |
|---|---|
| `Space` | pause or play |
| `n` / `p` | next / previous song (`p` on the first song starts it again) |
| up / down arrows, or `+` / `-` | volume, in steps of 5% (remembered) |
| `c` | back to the channel list |
| `q` | quit |

Pause and volume changes are heard about a quarter of a second after the key.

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
| `v` / `V` | next / previous visualizer |
| `t` | switch colors: `mural` (the Pyaar palette), `rainbow`, `mono` |
| `[` / `]` | show the picture earlier / later, in steps of 0.05 s, if it is out of step with the sound |

| Visualizer | What it draws |
|---|---|
| `bars` | the spectrum, low notes on the left, with a small cap hanging at each bar's recent peak |
| `mirror` | the same spectrum with the bass in the middle |
| `wave` | the sound wave itself |
| `ring` | the spectrum bent into a circle that swells with the bass |
| `scope` | stereo scope: up and down is loudness, left and right is how different the two speakers are |
| `flame` | fire fed from the bottom by the spectrum |
| `rain` | rain that falls harder where the music is louder |
| `off` | nothing |

The picture is redrawn about 40 times a second from the last 46 ms of sound.

The volume, the last choice and the sync setting are remembered in `~/.config/pyaar-channels.json`. To set it from the command
line: `pyaar-channels --vis wave --color rainbow`.

## How it works

The channel list and each channel's songs are read live from the site
(`/data/channels.json` and `/playlists/<id>.json`), so the terminal always matches the
website after the daily sync. Songs stream from YouTube through `yt-dlp` and `ffmpeg` decodes them.
The program hands the sound to `ffplay` at playing speed, a quarter of a second ahead, which is how it
can draw the visualizer from the same sound, change the volume, and pause by holding the sound back.
Nothing is downloaded to disk and no account or login is used.

## Privacy

The installer sends one anonymous count when it finishes, and `pyaar-channels` sends one
each time it starts. The counter (`workers/cli-ping`) stores a date and a number: no name,
no IP address, no channel. Set `PYAAR_NO_PING=1` to send nothing.

## Uninstall

```bash
rm ~/.local/bin/pyaar-channels
```
