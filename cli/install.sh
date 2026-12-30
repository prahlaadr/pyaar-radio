#!/bin/sh
# Pyaar Radio in your terminal. Install with:
#   curl -fsSL https://raw.githubusercontent.com/prahlaadr/pyaar-radio/main/cli/install.sh | sh
set -e

SRC="https://raw.githubusercontent.com/prahlaadr/pyaar-radio/main/cli/pyaar-channels"
BIN="$HOME/.local/bin"

echo "Installing Pyaar Radio for the terminal..."

# What it needs: python3 to run, yt-dlp to stream, ffplay (part of ffmpeg) to play, fzf to pick.
need=""
command -v yt-dlp >/dev/null 2>&1 || need="$need yt-dlp"
command -v ffplay >/dev/null 2>&1 || need="$need ffmpeg"
command -v fzf >/dev/null 2>&1 || need="$need fzf"
if [ -n "$need" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing with Homebrew:$need"
    brew install $need
  else
    echo "These are missing:$need"
    echo "On a Mac, install Homebrew from https://brew.sh and run this again."
    echo "On Linux, install them with your package manager and run this again."
    exit 1
  fi
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is missing. On a Mac: brew install python"
  exit 1
fi

mkdir -p "$BIN"
curl -fsSL "$SRC" -o "$BIN/pyaar-channels"
chmod +x "$BIN/pyaar-channels"

# One anonymous "someone installed it" count. Nothing about you or your computer is kept.
[ -n "$PYAAR_NO_PING" ] || curl -fsS -m 3 -A pyaar-radio-cli "https://cli.pyaarproject.org/ping?e=install" >/dev/null 2>&1 || true

cat <<'EOF'

Done. Pyaar Radio is installed.

  pyaar-channels            pick a channel and it starts playing, shuffled
  pyaar-channels dubstep    start with a search already typed
  pyaar-channels --list     see every channel

In the list: type to search, arrow keys to move, Enter to play, Esc to quit.
While a song plays: n = next song, c = change channel, q = quit.

The channels are the artists, labels and radio shows Prahlaad listens to,
kept up to date every day at https://radio.pyaarproject.org

Privacy: each launch sends one anonymous count ("someone pressed play").
No name, no channel, nothing about you. Turn it off with PYAAR_NO_PING=1.
EOF

case ":$PATH:" in
  *":$BIN:"*) ;;
  *)
    echo
    echo "One more step: $BIN is not on your PATH yet. Run this, then open a new terminal:"
    echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc"
    ;;
esac
