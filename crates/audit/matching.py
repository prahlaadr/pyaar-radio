"""Shared, version-preserving song matching for crate audits (YouTube Music staging
and the SoundCloud fallback). A remix/edit/dub/VIP/live/a cappella, or a bare
remixer name in parentheses, must match the same version; a plain title never
matches a remix. Artists match on near-identical names or whole-word subsets."""
import difflib, re, unicodedata

VERSION_WORDS = r"a ?cappella|acapella|vocal|remix|mix|edit|dub|vip|rework|bootleg|version|refix|flip|remaster(?:ed)?|live|acoustic|instrumental|extended|radio|re-?edit|reprise"
BAD = ("karaoke", "cover", "tribute", "made famous", "in the style of", "8d audio", "slowed", "sped up", "nightcore")
NO_VERSION = {"original mix", "original", "original version", "album version", "main mix"}

def slug(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " and ")
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())

IGNORE_PAREN = re.compile(r"^\s*(feat|ft|featuring|prod|produced|with|from|taken from)\b|remaster|explicit|clean|bonus|official|audio|video|^\s*\d{4}\s*$", re.I)

def split_version(title):
    """(base title, frozenset of version tags). Every (...) / [...] part counts as a
    version tag (a bare remixer name like "(Schlachthofbronx)" is a version) except
    feat./prod./from/remaster notes; so does a trailing ' - X Remix' segment."""
    t = title or ""
    tags = [m for m in re.findall(r"[\(\[]([^\)\]]*)[\)\]]", t) if not IGNORE_PAREN.search(m)]
    t = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", t)
    segs = re.split(r"\s[-–]\s", t)
    base = segs[0]
    for s in segs[1:]:
        if re.search(VERSION_WORDS, s, re.I): tags.append(s)
        else: base += " " + s
    base = re.sub(r"\b(feat|ft|featuring)\b.*", "", base, flags=re.I)
    tags = {slug(x) for x in tags} - NO_VERSION - {""}
    return slug(base), frozenset(tags)

def artist_names(s):
    return [slug(x) for x in re.split(r",|&| and | x | feat\.? | ft\.? |featuring|;|/| vs\.? ", s or "", flags=re.I) if slug(x)]

def ratio(a, b): return difflib.SequenceMatcher(None, a, b).ratio() if a and b else 0.0

def artist_ok(src, cand_names):
    """Some credited artist matches: near-identical name, or one name's words are a
    whole-word subset of the other's ("Frankie Valli" in "Frankie Valli & The Four
    Seasons"), never a bare substring ("Self" is not "Selfsays") or an empty name."""
    want, have = artist_names(src), [slug(n) for n in cand_names if slug(n)]
    for w in want:
        for h in have:
            if ratio(w, h) >= 0.9: return True
            ws, hs = set(w.split()), set(h.split())
            if min(len(w), len(h)) >= 4 and (ws <= hs or hs <= ws): return True
    return False

def key(title, artist):
    b, v = split_version(title)
    a = artist_names(artist)
    return (b, tuple(sorted(v)), a[0] if a else "")

