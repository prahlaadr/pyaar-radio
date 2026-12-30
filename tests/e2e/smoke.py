#!/usr/bin/env python3
"""Browser smoke test for playback: drives a real headless Chrome against the site.

These are the things that were broken or slow before Dec 2026, checked the way a listener
would hit them. Run it after any change to src/app/page.tsx or the player:

    uv run --with playwright python tests/e2e/smoke.py                       # the live site
    uv run --with playwright python tests/e2e/smoke.py http://localhost:3000 # a local build
    uv run --with playwright python tests/e2e/smoke.py --only liked,channel  # some checks
    uv run --with playwright python tests/e2e/smoke.py --headed              # watch it

Needs Google Chrome installed (uses it via Playwright; nothing else is downloaded). It
plays real YouTube / Bandcamp embeds, so it needs the internet. Run it from a laptop:
YouTube refuses to play for a data-centre browser (seen in GitHub Actions, 2026-12-19),
which fails first-audio, skip-speed, liked and channel there. The Actions job
(.github/workflows/smoke.yml) therefore runs only the other five. Takes about 4 minutes.

What it reads: the page's Media Session (title / album / cover of the current song, the
same thing the lock screen shows) and the <video> elements inside the two YouTube
players. It finds controls by their visible text and tooltips ("Next", "Hide sidebar",
"All songs"), so renaming those means updating this file.

Exit code 1 if any check fails. SKIP means the library had nothing to test with.
"""
import csv, json, os, re, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ONLY = next((sys.argv[i + 1].split(",") for i, a in enumerate(sys.argv) if a == "--only" and i + 1 < len(sys.argv)), None)
# the site to test: the first argument that is neither a flag nor the value of --only
args = [a for i, a in enumerate(sys.argv[1:], 1) if not a.startswith("--") and sys.argv[i - 1] != "--only"]
BASE = (args[0] if args else "https://radio.pyaarproject.org").rstrip("/")
HEADED = "--headed" in sys.argv

# Generous limits: this guards against regressions (seconds), not micro-tuning.
FIRST_AUDIO_MAX_S = 15      # page load -> first sound, autoplay link
SKIP_MAX_MS = 2500          # Next -> sound, when the next song was buffered
DEAD_SKIP_MAX_S = 15        # an unplayable song must be left within this. Usually 1 to 4 s; YouTube is
                            # sometimes slow to report a bad video (7.7 s seen), which is not a stall

# The site's login (ADMIN_TOKEN in Vercel). Without it only the visitor checks can run against
# a deployed site; `bun run dev` needs none.
TOKEN = os.environ.get("ADMIN_TOKEN")
VISITOR_CHECKS = ("visitor", "visitor-app")
RESULTS = []


class Skip(Exception):
    pass


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


# ---------- reading the page ----------
def now(page):
    """{'title', 'album', 'art'} of the current song, from the Media Session; None if nothing plays."""
    return page.evaluate("""() => { const m = navigator.mediaSession.metadata;
        return m ? {title: m.title, album: m.album || '', art: m.artwork.length} : null }""")


def title(page):
    n = now(page)
    return n["title"] if n else None


def videos(page):
    out = []
    for f in page.frames:
        if "youtube.com/embed" in f.url:
            try:
                out.append(f.evaluate("""() => { const v = document.querySelector('video');
                    return v ? {t: v.currentTime, paused: v.paused, muted: v.muted} : null }"""))
            except Exception:
                out.append(None)
    return out


def audible(page):
    """How many YouTube players are making sound right now."""
    return sum(1 for v in videos(page) if v and not v["paused"] and not v["muted"] and v["t"] > 0.05)


def wait_audio(page, timeout_s):
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        if audible(page):
            return time.time() - t0
        page.wait_for_timeout(50)
    return None


def next_btn(page):
    return page.locator('button[title="Next"]:visible').first


def prev_btn(page):
    return page.locator('button[title="Previous"]:visible').first


def press_next(page, settle_ms=1200):
    """Press Next and wait until the song changes. Returns the new title."""
    old = title(page)
    next_btn(page).click()
    t0 = time.time()
    while time.time() - t0 < 10 and title(page) == old:
        page.wait_for_timeout(50)
    page.wait_for_timeout(settle_ms)
    return title(page)


def play_buttons(page):
    return page.locator('button[title="Play"], button[title="Preview"]')


def shown_titles(page, n):
    """Song names of the first n rows of the list on screen, read from the row beside each play button."""
    return page.evaluate("""(n) => [...document.querySelectorAll('button[title="Play"], button[title="Preview"]')].slice(0, n).map(b => {
        let r = b.parentElement;
        while (r && r.innerText.split('\\n').filter(x => x.trim()).length < 3) r = r.parentElement;
        return r.innerText.split('\\n').map(x => x.trim()).filter(x => x && x !== '▶')[0] })""", n)


def player_bar(page):
    return page.locator("div.fixed.bottom-0.right-0").first.inner_text().replace("\n", " | ")


def open_tab(page, name):
    page.goto(BASE + "/")
    page.get_by_role("button", name=name, exact=True).first.click()


# ---------- the checks ----------
def t_first_audio(page):
    """An autoplay link starts playing, with exactly one player audible and lock-screen info set."""
    page.goto(BASE + "/?autoplay=1", wait_until="commit")
    took = wait_audio(page, FIRST_AUDIO_MAX_S + 15)
    check(took is not None, "no sound after an autoplay link")
    check(took <= FIRST_AUDIO_MAX_S, f"first sound took {took:.1f} s (limit {FIRST_AUDIO_MAX_S} s)")
    page.wait_for_timeout(1500)
    check(audible(page) == 1, f"{audible(page)} players audible, expected 1")
    n = now(page)
    check(n and n["title"], "no song title in the Media Session")
    check(n["art"] > 0, "no cover art in the Media Session")
    check(page.evaluate("navigator.mediaSession.playbackState") == "playing", "playbackState is not 'playing'")
    return f"first sound after {took:.1f} s"


def t_skip_speed(page):
    """Radio: the next song is buffered ahead, so Next is near-instant; never two players audible."""
    page.goto(BASE + "/?autoplay=1", wait_until="commit")
    check(wait_audio(page, 30) is not None, "radio did not start")
    times = []
    for _ in range(5):
        page.wait_for_timeout(6000)          # let the next song be picked and buffered
        old = title(page)
        t0 = time.time()
        next_btn(page).click()
        ms = None
        while time.time() - t0 < 15:
            if title(page) != old and any(v and not v["paused"] and not v["muted"] and 0.05 < v["t"] < 8 for v in videos(page)):
                ms = round((time.time() - t0) * 1000)
                break
            page.wait_for_timeout(20)
        check(ms is not None, "Next did not lead to a playing song within 15 s")
        times.append(ms)
        check(audible(page) <= 1, "two players audible after Next")
    times.sort()
    median = times[len(times) // 2]
    check(median <= SKIP_MAX_MS, f"median Next-to-sound {median} ms (limit {SKIP_MAX_MS} ms); all: {times}")
    bar = player_bar(page)
    check("FROM" in bar.upper() and "RADIO" in bar.upper(), f"player bar does not say where the song is from: {bar[-120:]}")
    return f"Next-to-sound median {median} ms {times}"


def t_liked(page):
    """Liked: Next follows the order on screen, Previous goes back, fast repeated Next lands on the right row."""
    open_tab(page, "♥ Liked")
    page.wait_for_function("document.body.innerText.includes('Liked Songs')", timeout=40000)
    page.wait_for_timeout(2500)
    shown = shown_titles(page, 14)
    check(len(shown) >= 12, f"only {len(shown)} liked rows on screen")
    play_buttons(page).nth(1).click()
    page.wait_for_timeout(1500)
    seq = [title(page)] + [press_next(page, 600) for _ in range(3)]
    check(seq == shown[1:5], f"played {seq}, on screen {shown[1:5]}")
    prev_btn(page).click()
    page.wait_for_timeout(900)
    check(title(page) == shown[3], f"Previous gave {title(page)!r}, expected {shown[3]!r}")
    for _ in range(6):                       # 6 presses 80 ms apart: the last one must win
        next_btn(page).click()
        page.wait_for_timeout(80)
    page.wait_for_timeout(2500)
    check(title(page) == shown[9], f"after 6 fast Next: {title(page)!r}, expected row 10 {shown[9]!r}")
    check("LIKED" in player_bar(page).upper(), "player bar does not say 'From Liked'")
    return "order, Previous and 6 fast Nexts correct"


def t_channel(page):
    """A channel: Next stays in the channel, and songs that cannot be played are skipped.

    Every playlist file the page loads is rewritten on the way in: half the songs get a
    video ID that does not exist (title prefixed CH-DEAD), the rest are prefixed CH-LIVE.
    Searches are answered with "nothing found", so a dead song has no way to play."""
    def tag(route):
        resp = route.fetch()
        try:
            d = resp.json()
        except Exception:
            return route.fulfill(response=resp)
        if isinstance(d, dict) and isinstance(d.get("tracks"), list):
            for i, t in enumerate(d["tracks"]):
                if i % 2 == 0:
                    t["title"] = "CH-LIVE " + t.get("title", "")
                else:
                    t["title"] = "CH-DEAD " + t.get("title", "")
                    t["videoId"] = "zz" + str(abs(hash(d.get("playlistId", "") + str(i))) % 10 ** 9).zfill(9)
        route.fulfill(status=200, content_type="application/json", body=json.dumps(d))

    page.route("**/playlists/*.json", lambda r: r.continue_() if "_index" in r.request.url else tag(r))
    # a channel's SoundCloud-only songs come from their own file; leave them out so every
    # song in play carries a CH- prefix
    page.route("**/data/channel-soundcloud/*.json", lambda r: r.fulfill(status=404, body=""))
    page.route("**/api/search-yt**", lambda r: r.fulfill(status=200, content_type="application/json", body='{"videoId":null}'))
    page.route("**/api/search-sc**", lambda r: r.fulfill(status=200, content_type="application/json", body='{"soundcloudId":null}'))
    try:
        open_tab(page, "Channels")
        page.wait_for_timeout(2500)
        page.get_by_role("button", name="Labels").first.click()
        page.wait_for_timeout(500)
        # the ▶ on the first label card: play that channel shuffled
        page.locator('span[title="Play this channel (shuffle)"]').first.click()
        page.wait_for_timeout(4000)
        check(title(page), "the channel did not start")
        seen, dead_title, dead_since, worst = [], None, 0.0, 0.0
        t0, presses = time.time(), 0
        while time.time() - t0 < 40:
            t = title(page) or ""
            if not seen or seen[-1] != t:
                seen.append(t)
            if t.startswith("CH-DEAD"):
                if t != dead_title:                      # time each unplayable song on its own:
                    dead_title, dead_since = t, time.time()   # several in a row are several skips
                worst = max(worst, time.time() - dead_since)
            else:
                dead_title = None
            if time.time() - t0 > 8 * (presses + 1):
                next_btn(page).click()
                presses += 1
            page.wait_for_timeout(200)
        check(all(t.startswith("CH-") for t in seen), f"left the channel: {[t for t in seen if not t.startswith('CH-')][:3]}")
        check(worst <= DEAD_SKIP_MAX_S, f"sat on an unplayable song for {worst:.1f} s (limit {DEAD_SKIP_MAX_S} s)")
        check(not (title(page) or "").startswith("CH-DEAD") or worst < DEAD_SKIP_MAX_S, "ended on an unplayable song")
        dead = sum(1 for t in seen if t.startswith("CH-DEAD"))
        return f"{len(seen)} songs, all from the channel; {dead} unplayable ones skipped (longest {worst:.1f} s)"
    finally:
        page.unroute("**/playlists/*.json")
        page.unroute("**/data/channel-soundcloud/*.json")
        page.unroute("**/api/search-yt**")
        page.unroute("**/api/search-sc**")


def pick_album():
    """A saved album with 5 to 15 songs, from the repo's own data. (title, artist, [song titles in order])"""
    idx = os.path.join(ROOT, "public", "data", "albums.csv")
    if not os.path.exists(idx):
        raise Skip("no public/data/albums.csv beside this script")
    with open(idx, encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            p = os.path.join(ROOT, "albums", f"{r['browseId']}.json")
            if not (5 <= int(r.get("trackCount") or 0) <= 15) or not os.path.exists(p) or r["artist"] == "Various Artists":
                continue
            tracks = [t["title"] for t in json.load(open(p, encoding="utf-8")).get("tracks", [])]
            if len(tracks) >= 5 and len(set(tracks)) == len(tracks):
                return r["title"], r["artist"], tracks
    raise Skip("no suitable saved album found")


def t_album_order(page):
    """An album lists and plays in album order, not A to Z."""
    album, artist, tracks = pick_album()
    open_tab(page, "Albums")
    page.get_by_placeholder("SEARCH ALBUM / ARTIST...").wait_for(timeout=40000)
    page.wait_for_timeout(3000)
    page.get_by_placeholder("SEARCH ALBUM / ARTIST...").fill(album)
    page.wait_for_timeout(1000)
    page.get_by_text(album, exact=True).first.click()
    page.wait_for_timeout(3500)
    shown = [s for s in shown_titles(page, 20) if s]
    in_album = [s for s in shown if s in tracks]
    check(len(in_album) >= 4, f"only {len(in_album)} of the album's songs are listed for {album!r}")
    expected = [t for t in tracks if t in in_album]
    check(in_album == expected, f"{album!r} listed as {in_album[:5]}, album order is {expected[:5]}")
    play_buttons(page).first.click()
    page.wait_for_timeout(1500)
    seq = [title(page)] + [press_next(page, 500) for _ in range(2)]
    check(seq == shown[:3], f"played {seq}, listed {shown[:3]}")
    check(album.upper()[:20] in player_bar(page).upper(), "player bar does not name the album it is playing from")
    return f"{album!r}: {len(in_album)} songs in album order, plays in that order"


def t_album_shuffle(page):
    """Albums: 'All songs' lists a filter's songs, and Shuffle + Next stay inside them."""
    _, artist, _ = pick_album()
    open_tab(page, "Albums")
    box = page.get_by_placeholder("SEARCH ALBUM / ARTIST...")
    box.wait_for(timeout=40000)
    page.wait_for_timeout(3000)
    box.fill(artist)
    page.wait_for_timeout(1000)
    page.get_by_role("button", name="All songs").click()
    page.wait_for_function("/\\d+ SONGS · \\d+ ALBUMS/i.test(document.body.innerText)", timeout=30000)
    n_songs = int(page.evaluate("document.body.innerText.match(/([\\d,]+) SONGS · [\\d,]+ ALBUMS/i)[1].replace(/,/g, '')"))
    check(n_songs > 0, f"'All songs' is empty for {artist!r}")
    page.get_by_role("button", name="▶ Shuffle").click()
    page.wait_for_timeout(2000)
    first = now(page)
    check(first, "Shuffle did not start a song")
    albums = {first["album"]} | {(press_next(page, 400), now(page)["album"])[1] for _ in range(4)}
    # The song list is virtualized (only the rows on screen are in the page), so compare with
    # the saved albums the search matches, from the repo's own data, not with the page text.
    with open(os.path.join(ROOT, "public", "data", "albums.csv"), encoding="utf-8", newline="") as f:
        allowed = {r["title"].lower() for r in csv.DictReader(f) if artist.lower() in f'{r["title"]} {r["artist"]}'.lower()}
    stray = [a for a in albums if a and a.lower() not in allowed]
    check(not stray, f"Shuffle left the filter: {stray}")
    return f"{artist!r}: {n_songs} songs, 5 shuffled plays all inside the filter"


def t_bandcamp(page):
    """A Bandcamp-only song shows Bandcamp's player, and pressing play in it is noticed."""
    ml, ids = os.path.join(ROOT, "public", "data", "masterlist.csv"), os.path.join(ROOT, "public", "data", "bandcamp-ids.json")
    if not (os.path.exists(ml) and os.path.exists(ids)):
        raise Skip("no masterlist.csv / bandcamp-ids.json beside this script")
    known = json.load(open(ids, encoding="utf-8"))
    cands = []
    with open(ml, encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            k = f"{r['Track Name'].strip().lower()}:::{r['Artist Name(s)'].strip().lower()}"
            if r.get("Source") == "Bandcamp" and not r.get("Video ID") and k in known and len(r["Track Name"]) > 8:
                cands.append(r["Track Name"])
                if len(cands) == 4:
                    break
    if not cands:
        raise Skip("no Bandcamp-only song in the masterlist")
    frame = page.locator('iframe[title="Bandcamp player"]')
    for name in cands:
        page.goto(BASE + "/")
        page.wait_for_timeout(1500)
        page.get_by_placeholder("Search...").fill(name)
        try:
            page.locator('button[title="Preview"]').first.wait_for(timeout=15000)
        except Exception:
            continue
        page.locator('button[title="Preview"]').first.click()
        page.wait_for_timeout(4000)
        if "bandcamp.com/EmbeddedPlayer" in (frame.get_attribute("src") or ""):
            break
    else:
        raise Skip(f"none of {cands} opened Bandcamp's player (the live site's data may be newer than this checkout)")
    check(frame.is_visible(), "Bandcamp's player is not visible")
    hint = page.get_by_text("Bandcamp only: press play here")
    check(hint.is_visible(), "no 'press play here' hint")
    box = frame.bounding_box()
    page.mouse.click(box["x"] + 21, box["y"] + 21)          # the embed's play button, at its left edge
    page.wait_for_timeout(5000)
    check(not hint.is_visible(), "pressing play inside Bandcamp's player was not noticed")
    return f"{name!r} played in Bandcamp's player"


def t_sidebar(page):
    """The sidebar hides, stays hidden after a reload, and comes back."""
    page.goto(BASE + "/")
    page.evaluate("localStorage.removeItem('pyaar-sidebar')")
    page.reload()
    page.get_by_title("Hide sidebar").click()
    check(page.get_by_title("Show sidebar").is_visible(), "no tab to bring the sidebar back")
    page.reload()
    page.wait_for_timeout(2000)
    check(page.get_by_title("Show sidebar").is_visible(), "sidebar came back by itself after a reload")
    page.get_by_title("Show sidebar").click()
    check(page.get_by_title("Hide sidebar").is_visible(), "sidebar did not come back")
    return "hide, reload, show"


def t_channel_filter(page):
    """Channels: the Labels chip leaves only label channels."""
    open_tab(page, "Channels")
    page.wait_for_timeout(3000)
    page.get_by_role("button", name="Labels").first.click()
    page.wait_for_timeout(500)
    text = page.evaluate("document.body.innerText")
    check("\nARTIST CRATES " not in text and "\nMINE " not in text, "other sections still shown with Labels selected")
    check("\nLABELS " in text, "the Labels section is missing")
    page.get_by_role("button", name="All").first.click()
    return "Labels chip filters, All restores"


def status_of(page, path):
    return page.request.get(BASE + path, max_redirects=0).status


def t_visitor(page):
    """Not logged in: the channels' files are served, the library's are not."""
    get = lambda path: page.request.get(BASE + path).json()
    if status_of(page, "/data/albums.csv") == 200 and "localhost" in BASE:
        raise Skip("this local server is open (no ADMIN_TOKEN)")
    private = ["/data/masterlist.csv", "/data/masterlist.parquet", "/data/liked.csv", "/data/liked-ids.json",
               "/data/albums.csv", "/data/artists.csv", "/data/artists.json", "/data/radio-seed.json", "/data/tamil.csv",
               "/data/sc.json", "/data/radar-alerts.json", "/data/throughlines.json", "/data/%6dasterlist.csv",
               "/api/crate", "/api/sc-playlist?id=1"]
    open_ = [p for p in private if status_of(page, p) == 200]
    check(not open_, f"open to anyone: {open_}")
    cached = page.request.get(BASE + "/data/masterlist.parquet").headers.get("cache-control", "")
    check("immutable" not in cached, "browsers would remember the refusal of the library after a login")
    pages = [p for p in ("/radar", "/crate", "/artist/bonobo") if status_of(page, p) == 200]
    check(not pages, f"library pages open to anyone: {pages}")
    # An empty body, so nothing starts if the lock is ever missing. /api/radar/refresh takes no
    # body and would start a scan, so it is not tried here.
    for path in ("/api/channels/like", "/api/radar/apply", "/api/radar/triage", "/api/crate"):
        status = page.request.post(BASE + path, data="", max_redirects=0).status
        check(status == 401, f"{path} answers a visitor with {status}")
    ids = {i for c in get("/data/channels.json")["channels"] for i in [c.get("playlistId"), *c.get("parts", [])] if i}
    index = get("/playlists/_index.json")["playlists"]
    listed = {p["playlistId"] for p in index}
    check(ids <= listed, "the index visitors get is missing a channel")
    monthly = [p for p in index if p["playlistId"] not in ids]
    stray = [p["title"] for p in monthly if not re.match(r"\w+\s*['‘’]?\d{2}\s*$", p["title"].strip())]
    check(not stray, f"the index names playlists that are neither channels nor monthly: {stray[:3]}")
    check(len(monthly) > 1, "the monthly playlists are missing")
    shut = [p["title"] for p in monthly if status_of(page, f"/playlists/{p['playlistId']}.json") != 200]
    check(not shut, f"monthly playlists refused: {shut[:3]}")
    shut = [p for p in ("/tv", "/sets", "/data/nts.json", "/data/tv/channels.json", "/data/tamil-channel.json",
                         "/cli/install.sh", "/cli/pyaar-channels") if status_of(page, p) != 200]
    check(not shut, f"refused, but public: {shut}")
    dead = [i for i in list(ids)[:10] if status_of(page, f"/playlists/{i}.json") != 200]
    check(not dead, f"channel playlists refused: {dead}")
    with open(os.path.join(ROOT, "public", "playlists", "_index.json"), encoding="utf-8") as f:
        others = [p["playlistId"] for p in json.load(f)["playlists"] if p["playlistId"] not in listed]
    leaks = [i for i in others[:20] if status_of(page, f"/playlists/{i}.json") == 200]
    check(not leaks, f"private playlists open to anyone: {leaks}")
    return f"{len(ids)} channel and {len(monthly)} monthly playlists public, library refused"


def t_visitor_app(page):
    """Not logged in: channels, monthly playlists, Tamil, NTS and TV work; no library, no refused file."""
    if status_of(page, "/data/albums.csv") == 200 and "localhost" in BASE:
        raise Skip("this local server is open (no ADMIN_TOKEN)")
    refused = []
    page.on("response", lambda r: refused.append(r.url) if r.url.startswith(BASE) and r.status == 401 else None)
    page.goto(BASE + "/?tab=liked")
    page.get_by_role("link", name="Log in").wait_for(timeout=20000)
    page.get_by_text("Perfectly Imperfect").first.wait_for(timeout=20000)
    for name in ("Browse", "Albums", "Setlists", "♥ Liked", "Radio"):
        check(page.get_by_role("button", name=name, exact=True).count() == 0, f"a visitor sees the {name} button")
    check(page.get_by_text("Throughlines", exact=True).count() == 0, "a visitor sees Throughlines")
    page.get_by_text("Perfectly Imperfect").first.click()
    page.locator('button[title^="Play, then keep going"]').first.wait_for(timeout=20000)
    page.locator('button[title^="Play, then keep going"]').first.click()
    page.wait_for_timeout(1500)
    first = title(page)
    check(first, "the channel did not start")
    check(press_next(page) != first, "Next did not move on")
    play = page.locator('button[title^="Play, then keep going"]').first
    page.get_by_role("button", name="← Channels").click()
    page.get_by_role("button", name="Show all", exact=True).click()
    page.get_by_text("Mirch 23").first.click()
    play.click()
    page.wait_for_timeout(1000)
    check("MIRCH 23" in player_bar(page).upper(), "a monthly playlist did not play")
    page.goto(BASE + "/tamil")               # visitors are sent to the channel
    play.wait_for(timeout=20000)
    play.click()
    page.wait_for_timeout(1000)
    check("TAMIL" in player_bar(page).upper(), "the Tamil channel did not play")
    page.get_by_role("button", name="NTS", exact=True).click()
    page.get_by_text("Saved Episodes").wait_for(timeout=20000)
    page.get_by_role("button", name="TV", exact=True).click()
    page.get_by_text("Jeopardy").first.wait_for(timeout=20000)
    check(not refused, f"the page asked for refused files: {refused[:3]}")
    return "channels, monthly playlists, Tamil, NTS and TV; no library"


TESTS = [
    ("visitor", t_visitor), ("visitor-app", t_visitor_app),
    ("first-audio", t_first_audio), ("skip-speed", t_skip_speed), ("liked", t_liked), ("channel", t_channel),
    ("album-order", t_album_order), ("album-shuffle", t_album_shuffle), ("bandcamp", t_bandcamp),
    ("sidebar", t_sidebar), ("channel-filter", t_channel_filter),
]


def main():
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit("needs Playwright:  uv run --with playwright python tests/e2e/smoke.py")
    try:
        urllib.request.urlopen(BASE + "/", timeout=20)
    except Exception as e:
        sys.exit(f"cannot reach {BASE}: {e}")
    print(f"smoke test against {BASE}\n")
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=not HEADED,
                                    args=["--autoplay-policy=no-user-gesture-required"])
        for name, fn in TESTS:
            if ONLY and name not in ONLY:
                continue
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})   # fresh storage per check
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)[:200]))
            t0 = time.time()
            try:
                if name not in VISITOR_CHECKS:
                    if TOKEN:
                        ok = page.request.post(BASE + "/api/login", data={"password": TOKEN}).ok
                        check(ok, "could not log in with ADMIN_TOKEN")
                    elif status_of(page, "/data/albums.csv") == 401:
                        raise Skip("needs the site login: set ADMIN_TOKEN")
                detail = fn(page)
                check(not errors, f"JavaScript error on the page: {errors[0]}" if errors else "")
                status = "ok  "
            except Skip as e:
                status, detail = "SKIP", str(e)
            except AssertionError as e:
                status, detail = "FAIL", str(e)
            except Exception as e:                      # a missing button, a timeout: also a failure
                status, detail = "FAIL", f"{type(e).__name__}: {str(e).splitlines()[0][:200]}"
            RESULTS.append(status)
            print(f"{status} {name:15} {detail}  ({time.time() - t0:.0f} s)", flush=True)
            ctx.close()
        browser.close()
    fails = RESULTS.count("FAIL")
    print(f"\n{RESULTS.count('ok  ')} passed, {fails} failed, {RESULTS.count('SKIP')} skipped")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
