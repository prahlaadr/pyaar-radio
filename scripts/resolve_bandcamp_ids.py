#!/usr/bin/env python3
"""Find the Bandcamp track ID for masterlist songs that came from Bandcamp.

Rows with Source = Bandcamp and no Video ID (mostly Bandcamp-only releases) can only be
played through Bandcamp's own embedded player, which needs the numeric track ID. This
looks each one up with Bandcamp's public search and keeps the ID only when the title and
the artist both match. Results go to public/data/bandcamp-ids.json; the build
(scripts/build-parquet.mjs) copies them into the "Bandcamp ID" column the app reads, so
masterlist.csv itself is not touched.

    python scripts/resolve_bandcamp_ids.py              # dry run, prints matches
    python scripts/resolve_bandcamp_ids.py --apply      # write bandcamp-ids.json
    python scripts/resolve_bandcamp_ids.py --limit 50   # fewer songs

Needs curl_cffi (browser TLS fingerprint; Bandcamp challenges plain clients). Songs with
no confident match are remembered in data/bandcamp-id-misses.json and skipped next time
(--retry-misses to try them again).
"""
import argparse, csv, json, os, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sources"))
MASTERLIST = os.path.join(ROOT, "public", "data", "masterlist.csv")
OUT = os.path.join(ROOT, "public", "data", "bandcamp-ids.json")
MISSES = os.path.join(ROOT, "data", "bandcamp-id-misses.json")
SEARCH = "https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic"
TITLE_MIN, ARTIST_MIN = 0.92, 0.85


def song_key(row):
    """Same key the build uses to join: lowercased "track:::artists"."""
    return f"{row.get('Track Name', '').strip().lower()}:::{row.get('Artist Name(s)', '').strip().lower()}"


def load(path):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--apply", action="store_true", help="write bandcamp-ids.json (default: dry run)")
    ap.add_argument("--limit", type=int, default=2000)
    ap.add_argument("--sleep", type=float, default=0.6, help="seconds between searches")
    ap.add_argument("--retry-misses", action="store_true")
    args = ap.parse_args()

    from curl_cffi import requests as creq
    from core import _slug, _ratio, same_version   # sources/core.py: same normalizing as the match gate

    with open(MASTERLIST, encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    ids, misses = load(OUT), load(MISSES)
    todo = [r for r in rows
            if r.get("Source") == "Bandcamp" and not (r.get("Video ID") or "").strip()
            and song_key(r) not in ids and (args.retry_misses or song_key(r) not in misses)]
    print(f"{len(todo)} Bandcamp songs without an ID; looking up {min(len(todo), args.limit)} "
          f"({'APPLY' if args.apply else 'dry run'})")

    found = missed = errors = 0
    for i, r in enumerate(todo[:args.limit], 1):
        title, artist = r["Track Name"].strip(), r["Artist Name(s)"].split(";")[0].strip()
        try:
            resp = creq.post(SEARCH, impersonate="chrome124", timeout=30,
                             json={"search_text": f"{artist} {title}", "search_filter": "t",
                                   "full_page": False, "fan_id": None})
            results = resp.json()["auto"]["results"] if resp.status_code == 200 else None
        except Exception:
            results = None
        if results is None:
            errors += 1
            print(f"  [{i}] ERROR {artist} - {title}")
            if errors >= 10:
                print("10 errors, stopping early")
                break
            time.sleep(8)
            continue
        hit = None
        for x in results:
            if x.get("type") != "t" or not x.get("id"):
                continue
            t = _ratio(_slug(title), _slug(x.get("name", "")))
            band = _slug(x.get("band_name", ""))
            a = 1.0 if _slug(artist) and _slug(artist) in band else _ratio(_slug(artist), band)
            # same_version: a (Dub) / remix / live result is not the song asked for
            if t >= TITLE_MIN and a >= ARTIST_MIN and same_version(f"{artist} - {title}", x.get("name", "")):
                hit = x
                break
        if hit:
            found += 1
            ids[song_key(r)] = {"id": str(hit["id"]), "url": hit.get("item_url_path", "")}
            print(f"  [{i}] OK   {artist} - {title}  ->  {hit['id']}  ({hit.get('band_name')} / {hit.get('name')})")
        else:
            missed += 1
            misses[song_key(r)] = time.strftime("%Y-%m-%d")
            print(f"  [{i}] MISS {artist} - {title}")
        time.sleep(args.sleep)

    print(f"\nmatched {found}, missed {missed}, errors {errors}; {len(ids)} Bandcamp IDs known in total")
    if not args.apply:
        print("dry run: nothing written (use --apply)")
        return
    for path, data in ((OUT, ids), (MISSES, misses)):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=0, sort_keys=True)
    print(f"wrote {os.path.relpath(OUT, ROOT)} and {os.path.relpath(MISSES, ROOT)}")


if __name__ == "__main__":
    main()
