#!/usr/bin/env python3
"""Fetch label facts from Discogs (profile, location, sublabels, links, most-released
artists) into data/labels/discogs.json, as the source for the short label bios in
data/labels/bios.json (playlist descriptions + channel info cards). Read-only.

    DISCOGS_KEY=... DISCOGS_SECRET=... python scripts/label_bios.py
"""
import collections, json, os, re, time, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "labels", "discogs.json")
H = {"User-Agent": os.environ.get("PYAAR_UA") or "PyaarRadio/1.0 (+https://radio.pyaarproject.org)",
     "Authorization": f"Discogs key={os.environ['DISCOGS_KEY']}, secret={os.environ['DISCOGS_SECRET']}"}
LABELS = {  # name -> Discogs search term (exact label name)
    "Tempa": "Tempa", "20/20 LDN Recordings": "20/20 LDN Recordings", "Hessle Audio": "Hessle Audio",
    "Habibi Funk": "Habibi Funk Records", "Principe Discos": "Príncipe", "Ninja Tune": "Ninja Tune",
    "DMZ": "DMZ", "Cosmic Bridge": "Cosmic Bridge", "Good English Records": "Good English",
    "Former City Records": "Former City", "Jet Life Recordings": "Jet Life Recordings",
    "Wolf + Lamb": "Wolf + Lamb Records", "Heavenly Sweetness": "Heavenly Sweetness",
    "DEEP MEDi MUSIK": "Deep Medi Musik", "Hyperdub": "Hyperdub", "Naya Beat": "Naya Beat Records",
    "Brownswood Recordings": "Brownswood Recordings",
}


def get(u):
    for i in range(4):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=30))
        except Exception:
            time.sleep(3 * (i + 1))
    return None


out = {}
for name, term in LABELS.items():
    s = get("https://api.discogs.com/database/search?" + urllib.parse.urlencode({"q": term, "type": "label", "per_page": 5}))
    hits = (s or {}).get("results", [])
    best = next((h for h in hits if h["title"].lower() == term.lower()), hits[0] if hits else None)
    if not best:
        out[name] = {"error": "not found"}; continue
    lab = get(f"https://api.discogs.com/labels/{best['id']}") or {}
    rel = get(f"https://api.discogs.com/labels/{best['id']}/releases?per_page=100&sort=year&sort_order=desc") or {}
    artists = collections.Counter(re.sub(r"\s*\(\d+\)$", "", r.get("artist", "")) for r in rel.get("releases", [])
                                  if r.get("artist") and r["artist"].lower() not in ("various", "various artists"))
    years = sorted(r["year"] for r in rel.get("releases", []) if r.get("year"))
    out[name] = {"discogs_id": best["id"], "discogs_title": best["title"], "url": f"https://www.discogs.com/label/{best['id']}",
                 "profile": (lab.get("profile") or "")[:1500], "contact": (lab.get("contact_info") or "")[:300],
                 "parent": (lab.get("parent_label") or {}).get("name"), "sublabels": [x["name"] for x in lab.get("sublabels", [])][:10],
                 "urls": lab.get("urls", [])[:6], "recent_top_artists": [a for a, _ in artists.most_common(12)],
                 "release_count": (rel.get("pagination") or {}).get("items"), "recent_years": [years[0], years[-1]] if years else None}
    print(f"{name}: {best['title']} ({out[name]['release_count']} releases)", flush=True)
    time.sleep(1.2)
json.dump(out, open(OUT, "w"), indent=1, ensure_ascii=False)
