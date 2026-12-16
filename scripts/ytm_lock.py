#!/usr/bin/env python3
"""One YouTube Music writer at a time on this Mac (backlog B3, Dec 16, 2026).

Every local process that writes to the Pyaar.Records YouTube Music account takes the
same exclusive lock file first. GitHub Actions already serialize among themselves
(`concurrency: ytmusic`); this covers the laptop side.

    ytm_lock.py run [--wait SECONDS] -- <command ...>
        Take the lock (waiting up to SECONDS, default forever), run the command,
        release. If the lock can't be had in time, exit 0 with "busy, skipped" so a
        scheduled job just tries again next time.
    ytm_lock.py hold-while <pgrep -f pattern>
        Hold the lock while any process matching the pattern is alive (covers a long
        batch that was started before it knew about the lock).
    ytm_lock.py status
        Who holds the lock.

Used by: com.pyaar.ytm-sync (run.sh), com.pyaar.crate-ytm-sync, the NTS / label batch
runners and the audit apply scripts.
"""
import fcntl, os, subprocess, sys, time

LOCK = os.path.expanduser("~/.cache/pyaar/ytm-writer.lock")


def acquire(wait):
    os.makedirs(os.path.dirname(LOCK), exist_ok=True)
    f = open(LOCK, "a+")
    start = time.time()
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            f.seek(0); f.truncate(); f.write(f"{os.getpid()} {' '.join(sys.argv[1:])[:200]} {time.strftime('%F %T')}\n"); f.flush()
            return f
        except BlockingIOError:
            if wait is not None and time.time() - start >= wait:
                return None
            time.sleep(5)


def main():
    a = sys.argv[1:]
    if not a or a[0] == "status":
        try:
            print(open(LOCK).read().strip() or "free")
        except FileNotFoundError:
            print("free")
        return 0
    if a[0] == "run":
        wait = None
        if len(a) > 2 and a[1] == "--wait":
            wait, a = float(a[2]), a[:1] + a[3:]
        cmd = a[a.index("--") + 1:] if "--" in a else a[1:]
        f = acquire(wait)
        if f is None:
            print(f"ytm_lock: busy ({open(LOCK).read().strip()}), skipped: {' '.join(cmd)}")
            return 0
        try:
            return subprocess.call(cmd)
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)
    if a[0] == "hold-while":
        f = acquire(None)
        while subprocess.run(["pgrep", "-f", a[1]], capture_output=True).stdout.strip():
            time.sleep(30)
        fcntl.flock(f, fcntl.LOCK_UN)
        return 0
    print(__doc__); return 2


if __name__ == "__main__":
    sys.exit(main())
