#!/usr/bin/env python3
"""
Final-phase `[sync]` playlist builds (run AFTER the casualty re-run, serialized):
  - Nina Kraviz  : standalone inspo
  - Soulection   : standalone inspo
  - Four Tet     : four_tet inspo UNION the two "Four Tet's Crate (goated)" playlists
                   (A+B, read from local snapshots, already have video ids), deduped
  - Afro         : deduped inspo of 7 kept artists (Vanyfox, Sango, Vhoor, Danifox,
                   Lycox, Enchufada, Branko) - Sirene and the 5 Deep Cuts excluded
Auto-parts anything over the 5k cap. Reuses inspo_to_ytm (resolve_inspo / publish).

Run from ~/Projects/01-web-apps/pyaar-radio (browser.json + public/playlists/).
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import inspo_to_ytm as ib

FOUR_TET_CRATES = ["PL6LTKg9AoNs12DNlVGvwJyUxFMrNM4gWA", "PL6LTKg9AoNs2DrAquv_idEAhv9CgIU00s"]
AFRO_KEEP = ["vanyfox", "sango", "vhoor", "danifox", "lycox", "enchufada", "branko"]


def standard(stem):
    try:
        ib.build(stem)
    except Exception as e:
        print(f"FAIL {stem}: {e}", flush=True)


def four_tet():
    try:
        ids, nrows, miss = ib.resolve_inspo("four_tet")
        ab = []
        for pid in FOUR_TET_CRATES:
            d = json.load(open(f"public/playlists/{pid}.json"))
            ab += [t["videoId"] for t in d.get("tracks", []) if t.get("videoId")]
        seen, union = set(), []
        for v in ids + ab:                       # inspo first, then crates A+B
            if v and v not in seen:
                seen.add(v); union.append(v)
        parts = ib.publish("[sync][Four Tet]", union)
        print(f"[sync][Four Tet]: inspo {len(ids)} + crates(A+B uniq {len(set(ab))}) "
              f"= {len(union)} unique -> {[t for t,_ in parts]}", flush=True)
    except Exception as e:
        print(f"FAIL Four Tet: {e}", flush=True)


def afro():
    try:
        seen, aids = set(), []
        for stem in AFRO_KEEP:
            ids, _, _ = ib.resolve_inspo(stem)
            for v in ids:
                if v not in seen:
                    seen.add(v); aids.append(v)
            print(f"  afro: +{stem} -> running total {len(aids)}", flush=True)
        parts = ib.publish("[sync][Afro]", aids)
        print(f"[sync][Afro]: {len(aids)} unique across {len(AFRO_KEEP)} artists "
              f"(Sirene + Deep Cuts excluded) -> {[t for t,_ in parts]}", flush=True)
    except Exception as e:
        print(f"FAIL Afro: {e}", flush=True)


if __name__ == "__main__":
    standard("nina_kraviz")
    standard("soulection")
    four_tet()
    afro()
    print("NEW BATCH DONE", flush=True)
