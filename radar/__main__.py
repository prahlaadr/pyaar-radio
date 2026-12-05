"""Pyaar Radar CLI.

Usage:
    python -m radar seed                          # Seed known_albums from albums/*.json
    python -m radar release                       # Check curated artists for new releases
    python -m radar release --save                # Auto-save new releases to YT Music
    python -m radar release --artist "Flying Lotus"
    python -m radar audit                         # Full discography audit — all back-catalog gaps
    python -m radar audit --save                  # Auto-save every gap to YT Music
    python -m radar audit --artist "Flying Lotus" # Audit a single artist
    python -m radar audit --since 2010            # Only flag gaps from this year onward
    python -m radar classify                      # Report on audit_gap quality
    python -m radar classify --dismiss            # Bulk-dismiss derivative/comp/themed_comp noise
    python -m radar classify --dismiss-label-channels  # Dismiss known label-channel rows
    python -m radar verify                        # Verify new alerts vs Deezer catalog
    python -m radar verify --limit 40             # Verify only the 40 most recent new alerts
    python -m radar verify --artist "Kokoroko"    # Verify one artist's alerts
    python -m radar report                        # Show release_alerts log
    python -m radar query "SELECT ..."            # Ad-hoc DuckDB query
    python -m radar doctor                        # Health check (deployed + parity + last scan)
    python -m radar doctor --json                 # Machine-readable health for Pando
    python -m radar roster                        # My Artists roster count (curated + auto-grown)
    python -m radar roster --list                 # List the auto-grown (>=2 saved albums) artists
    python -m radar crate                         # List crate entries
    python -m radar crate add "Artist" --album "Album" --source "NTS"
    python -m radar crate promote "Artist"        # Mark as promoted (ready for artists.csv)
    python -m radar crate skip "Artist"           # Dismiss from crate
"""

import argparse
import sys
from pathlib import Path

PROJECT_DIR = Path(__file__).parent.parent
BROWSER_AUTH_PATH = PROJECT_DIR / "browser.json"


def cmd_seed(args):
    from .db import get_db, seed_from_albums

    db = get_db()
    count = seed_from_albums(db)
    total = db.execute("SELECT COUNT(*) FROM known_albums").fetchone()[0]
    print(f"Seeded {count} new albums. Total known: {total}")
    db.close()


def cmd_release(args):
    from ytmusicapi import YTMusic
    from .db import get_db
    from .release import load_artists, check_releases, format_report, export_alerts_json

    if not BROWSER_AUTH_PATH.exists():
        print("ERROR: No browser.json found.")
        sys.exit(1)

    db = get_db()

    # Auto-seed if empty
    total = db.execute("SELECT COUNT(*) FROM known_albums").fetchone()[0]
    if total == 0:
        print("No known albums found — seeding from albums/*.json...")
        from .db import seed_from_albums
        count = seed_from_albums(db)
        print(f"Seeded {count} albums.\n")

    if args.artist:
        artists = load_artists(args.artist)
    else:
        # Full scan = curated artists.csv UNION the auto-grown derived set
        # (artists with >=2 saved albums). See radar/roster.py.
        from .roster import load_my_artists
        artists = load_my_artists()
    if not artists:
        print(f"No artist found matching: {args.artist}" if args.artist else "No artists in roster")
        sys.exit(1)

    print(f"Checking {len(artists)} artist{'s' if len(artists) != 1 else ''}...\n")

    yt = YTMusic(str(BROWSER_AUTH_PATH))
    new_releases, errors = check_releases(db, yt, artists, save=args.save, workers=args.workers)

    report = format_report(new_releases, len(artists))
    print(f"\n{'=' * 60}")
    print(report)

    # Too many failed lookups (likely throttling) would export a shrunken queue,
    # and the cloud job would commit it. Fail instead and keep the last good file.
    if errors:
        print(f"\n{errors} artist lookup{'s' if errors != 1 else ''} failed after retries.")
    if errors > max(5, len(artists) // 20):
        db.close()
        print("Too many failures; not exporting radar-alerts.json.")
        sys.exit(1)

    # Export for frontend
    count = export_alerts_json(db)
    if count:
        print(f"\nExported {count} alerts to radar-alerts.json")

    db.close()


def cmd_audit(args):
    from ytmusicapi import YTMusic
    from .db import get_db
    from .release import load_artists, check_discography, export_alerts_json

    if not BROWSER_AUTH_PATH.exists():
        print("ERROR: No browser.json found.")
        sys.exit(1)

    db = get_db()

    total = db.execute("SELECT COUNT(*) FROM known_albums").fetchone()[0]
    if total == 0:
        print("No known albums found — seeding from albums/*.json...")
        from .db import seed_from_albums
        count = seed_from_albums(db)
        print(f"Seeded {count} albums.\n")

    artists = load_artists(args.artist)
    if not artists:
        print(f"No artist found matching: {args.artist}" if args.artist else "No artists in artists.csv")
        sys.exit(1)

    print(f"Auditing {len(artists)} artist{'s' if len(artists) != 1 else ''} (full discography)...\n")

    yt = YTMusic(str(BROWSER_AUTH_PATH))
    gaps = check_discography(db, yt, artists, save=args.save, min_year=args.since)

    print(f"\n{'=' * 60}")
    print(f"Audit complete: {len(gaps)} gap{'s' if len(gaps) != 1 else ''} found across {len(artists)} artist{'s' if len(artists) != 1 else ''}.")
    if gaps:
        by_artist = {}
        for g in gaps:
            by_artist.setdefault(g["artist"], []).append(g)
        for artist, items in sorted(by_artist.items(), key=lambda x: -len(x[1]))[:20]:
            print(f"  {artist}: {len(items)} missing")

    count = export_alerts_json(db)
    if count:
        print(f"\nExported {count} alerts to radar-alerts.json")

    db.close()


def cmd_report(args):
    from .db import get_db

    db = get_db()
    rows = db.execute(
        "SELECT artist, title, year, release_type, status, detected_at FROM release_alerts ORDER BY detected_at DESC LIMIT 50"
    ).fetchall()

    if not rows:
        print("No release alerts recorded yet.")
        db.close()
        return

    print(f"{'Artist':<25} {'Title':<30} {'Year':<6} {'Type':<8} {'Status':<8} {'Detected'}")
    print("-" * 100)
    for row in rows:
        detected = row[5].strftime("%Y-%m-%d") if row[5] else "?"
        print(f"{row[0]:<25} {row[1]:<30} {row[2]:<6} {row[3]:<8} {row[4]:<8} {detected}")

    db.close()


def cmd_classify(args):
    from .classify_gaps import main as classify_main
    sys.argv = ["classify_gaps"]
    if args.dismiss:
        sys.argv.append("--dismiss")
    if args.dismiss_label_channels:
        sys.argv.append("--dismiss-label-channels")
    classify_main()


def cmd_verify(args):
    from .db import get_db
    from .release import export_alerts_json
    from .verify import run_verify

    db = get_db()
    counts = run_verify(
        db,
        limit=args.limit,
        do_all=args.all,
        reverify=args.reverify,
        artist=args.artist,
    )

    if counts["total"]:
        print(f"\n{'=' * 60}")
        print(
            f"Verified {counts['total']}: "
            f"{counts['verified']} ✓ verified, "
            f"{counts['unconfirmed']} ? unconfirmed, "
            f"{counts['noise']} ✗ noise."
        )
        print("(? unconfirmed = clean title not in Deezer for that artist — a weak signal, not a red flag.)")

    count = export_alerts_json(db)
    if count:
        print(f"\nExported {count} alerts to radar-alerts.json")

    db.close()


def cmd_reconcile(args):
    from .db import get_db
    from .release import export_alerts_json
    from .reconcile import run_reconcile

    db = get_db()
    result = run_reconcile(db, loose=not args.exact)

    total = result["by_id"] + result["by_title"]
    if total:
        print(f"Reconciled {total} alert{'s' if total != 1 else ''} already in your library "
              f"({result['by_id']} by browseId, {result['by_title']} by title) — moved to 'saved':\n")
        for artist, title, how in result["reconciled"]:
            print(f"  ✓ {artist} — {title}  [{how}]")
    else:
        print("Nothing to reconcile — no 'new' alerts match your saved albums.")

    count = export_alerts_json(db)
    if count:
        print(f"\nExported {count} alerts to radar-alerts.json")
    db.close()


def cmd_pull(args):
    """Fast path: take the cloud scan's committed radar-alerts.json instead of
    scanning locally, drop skips, and mark already-saved albums as saved."""
    import json
    import subprocess
    from datetime import datetime, UTC
    from .release import ALERTS_JSON_PATH, PROJECT_DIR, load_skipped_ids
    from .reconcile import _load_saved_albums
    from .verify import normalize_loose

    def git(*a):
        return subprocess.run(["git", *a], cwd=PROJECT_DIR, check=True, capture_output=True, text=True).stdout

    git("fetch", "-q", "origin", "main")
    data = json.loads(git("show", "origin/main:public/data/radar-alerts.json"))

    skipped = load_skipped_ids()
    saved_ids, saved_keys = _load_saved_albums()
    alerts, n_skipped, n_saved = [], 0, 0
    for a in data["alerts"]:
        if a.get("browseId") in skipped:
            n_skipped += 1
            continue
        key = f"{normalize_loose(a['artist'])}||{normalize_loose(a['title'])}"
        if a["status"] == "new" and (a.get("browseId") in saved_ids or key in saved_keys):
            a["status"] = "saved"
            n_saved += 1
        alerts.append(a)
    data["alerts"] = alerts
    with open(ALERTS_JSON_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    scanned = datetime.fromisoformat(data["updatedAt"])
    age = (datetime.now(UTC) - scanned).days
    new = [a for a in alerts if a["status"] == "new"]
    by_verify = {v: sum(1 for a in new if a.get("verify") == v) for v in ("verified", "unconfirmed", "noise")}
    print(f"Cloud scan from {scanned:%Y-%m-%d} ({age} day{'s' if age != 1 else ''} old).")
    print(f"Dropped {n_skipped} skipped, marked {n_saved} already saved.")
    print(f"{len(new)} to triage: {by_verify['verified']} verified, "
          f"{by_verify['unconfirmed']} unconfirmed, {by_verify['noise']} noise.")
    if age > 8:
        print("Warning: cloud scan is over a week old. Check the radar-scan.yml runs.")


def cmd_query(args):
    from .db import get_db

    db = get_db()
    try:
        result = db.execute(args.sql)
        columns = [desc[0] for desc in result.description]
        rows = result.fetchall()
        # Print header
        print("\t".join(columns))
        print("-" * (len(columns) * 20))
        for row in rows:
            print("\t".join(str(v) for v in row))
        print(f"\n({len(rows)} rows)")
    except Exception as e:
        print(f"Query error: {e}")
    db.close()


def cmd_doctor(args):
    from .doctor import run_doctor

    report = run_doctor(as_json=args.json)
    sys.exit(0 if report["status"] == "ok" else 1)


def cmd_roster(args):
    from .roster import curated_names, derived_my_artists, load_my_artists

    curated = curated_names()
    derived = derived_my_artists()
    full = load_my_artists()
    print(
        f"My Artists roster: {len(full)} total "
        f"({len(curated)} curated in artists.csv + {len(derived)} auto-grown from >=2 saved albums)"
    )
    if args.list:
        print("\nAuto-grown (>=2 saved albums, not yet in artists.csv):")
        for name in derived:
            print(f"  {name}")


def cmd_crate(args):
    from .crate import add_to_crate, update_status, list_crate

    if args.crate_action == "add":
        add_to_crate(args.artist, album=args.album or "", year=args.year or "", source=args.source or "", notes=args.notes or "")
    elif args.crate_action == "promote":
        update_status(args.artist, "promoted")
    elif args.crate_action == "skip":
        update_status(args.artist, "skipped")
    else:
        list_crate(args.status)


def main():
    parser = argparse.ArgumentParser(prog="radar", description="Pyaar Radar — release tracking + discovery")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("seed", help="Seed known_albums from albums/*.json")

    release_p = sub.add_parser("release", help="Check curated artists for new releases")
    release_p.add_argument("--save", action="store_true", help="Auto-save new releases to YT Music library")
    release_p.add_argument("--artist", type=str, help="Check a single artist")
    release_p.add_argument("--workers", type=int, default=4, help="Parallel YT lookups (default 4)")

    audit_p = sub.add_parser("audit", help="Full discography audit — find back-catalog gaps")
    audit_p.add_argument("--save", action="store_true", help="Auto-save every gap to YT Music library")
    audit_p.add_argument("--artist", type=str, help="Audit a single artist")
    audit_p.add_argument("--since", type=int, help="Only flag gaps from this year onward (e.g. 2010)")

    reconcile_p = sub.add_parser("reconcile", help="Mark alerts already saved in YT Music as saved (run sync_albums.py first)")
    reconcile_p.add_argument("--exact", action="store_true", help="Match by browseId only (skip loose artist+title match)")

    verify_p = sub.add_parser("verify", help="Verify new alerts against the Deezer catalog")
    verify_p.add_argument("--limit", type=int, default=80, help="Max recent new alerts to verify (default 80)")
    verify_p.add_argument("--all", action="store_true", help="Verify every un-verified new alert (slow)")
    verify_p.add_argument("--reverify", action="store_true", help="Re-check alerts that already have a verdict")
    verify_p.add_argument("--artist", type=str, help="Only verify alerts from this artist")

    sub.add_parser("report", help="Show release alerts log")
    sub.add_parser("pull", help="Use the latest cloud scan results (no local scan)")

    classify_p = sub.add_parser("classify", help="Classify audit_gap rows; optionally bulk-dismiss noise")
    classify_p.add_argument("--dismiss", action="store_true", help="Dismiss derivative/compilation/themed_comp rows")
    classify_p.add_argument("--dismiss-label-channels", action="store_true", help="Dismiss rows from known label-channel artists")

    query_p = sub.add_parser("query", help="Run ad-hoc DuckDB query")
    query_p.add_argument("sql", type=str, help="SQL query to execute")

    doctor_p = sub.add_parser("doctor", help="Health check (deployed + parity + last scan) for Pando")
    doctor_p.add_argument("--json", action="store_true", help="Emit machine-readable JSON")

    roster_p = sub.add_parser("roster", help="Show the My Artists roster (curated + auto-grown from >=2 saved albums)")
    roster_p.add_argument("--list", action="store_true", help="List the auto-grown artists")

    crate_p = sub.add_parser("crate", help="Manage discovery crate")
    crate_sub = crate_p.add_subparsers(dest="crate_action")

    crate_add = crate_sub.add_parser("add", help="Add artist/album to crate")
    crate_add.add_argument("artist", type=str)
    crate_add.add_argument("--album", type=str)
    crate_add.add_argument("--year", type=str)
    crate_add.add_argument("--source", type=str, help="Where you found them (NTS, Bandcamp, friend, etc.)")
    crate_add.add_argument("--notes", type=str)

    crate_promote = crate_sub.add_parser("promote", help="Mark artist as promoted (ready for artists.csv)")
    crate_promote.add_argument("artist", type=str)

    crate_skip = crate_sub.add_parser("skip", help="Dismiss from crate")
    crate_skip.add_argument("artist", type=str)

    crate_p.add_argument("--status", type=str, help="Filter by status (new/promoted/skipped)")

    args = parser.parse_args()

    if args.command == "seed":
        cmd_seed(args)
    elif args.command == "release":
        cmd_release(args)
    elif args.command == "audit":
        cmd_audit(args)
    elif args.command == "classify":
        cmd_classify(args)
    elif args.command == "verify":
        cmd_verify(args)
    elif args.command == "reconcile":
        cmd_reconcile(args)
    elif args.command == "report":
        cmd_report(args)
    elif args.command == "pull":
        cmd_pull(args)
    elif args.command == "query":
        cmd_query(args)
    elif args.command == "doctor":
        cmd_doctor(args)
    elif args.command == "roster":
        cmd_roster(args)
    elif args.command == "crate":
        cmd_crate(args)
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
