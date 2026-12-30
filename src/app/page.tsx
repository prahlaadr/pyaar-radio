"use client";

import Link from "next/link";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { useVirtualizer } from "@tanstack/react-virtual";
import { query, queryArtists, isMasterlistReady, warmMasterlist, fetchSetlistManifest, fetchSetlistCSV } from "@/lib/duckdb";
import { buildArtistQuery, buildTracksQuery, buildTrackSearchQuery, buildBatchTrackLookupQuery, buildScoredRandomQuery, buildRadioPoolQuery, buildAlbumsTracksQuery, buildTamilQuery, buildIlaiyaraajaQuery, buildTagSectionQuery, buildFilteredTracksQuery, buildChapterSuggestionQuery, buildLikedTracksQuery, buildAlbumTracksQuery } from "@/lib/queries";

type SavedAlbum = { position: number | null; browseId: string; title: string; artist: string; year: string; trackCount: number; genres: string[] };
type AlbumSort = "recency" | "release" | "title" | "artist";
import type { RadioArtist } from "@/lib/queries";
import { loadArtistRows, filterArtistRows, type ArtistRow } from "@/lib/artist-filter";
import { getCompatibleKeys, sortByHarmonicFlow, getMostCommonKey } from "@/lib/camelot";
import type { Artist, Track, SetlistTrack, ArtistFilters, SavedSetlists, SetlistManifestEntry, SetlistChapter, ChapterType } from "@/lib/types";
import { FilterPanel, type SectionMode } from "@/components/filter-panel";
import { NtsGenreFilter, availableFacets, matchesNtsFilter } from "@/components/nts-genre-filter";
import { NTS_SUBGENRES, NTS_TOKEN_TO_TOP, NTS_FACETS_LIKED, NTS_FACETS_BROWSE } from "@/lib/nts-genre-map";

// NTS facets each surface actually has songs for — prunes the filter chips so
// playlist-only genres (by artists you don't follow) don't appear on Liked/Browse.
const LIKED_PRESENT = new Set(NTS_FACETS_LIKED);
const BROWSE_PRESENT = new Set(NTS_FACETS_BROWSE);
import { ArtistList } from "@/components/artist-list";
import { TrackList } from "@/components/track-list";
import { LibraryTrackList } from "@/components/library-track-list";
import { SectionTrackList } from "@/components/section-track-list";
import { SetlistPanel } from "@/components/setlist";
import { Crate } from "@/components/crate";
import { ImportModal } from "@/components/import-modal";
import { PlaylistPicker } from "@/components/playlist-picker";
import { fetchPlaylistIndex, fetchPlaylist } from "@/lib/playlists";
import type { PlaylistIndexEntry } from "@/lib/types";
import { YouTubePlayer, type YouTubePlayerHandle } from "@/components/youtube-player";
import { NtsPanel } from "@/components/nts-panel";
import { ScPanel } from "@/components/sc-panel";
import { ChannelsPanel } from "@/components/channels-panel";
import Fuse from "fuse.js";
import hotkeys from "hotkeys-js";


import { slugify } from "@/lib/slugify";
import { applyOverrides, loadOverrides } from "@/lib/artist-overrides";
import { AdminArtistEditor } from "@/components/admin-artist-editor";
import type { TVChannel, TVChannelData } from "@/lib/tv-types";
import { getNowPlaying } from "@/lib/tv-schedule";
import { TvPlayer, type TvPlayerHandle } from "@/components/tv-player";
import { TvGuide } from "@/components/tv-guide";

// Only downloaded when opened: it brings a video encoder
const MixArtCreator = dynamic(() => import("@/components/mix-art-creator"), { ssr: false });

const DEFAULT_FILTERS: ArtistFilters = {
  channels: [],
  samay: null,
  desi: null,
  vibes: [],
  tags: [],
  pillars: [],
  ntsGenres: [],
  ntsSubgenres: [],
  bpmMin: 0,
  bpmMax: 300,
  halfTime: false,
  search: "",
};

// "artist|title" key for hydrated genres of rows with no Video ID (mirrors
// track_key() in scripts/enrich_genres.py).
function trackKey(artists: string, title: string): string {
  const n = (x: string) => (x || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  // primary artist, same rules as primary_artist() in enrich_genres.py
  let a = (artists || "").trim();
  if (a.includes(";")) a = a.split(";")[0];
  else if (a.includes(" & ")) a = a.split(" & ")[0];
  else if (a.includes(", and ") || (a.match(/,/g) || []).length >= 2) a = a.split(",")[0];
  return `${n(a.trim())}|${n(title)}`;
}

// YT Music playlists that also feed a section page (/ambient), on top of its masterlist tag.
const SECTION_PLAYLISTS: Record<string, string[]> = {
  ambient: ["PL6LTKg9AoNs2QhGk_I7un6ovBNmb6Ggxe"],   // Lounge (for a chill ambience)
};

function parseUrlParams(): { filters: Partial<ArtistFilters>; artist: string | null; tab: "browse" | "setlists" | "liked" | "albums" | "nts" | "sc" | "channels" | null; track: string | null; autoplay: boolean; tamil: boolean; ilaiyaraaja: boolean; section: SectionMode; view: "artists" | "tracks"; tvChannel: string | null; tvVideo: string | null; tvTime: number } {
  if (typeof window === "undefined") return { filters: {}, artist: null, tab: null, track: null, autoplay: false, tamil: false, ilaiyaraaja: false, section: "browse", view: "artists", tvChannel: null, tvVideo: null, tvTime: 0 };
  const p = new URLSearchParams(window.location.search);
  const filters: Partial<ArtistFilters> = {};

  const channel = p.get("channel");
  if (channel) filters.channels = channel.split(",").filter(Boolean) as ArtistFilters["channels"];

  const samay = p.get("samay");
  if (samay) filters.samay = samay as ArtistFilters["samay"];

  const desi = p.get("desi");
  if (desi) filters.desi = desi as ArtistFilters["desi"];

  const vibe = p.get("vibe");
  if (vibe) filters.vibes = vibe.split(",").filter(Boolean);

  const nts = p.get("nts");
  if (nts) filters.ntsGenres = nts.split(",").filter(Boolean);

  const ntssub = p.get("ntssub");
  if (ntssub) filters.ntsSubgenres = ntssub.split(",").filter(Boolean);

  const pillar = p.get("pillar");
  if (pillar) filters.pillars = pillar.split(",").filter(Boolean);

  const bpm = p.get("bpm");
  if (bpm) {
    const parts = bpm.split("-");
    filters.bpmMin = Number(parts[0]) || 0;
    filters.bpmMax = parts.length > 1 ? Number(parts[1]) || 300 : Number(parts[0]) || 300;
  }

  if (p.get("x2") === "1") filters.halfTime = true;

  const q = p.get("q");
  if (q) filters.search = q;

  // Support both ?artist=Name and /artist/slug
  let artist = p.get("artist");
  if (!artist) {
    const match = window.location.pathname.match(/^\/artist\/([^/]+)/);
    if (match) artist = decodeURIComponent(match[1]);
  }
  const tab = p.get("tab") as "browse" | "setlists" | "liked" | "albums" | "nts" | "sc" | "channels" | null;
  const track = p.get("t");
  const autoplay = p.get("autoplay") === "1";
  const pathname = window.location.pathname;
  const ilaiyaraaja = pathname === "/tamil/ilaiyaraaja";
  const tamil = pathname === "/tamil" || ilaiyaraaja;
  const section: SectionMode = pathname === "/tv" ? "tv" : pathname === "/ambient" ? "ambient" : "browse";
  const view = p.get("view") === "tracks" ? "tracks" as const : "artists" as const;
  const tvChannel = p.get("ch");
  const tvVideo = p.get("v");
  const tvTime = Number(p.get("t")) || 0;

  return { filters, artist, tab, track, autoplay, tamil, ilaiyaraaja, section, view, tvChannel, tvVideo, tvTime };
}

function buildUrlParams(filters: ArtistFilters, artistName: string | null, tab: "browse" | "setlists" | "liked" | "albums" | "nts" | "sc" | "channels", trackVideoId?: string | null, tamil?: boolean, browseView?: "artists" | "tracks", section?: SectionMode, ilaiyaraaja?: boolean, tvChannelId?: string | null, tvVideoId?: string | null, tvTimeOffset?: number): string {
  const p = new URLSearchParams();
  if (section === "tv") {
    if (tvChannelId) p.set("ch", tvChannelId);
    if (tvVideoId) p.set("v", tvVideoId);
    if (tvTimeOffset && tvTimeOffset > 0) p.set("t", String(Math.floor(tvTimeOffset)));
    const str = p.toString();
    return str ? `/tv?${str}` : "/tv";
  }
  if (filters.channels.length > 0) p.set("channel", filters.channels.join(","));
  if (filters.samay) p.set("samay", filters.samay);
  if (filters.desi) p.set("desi", filters.desi);
  if (filters.vibes.length > 0) p.set("vibe", filters.vibes.join(","));
  if (filters.ntsGenres.length > 0) p.set("nts", filters.ntsGenres.join(","));
  if (filters.ntsSubgenres.length > 0) p.set("ntssub", filters.ntsSubgenres.join(","));
  if (filters.pillars && filters.pillars.length > 0) p.set("pillar", filters.pillars.join(","));
  if (filters.bpmMin > 0 || filters.bpmMax < 300) {
    p.set("bpm", filters.bpmMin === filters.bpmMax ? `${filters.bpmMin}` : `${filters.bpmMin}-${filters.bpmMax}`);
  }
  if (filters.halfTime) p.set("x2", "1");
  if (filters.search) p.set("q", filters.search);
  if (tab === "setlists") p.set("tab", "setlists");
  if (tab === "liked") p.set("tab", "liked");
  if (tab === "albums") p.set("tab", "albums");
  if (tab === "nts") p.set("tab", "nts");
  if (tab === "sc") p.set("tab", "sc");
  if (tab === "channels") p.set("tab", "channels");
  if (trackVideoId) p.set("t", trackVideoId);
  if (browseView === "tracks") p.set("view", "tracks");

  const basePath = ilaiyaraaja ? "/tamil/ilaiyaraaja" : tamil ? "/tamil" : section === "ambient" ? "/ambient" : artistName ? `/artist/${slugify(artistName)}` : "/";
  const str = p.toString();
  return str ? `${basePath}?${str}` : basePath;
}

const STORAGE_KEY = "pyaar-setlists";
const PLAY_COUNTS_KEY = "pyaar-play-counts";

interface PlayCounts {
  tracks: Record<string, number>;
  artists: Record<string, number>;
}

function incrementPlayCount(track: Track) {
  try {
    const raw = localStorage.getItem(PLAY_COUNTS_KEY);
    const counts: PlayCounts = raw ? JSON.parse(raw) : { tracks: {}, artists: {} };
    const trackKey = `${track.trackName}:::${track.artistNames}`;
    counts.tracks[trackKey] = (counts.tracks[trackKey] || 0) + 1;
    const primaryArtist = track.artistNames.split(";")[0].trim();
    if (primaryArtist) {
      counts.artists[primaryArtist] = (counts.artists[primaryArtist] || 0) + 1;
    }
    localStorage.setItem(PLAY_COUNTS_KEY, JSON.stringify(counts));
  } catch {}
}

function loadSavedSetlists(): SavedSetlists {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.setlists) return parsed;
    }
    // Migrate from old single-setlist format
    const old = localStorage.getItem("pyaar-setlist");
    if (old) {
      const tracks = JSON.parse(old) as SetlistTrack[];
      if (tracks.length > 0) {
        const id = `migrated-${Date.now()}`;
        return {
          active: id,
          setlists: { [id]: { name: "Untitled", tracks } },
        };
      }
    }
  } catch {}
  return { active: null, setlists: {} };
}

function saveSavedSetlists(data: SavedSetlists) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// Crate mode: three lightweight crates you sort tracks into at once.
type CrateSlot = { name: string; tracks: SetlistTrack[]; setlistId: string | null };
const CRATES_KEY = "pyaar-crates";
const defaultCrates = (): CrateSlot[] => [0, 1, 2].map((i) => ({ name: `Crate ${i + 1}`, tracks: [], setlistId: null }));
function loadCrates(): CrateSlot[] {
  if (typeof window === "undefined") return defaultCrates();
  try {
    const raw = localStorage.getItem(CRATES_KEY);
    if (raw) { const c = JSON.parse(raw); if (Array.isArray(c) && c.length === 3) return c; }
  } catch {}
  return defaultCrates();
}

// The app's first render depends on the address (tab, filters, deep links) and on saved
// settings, which only the browser knows. Rendering it on the server produced a different
// first frame on every deep link, so React threw the page away and drew it twice (and
// dropped the saved theme while doing so). The server now sends an empty themed shell and
// the app renders once, in the browser, in the right state.
export default function Home() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="min-h-screen bg-background" />;
  return <HomeApp />;
}

function HomeApp() {
  const urlInit = useRef(parseUrlParams());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [allArtists, setAllArtists] = useState<Artist[]>([]);
  const [filters, setFilters] = useState<ArtistFilters>({ ...DEFAULT_FILTERS, ...urlInit.current.filters });
  const [selectedArtist, setSelectedArtist] = useState<Artist | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artistFilteredTracks, setArtistFilteredTracks] = useState<Track[] | null>(null);
  const [tracksLoading, setTracksLoading] = useState(false);
  const [searchTracks, setSearchTracks] = useState<Track[]>([]);
  const [setlist, setSetlist] = useState<SetlistTrack[]>([]);
  const [setlistName, setSetlistName] = useState<string | null>(null);
  const [setlistId, setSetlistId] = useState<string | null>(null);
  const [crateMode, setCrateMode] = useState(false);
  // Lazy init from localStorage (SSR-safe: returns defaults server-side). Safe from
  // hydration mismatch because crate mode is off by default, so crates aren't in the
  // initial DOM. A load effect would race the persist effect and wipe saved crates.
  const [crates, setCrates] = useState<CrateSlot[]>(loadCrates);
  const [activeCrate, setActiveCrate] = useState(0);
  const [cratePickerSlot, setCratePickerSlot] = useState<number | null>(null);
  const [cratePickerQuery, setCratePickerQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [tab, setTab] = useState<"browse" | "setlists" | "liked" | "albums" | "nts" | "sc" | "channels">(urlInit.current.tab || "browse");
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);
  const [savedAlbums, setSavedAlbums] = useState<SavedAlbum[]>([]);
  const [albumsSearch, setAlbumsSearch] = useState("");
  const [albumsSort, setAlbumsSort] = useState<AlbumSort>("recency");
  const [selectedAlbum, setSelectedAlbum] = useState<SavedAlbum | null>(null);
  const [albumTracks, setAlbumTracks] = useState<Track[]>([]);
  const pendingArtist = useRef<string | null>(urlInit.current.artist);
  const pendingTrack = useRef<string | null>(urlInit.current.track);
  const pendingAutoplay = useRef(urlInit.current.autoplay);
  const pendingTvChannel = useRef<string | null>(urlInit.current.tvChannel);
  const pendingTvVideo = useRef<string | null>(urlInit.current.tvVideo);
  const pendingTvTime = useRef(urlInit.current.tvTime);
  const [shareCopied, setShareCopied] = useState(false);
  const [vaultManifest, setVaultManifest] = useState<SetlistManifestEntry[]>([]);
  const [savedSetlists, setSavedSetlists] = useState<SavedSetlists>({ active: null, setlists: {} });
  const [playlistIndex, setPlaylistIndex] = useState<PlaylistIndexEntry[]>([]);
  const [playlistLoading, setPlaylistLoading] = useState<string | null>(null);
  const [nowPlaying, setNowPlaying] = useState<Track | null>(null);
  const [mobileSetlistOpen, setMobileSetlistOpen] = useState(false);
  const [radioMode, setRadioMode] = useState(false);
  const [setlistMode, setSetlistMode] = useState(false);
  const [channelMode, setChannelMode] = useState(false);   // channel radio: keep playing through a channel
  const channelQueueRef = useRef<Track[]>([]);
  const channelIdxRef = useRef(0);
  // List playback: the list a song was started from (album, liked songs, artist page, section,
  // SoundCloud/NTS grid). Next / previous / auto-advance stay inside it. `random` lists pick at
  // random (artist page, search results); the rest go in order and wrap round.
  const [listMode, setListMode] = useState(false);
  const listCtxRef = useRef<{ tracks: Track[]; random: boolean; label: string } | null>(null);
  const channelNameRef = useRef("");
  const listPickRef = useRef<{ from: Track; track: Track } | null>(null);   // the pick already shown to the player as "up next"
  const [upNext, setUpNext] = useState<Track | null>(null);                 // what the player may buffer ahead
  const playInListRef = useRef<(track: Track, tracks: Track[], random?: boolean, label?: string) => void>(() => {});
  const [admin, setAdmin] = useState(false);
  const setlistIndexRef = useRef(-1);
  const [chapters, setChapters] = useState<SetlistChapter[]>([]);
  const [chapterSuggestions, setChapterSuggestions] = useState<Track[]>([]);
  const [suggestingForChapter, setSuggestingForChapter] = useState<string | null>(null);
  const [tamilMode, setTamilMode] = useState(urlInit.current.tamil);
  const [tamilTracks, setTamilTracks] = useState<Track[]>([]);
  const [tamilSearch, setTamilSearch] = useState("");
  const [tamilBpmMin, setTamilBpmMin] = useState(0);
  const [tamilBpmMax, setTamilBpmMax] = useState(300);
  const [ilaiyaraajaMode, setIlaiyaraajaMode] = useState(urlInit.current.ilaiyaraaja);
  const [ilaiyaraajaTracks, setIlaiyaraajaTracks] = useState<Track[]>([]);
  const [ilaiyaraajaSearch, setIlaiyaraajaSearch] = useState("");
  const [browseView, setBrowseView] = useState<"artists" | "tracks">(urlInit.current.view);
  const [filteredTracks, setFilteredTracks] = useState<Track[]>([]);
  const [filteredTracksLoading, setFilteredTracksLoading] = useState(false);
  const [sectionMode, setSectionMode] = useState<SectionMode>(urlInit.current.section);
  const [sectionAllTracks, setSectionTracks] = useState<Track[]>([]);
  const [sectionSearch, setSectionSearch] = useState("");
  const [sectionBpmMin, setSectionBpmMin] = useState(0);
  const [sectionBpmMax, setSectionBpmMax] = useState(300);
  const [sectionDesi, setSectionDesi] = useState("");
  const prevSectionMode = useRef<SectionMode>("browse");
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>([]);
  const [recentExpanded, setRecentExpanded] = useState(false);
  // Theme: "dark" (original) or "cream" (Pyaar brand). layout.tsx applies the saved one before
  // first paint; this keeps the button label in step and flips it.
  const [theme, setTheme] = useState<"dark" | "cream">("dark");
  useEffect(() => {
    // The saved choice is the truth: a hydration re-render can drop the attribute layout.tsx set.
    let saved = "";
    try { saved = localStorage.getItem("pyaar-theme") || ""; } catch {}
    if (saved === "cream" || document.documentElement.dataset.theme === "cream") {
      document.documentElement.dataset.theme = "cream";
      setTheme("cream");
    }
  }, []);
  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "cream" : "dark";
      if (next === "cream") document.documentElement.dataset.theme = "cream";
      else delete document.documentElement.dataset.theme;
      try { localStorage.setItem("pyaar-theme", next); } catch {}
      return next;
    });
  }, []);
  // Desktop sidebar (setlist / crates / recently played) can be hidden; remembered per browser
  const [sidebarOpen, setSidebarOpen] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem("pyaar-sidebar") === "0") setSidebarOpen(false); } catch {}
  }, []);
  const showSidebar = useCallback((open: boolean) => {
    setSidebarOpen(open);
    try { localStorage.setItem("pyaar-sidebar", open ? "1" : "0"); } catch {}
  }, []);
  const [featuredArtists, setFeaturedArtists] = useState<Artist[]>([]);
  // TV state
  const [tvChannels, setTvChannels] = useState<TVChannel[]>([]);
  const [tvCurrentChannel, setTvCurrentChannel] = useState<TVChannel | null>(null);
  const [tvVideoId, setTvVideoId] = useState<string | null>(null);
  const [tvOffsetSeconds, setTvOffsetSeconds] = useState(0);
  const [tvVideoTitle, setTvVideoTitle] = useState("");
  const tvAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvVideoIndexRef = useRef(0);
  const tvPlayerRef = useRef<TvPlayerHandle | null>(null);
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  const playRandomRef = useRef<(() => void) | null>(null);
  const prefetchRef = useRef<{ track: Track; forRadio: boolean } | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);

  // Pick 5 random featured artists on first load
  const featuredInitialized = useRef(false);
  useEffect(() => {
    if (featuredInitialized.current || allArtists.length === 0) return;
    featuredInitialized.current = true;
    const shuffled = [...allArtists].sort(() => Math.random() - 0.5);
    setFeaturedArtists(shuffled.slice(0, 5));
  }, [allArtists]);

  // Resolve artist from URL param once artists are loaded
  useEffect(() => {
    if (!pendingArtist.current || allArtists.length === 0) return;
    const name = pendingArtist.current;
    pendingArtist.current = null;
    const match = allArtists.find(
      (a) => a.artist.toLowerCase() === name.toLowerCase() || slugify(a.artist) === name.toLowerCase()
    );
    if (match) {
      setSelectedArtist(match);
      // fetchTracks will be called by the BPM effect or we trigger it here
      const { bpmMin, bpmMax, halfTime } = filters;
      const sql = buildTracksQuery(match.artist, match.aliases, bpmMin, bpmMax, halfTime);
      setTracksLoading(true);
      query<{
        trackName: string; artistNames: string; albumName: string;
        genres: string | null; tempo: number | null; duration: string;
        key: number | null; popularity: number | null; videoId: string;
        soundcloudId: string | null;
        bandcampId: string | null;
      }>(sql).then((rows) => {
        setTracks(rows.map((r) => ({
          trackName: r.trackName, artistNames: r.artistNames,
          albumName: r.albumName || "",
          genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
          tempo: Number(r.tempo) || 0, duration: r.duration || "",
          key: Number(r.key) || 0, popularity: Number(r.popularity) || 0,
          videoId: r.videoId || "", soundcloudId: r.soundcloudId || "",
          bandcampId: r.bandcampId || "",
        })));
        setTracksLoading(false);
      }).catch(() => { setTracks([]); setTracksLoading(false); });
    }
  }, [allArtists]);

  // Resolve track from URL param (?t=videoId) once data is ready
  useEffect(() => {
    if (!pendingTrack.current || loading) return;
    const videoId = pendingTrack.current;
    pendingTrack.current = null;
    const sql = `
      SELECT
        "Track Name" as trackName,
        "Artist Name(s)" as artistNames,
        "Album Name" as albumName,
        Genres as genres,
        TRY_CAST(Tempo AS FLOAT) as tempo,
        Duration as duration,
        TRY_CAST(Key AS INT) as key,
        TRY_CAST(Popularity AS INT) as popularity,
        "Video ID" as videoId,
        "Soundcloud ID" as soundcloudId,
        "Bandcamp ID" as bandcampId
      FROM masterlist
      WHERE "Video ID" = '${videoId.replace(/'/g, "''")}'
      LIMIT 1
    `;
    query<{
      trackName: string; artistNames: string; albumName: string;
      genres: string | null; tempo: number | null; duration: string;
      key: number | null; popularity: number | null; videoId: string;
      soundcloudId: string | null; bandcampId: string | null;
    }>(sql).then((rows) => {
      if (rows.length > 0) {
        const r = rows[0];
        setNowPlaying({
          trackName: r.trackName, artistNames: r.artistNames,
          albumName: r.albumName || "",
          genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
          tempo: Number(r.tempo) || 0, duration: r.duration || "",
          key: Number(r.key) || 0, popularity: Number(r.popularity) || 0,
          videoId: r.videoId || "", soundcloudId: r.soundcloudId || "",
          bandcampId: r.bandcampId || "",
        });
      }
    }).catch(() => {});
  }, [loading]);

  const buildShareUrl = useCallback(() => {
    const params = buildUrlParams(filters, selectedArtist?.artist ?? null, tab, null, tamilMode, browseView, sectionMode, ilaiyaraajaMode);
    const base = window.location.origin;
    const sep = params.includes("?") ? "&" : "?";
    return `${base}${params}${sep}autoplay=1`;
  }, [filters, selectedArtist, tab, tamilMode, browseView, sectionMode, ilaiyaraajaMode]);

  // Sync state → URL (replaceState, no navigation)
  useEffect(() => {
    const url = buildUrlParams(filters, selectedArtist?.artist ?? null, tab, nowPlaying?.videoId, tamilMode, browseView, sectionMode, ilaiyaraajaMode, tvCurrentChannel?.id, tvVideoId, tvOffsetSeconds);
    // keep the hash: the Channels tab deep-links an open channel as #ch=<id>
    window.history.replaceState(null, "", url + window.location.hash);
  }, [filters, selectedArtist, tab, nowPlaying, tamilMode, browseView, sectionMode, ilaiyaraajaMode, tvCurrentChannel, tvVideoId, tvOffsetSeconds]);

  // Are filters pristine? (no search, no filters applied)
  const filtersActive = useMemo(() => {
    return (
      filters.search.length > 0 ||
      filters.channels.length > 0 ||
      filters.vibes.length > 0 ||
      filters.ntsGenres.length > 0 ||
      filters.ntsSubgenres.length > 0 ||
      filters.samay !== null ||
      filters.desi !== null ||
      filters.bpmMin > 0 ||
      filters.bpmMax < 300
    );
  }, [filters]);

  // Fuse.js: fuzzy search on artist list (client-side)
  const fuseIndex = useMemo(
    () =>
      new Fuse(allArtists, {
        keys: [
          { name: "artist", weight: 2 },
          { name: "aliases", weight: 1 },
        ],
        threshold: 0.3,
        useExtendedSearch: true,
      }),
    [allArtists]
  );

  const artists = useMemo(() => {
    if (!filters.search || filters.search.length < 2) return allArtists;
    return fuseIndex.search(filters.search).map((r) => r.item);
  }, [allArtists, filters.search, fuseIndex]);

  // Keyboard shortcuts
  useEffect(() => {
    hotkeys.filter = () => true; // allow hotkeys even in inputs (we check manually)
    hotkeys("space", (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      e.preventDefault();
      playerRef.current?.toggle();
    });
    hotkeys("n", (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      e.preventDefault();
      playRandomRef.current?.();
    });
    hotkeys("escape", () => {
      setNowPlaying(null);
      setRadioMode(false);
      setChannelMode(false);
      setListMode(false);
    });
    // Admin re-label mode toggle (owner-only; also enabled via ?admin=1)
    hotkeys("shift+ctrl+a", (e) => {
      e.preventDefault();
      setAdmin((v) => {
        const next = !v;
        try { localStorage.setItem("pyaar-admin", next ? "1" : "0"); } catch {}
        return next;
      });
    });
    return () => {
      hotkeys.unbind("space");
      hotkeys.unbind("n");
      hotkeys.unbind("escape");
      hotkeys.unbind("shift+ctrl+a");
    };
  }, []);

  // Enable admin from ?admin=1 or a prior session
  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get("admin") === "1" || localStorage.getItem("pyaar-admin") === "1") setAdmin(true);
    } catch {}
  }, []);

  // Load saved setlists from localStorage on mount
  useEffect(() => {
    const saved = loadSavedSetlists();
    setSavedSetlists(saved);
    if (saved.active && saved.setlists[saved.active]) {
      const active = saved.setlists[saved.active];
      setSetlist(active.tracks);
      setSetlistName(active.name);
      setSetlistId(saved.active);
      setChapters(active.chapters || []);
    }
  }, []);

  // Load vault manifest and playlist index on mount
  useEffect(() => {
    fetchSetlistManifest().then(setVaultManifest);
    fetchPlaylistIndex().then(setPlaylistIndex).catch(() => {});
  }, []);

  // Persist to localStorage whenever setlist changes
  useEffect(() => {
    if (setlistId && savedSetlists.setlists[setlistId]) {
      const updated: SavedSetlists = {
        active: setlistId,
        setlists: {
          ...savedSetlists.setlists,
          [setlistId]: { name: setlistName || "Untitled", tracks: setlist, chapters },
        },
      };
      saveSavedSetlists(updated);
    }
  }, [setlist, setlistName, chapters]);

  // --- B4: Track play counts in localStorage ---
  useEffect(() => {
    if (nowPlaying) incrementPlayCount(nowPlaying);
  }, [nowPlaying]);

  // Track recently played (last 20)
  useEffect(() => {
    if (!nowPlaying) return;
    setRecentlyPlayed((prev) => {
      const isDupe = prev.some(
        (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
      );
      if (isDupe) return prev;
      return [nowPlaying, ...prev].slice(0, 20);
    });
  }, [nowPlaying]);

  // Structured filters (excluding search) for DuckDB artist query
  const structuralFilters = useMemo(() => ({
    ...filters,
    search: "", // search handled by Fuse.js client-side
  }), [filters.channels, filters.pillars, filters.samay, filters.desi, filters.vibes, filters.bpmMin, filters.bpmMax, filters.halfTime, filters.tags]);

  const fetchArtists = useCallback(async () => {
    const show = (rows: ArtistRow[]) => {
      const parsed: Artist[] = rows.map((r) => ({
        artist: r.artist,
        aliases: r.aliases ? r.aliases.split("|") : [],
        channel: r.channel as Artist["channel"],
        samay: r.samay as Artist["samay"],
        // desi is now orthogonal (desi_bool); fall back to the legacy column.
        desi: (r.desi_bool ? r.desi_bool === "true" : r.desi === "Desi") ? "Desi" : "Non-Desi",
        vibes: r.vibes ? r.vibes.split("|") : [],
        bpmLow: Number(r.bpm_low) || 0,
        bpmHigh: Number(r.bpm_high) || 0,
        // pillar_v2 is the __laad spine; fall back to legacy pillar.
        pillars: (r.pillar_v2 || r.pillar) ? (r.pillar_v2 || r.pillar)!.split("|") : [],
        zone: (r.zone || "") as Artist["zone"],
      }));

      // Apply the admin override layer (localStorage) on top of CSV data.
      setAllArtists(applyOverrides(parsed, loadOverrides()));
      setLoading(false);
    };

    try {
      // artists.json filtered here, so the grid does not need DuckDB; without the file, ask DuckDB
      const all = await loadArtistRows();
      const rows = all
        ? filterArtistRows(all, structuralFilters)
        : await queryArtists<ArtistRow>(buildArtistQuery(structuralFilters));
      show(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data");
      setLoading(false);
    }
  }, [structuralFilters]);

  useEffect(() => {
    fetchArtists();
  }, [fetchArtists]);

  // The song library is a big download, so it only loads when something queries it. On the
  // tabs where the next click usually does (an artist, a search, an album, a playlist), get
  // it ready once the page has settled. Channels, NTS, SoundCloud, TV and Liked never need it.
  useEffect(() => {
    if (loading || tamilMode || sectionMode !== "browse") return;
    if (tab !== "browse" && tab !== "albums" && tab !== "setlists") return;
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const timer = setTimeout(warmMasterlist, 1500);
    return () => clearTimeout(timer);
  }, [loading, tab, sectionMode, tamilMode]);

  // Track search via DuckDB (separate from artist search)
  useEffect(() => {
    if (!filters.search || filters.search.length < 2) {
      setSearchTracks([]);
      return;
    }
    const searchText = filters.search;
    (async () => {
      try {
        const trackSql = buildTrackSearchQuery(searchText);
        const trackRows = await query<{
          trackName: string;
          artistNames: string;
          albumName: string;
          genres: string | null;
          tempo: number | null;
          duration: string;
          key: number | null;
          popularity: number | null;
          videoId: string;
          soundcloudId: string | null;
          bandcampId: string | null;
        }>(trackSql);
        setSearchTracks(
          trackRows.map((r) => ({
            trackName: r.trackName,
            artistNames: r.artistNames,
            albumName: r.albumName || "",
            genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
            tempo: Number(r.tempo) || 0,
            duration: r.duration || "",
            key: Number(r.key) || 0,
            popularity: Number(r.popularity) || 0,
            videoId: r.videoId || "",
            soundcloudId: r.soundcloudId || "",
            bandcampId: r.bandcampId || "",
          }))
        );
      } catch {
        setSearchTracks([]);
      }
    })();
  }, [filters.search]);

  // Tamil mode: query tamil table
  useEffect(() => {
    if (!tamilMode) return;
    (async () => {
      try {
        const sql = buildTamilQuery(tamilSearch, tamilBpmMin, tamilBpmMax);
        const rows = await query<{
          trackName: string;
          artistNames: string;
          albumName: string;
          tempo: number | null;
          duration: string;
          videoId: string;
        }>(sql);
        setTamilTracks(
          rows.map((r) => ({
            trackName: r.trackName || "",
            artistNames: r.artistNames || "",
            albumName: r.albumName || "",
            genres: [],
            tempo: Number(r.tempo) || 0,
            duration: r.duration || "",
            key: 0,
            popularity: 0,
            videoId: r.videoId || "",
            soundcloudId: "",
            bandcampId: "",
          }))
        );
      } catch {
        setTamilTracks([]);
      }
    })();
  }, [tamilMode, tamilSearch, tamilBpmMin, tamilBpmMax]);

  // Ilaiyaraaja mode: query ilaiyaraaja table
  useEffect(() => {
    if (!ilaiyaraajaMode) return;
    (async () => {
      try {
        const sql = buildIlaiyaraajaQuery(ilaiyaraajaSearch);
        const rows = await query<{
          trackName: string;
          artistNames: string;
          albumName: string;
          tempo: number | null;
          duration: string;
          videoId: string;
        }>(sql);
        if (rows.length === 0) {
          console.warn("[Ilaiyaraaja] query returned 0 rows. SQL:", sql);
        }
        setIlaiyaraajaTracks(
          rows.map((r) => ({
            trackName: r.trackName || "",
            artistNames: r.artistNames || "",
            albumName: r.albumName || "",
            genres: [],
            tempo: Number(r.tempo) || 0,
            duration: r.duration || "",
            key: 0,
            popularity: 0,
            videoId: r.videoId || "",
            soundcloudId: "",
            bandcampId: "",
          }))
        );
      } catch (e) {
        console.error("[Ilaiyaraaja] query failed:", e);
        setIlaiyaraajaTracks([]);
      }
    })();
  }, [ilaiyaraajaMode, ilaiyaraajaSearch]);

  // NTS-genre is a track-level lens, so surface it in the Tracks view.
  useEffect(() => {
    if ((filters.ntsGenres.length > 0 || filters.ntsSubgenres.length > 0) && browseView === "artists" && !selectedArtist && !tamilMode && sectionMode === "browse") {
      setBrowseView("tracks");
    }
  }, [filters.ntsGenres, filters.ntsSubgenres, browseView, selectedArtist, tamilMode, sectionMode]);

  // Filtered tracks view: all tracks for current filtered artists + BPM
  useEffect(() => {
    if (browseView !== "tracks" || artists.length === 0 || selectedArtist || tamilMode || sectionMode !== "browse") {
      if (browseView === "tracks" && (selectedArtist || tamilMode || sectionMode !== "browse")) {
        setBrowseView("artists");
      }
      setFilteredTracks([]);
      return;
    }
    setFilteredTracksLoading(true);
    const radioArtists: RadioArtist[] = artists.map((a) => ({ artist: a.artist, aliases: a.aliases }));
    const sql = buildFilteredTracksQuery(radioArtists, filters.bpmMin, filters.bpmMax, filters.halfTime, filters.ntsGenres, filters.ntsSubgenres);
    (async () => {
      try {
        const rows = await query<{
          trackName: string; artistNames: string; albumName: string;
          genres: string | null; tempo: number | null; duration: string;
          key: number | null; popularity: number | null; videoId: string;
          soundcloudId: string | null; bandcampId: string | null;
        }>(sql);
        setFilteredTracks(rows.map((r) => ({
          trackName: r.trackName,
          artistNames: r.artistNames,
          albumName: r.albumName || "",
          genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
          tempo: Number(r.tempo) || 0,
          duration: r.duration || "",
          key: Number(r.key) || 0,
          popularity: Number(r.popularity) || 0,
          videoId: r.videoId || "",
          soundcloudId: r.soundcloudId || "",
          bandcampId: r.bandcampId || "",
        })));
      } catch {
        setFilteredTracks([]);
      }
      setFilteredTracksLoading(false);
    })();
  }, [browseView, artists, filters.bpmMin, filters.bpmMax, filters.halfTime, filters.ntsGenres, filters.ntsSubgenres, selectedArtist, tamilMode, sectionMode]);

  // Section mode (Ambient): query masterlist by tag, plus any YT Music
  // playlists that feed the section (synced daily to /playlists/<id>.json, so the
  // section grows as the playlist does). Playlist tracks have no BPM, so they are
  // left out while a BPM range is set.
  // NTS genre filter applied to the section (/ambient). Everything that
  // plays or lists the section reads sectionTracks, so the filter carries through.
  const sectionTracks = useMemo(
    () => sectionAllTracks.filter((t) => matchesNtsFilter(t.genres, filters.ntsGenres, filters.ntsSubgenres)),
    [sectionAllTracks, filters.ntsGenres, filters.ntsSubgenres],
  );
  const sectionNtsPresent = useMemo(() => availableFacets(sectionAllTracks.map((t) => t.genres)), [sectionAllTracks]);
  const sectionNtsAvailable = useMemo(
    () => (filters.ntsGenres.length || filters.ntsSubgenres.length ? availableFacets(sectionTracks.map((t) => t.genres)) : undefined),
    [sectionTracks, filters.ntsGenres, filters.ntsSubgenres],
  );

  useEffect(() => {
    if (sectionMode !== "ambient") {
      setSectionTracks([]);
      return;
    }
    const tag = "Ambient";
    (async () => {
      try {
        const sql = buildTagSectionQuery(tag, sectionSearch, sectionBpmMin, sectionBpmMax, sectionDesi || undefined);
        const rows = await query<{
          trackName: string;
          artistNames: string;
          albumName: string;
          genres: string | null;
          tempo: number | null;
          duration: string;
          key: number | null;
          popularity: number | null;
          videoId: string;
          soundcloudId: string | null;
          bandcampId: string | null;
        }>(sql);
        const fromTag: Track[] = rows.map((r) => ({
            trackName: r.trackName || "",
            artistNames: r.artistNames || "",
            albumName: r.albumName || "",
            genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
            tempo: Number(r.tempo) || 0,
            duration: r.duration || "",
            key: Number(r.key) || 0,
            popularity: Number(r.popularity) || 0,
            videoId: r.videoId || "",
            soundcloudId: r.soundcloudId || "",
            bandcampId: r.bandcampId || "",
          }));
        const extra: Track[] = [];
        const bpmSet = sectionBpmMin > 0 || sectionBpmMax < 300;
        const hydrated: Record<string, string> = await fetch("/data/track-genres.json")
          .then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
        const toks = (g?: string | null) => (g ? g.split(",").map((x) => x.trim()).filter(Boolean) : []);
        for (const t of fromTag) {   // Ambient-tagged rows with blank Genres: use the hydrated map
          if (t.genres.length === 0) t.genres = toks(hydrated[t.videoId] || hydrated[trackKey(t.artistNames, t.trackName)]);
        }
        if (!bpmSet && !sectionDesi) {
          const seen = new Set(fromTag.map((t) => t.videoId).filter(Boolean));
          const needle = sectionSearch.trim().toLowerCase();
          for (const pid of SECTION_PLAYLISTS[sectionMode] || []) {
            try {
              const pl = await fetchPlaylist(pid);
              for (const t of pl.tracks || []) {
                if (!t.videoId || seen.has(t.videoId)) continue;
                if (needle && !`${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(needle)) continue;
                seen.add(t.videoId);
                extra.push({ trackName: t.title, artistNames: t.artist, albumName: t.album || "", genres: toks(hydrated[t.videoId]),
                  tempo: 0, duration: t.duration || "", key: 0, popularity: 0,
                  videoId: t.videoId, soundcloudId: "", bandcampId: "" });
              }
            } catch {}
          }
        }
        // playlist tracks still without genres: borrow the masterlist's Genres by Video ID
        const bare = extra.filter((t) => t.genres.length === 0).map((t) => `'${t.videoId.replace(/'/g, "''")}'`);
        if (bare.length) {
          try {
            const g = await query<{ vid: string; genres: string }>(
              `SELECT "Video ID" AS vid, Genres AS genres FROM masterlist WHERE Genres IS NOT NULL AND Genres <> '' AND "Video ID" IN (${bare.join(",")})`);
            const byVid = new Map(g.map((r) => [r.vid, toks(r.genres)]));
            for (const t of extra) if (t.genres.length === 0 && byVid.has(t.videoId)) t.genres = byVid.get(t.videoId)!;
          } catch {}
        }
        setSectionTracks([...fromTag, ...extra]);
      } catch {
        setSectionTracks([]);
      }
    })();
  }, [sectionMode, sectionSearch, sectionBpmMin, sectionBpmMax, sectionDesi]);

  // TV: load channels when TV mode is active
  useEffect(() => {
    if (sectionMode !== "tv") {
      setTvChannels([]);
      setTvCurrentChannel(null);
      setTvVideoId(null);
      if (tvAdvanceTimerRef.current) clearTimeout(tvAdvanceTimerRef.current);
      return;
    }
    fetch("/data/tv/channels.json")
      .then((r) => r.json())
      .then((data: TVChannelData) => {
        setTvChannels(data.channels);
        // Restore TV state from URL
        const chId = pendingTvChannel.current;
        if (chId) {
          pendingTvChannel.current = null;
          const channel = data.channels.find((c) => c.id === chId);
          if (channel) {
            const vid = pendingTvVideo.current;
            const time = pendingTvTime.current;
            pendingTvVideo.current = null;
            pendingTvTime.current = 0;
            if (vid) {
              // Deep-link to specific video + timestamp
              const videoIdx = channel.videos.findIndex((v) => v.videoId === vid);
              if (videoIdx >= 0) {
                setTvCurrentChannel(channel);
                setTvVideoId(vid);
                setTvOffsetSeconds(time);
                setTvVideoTitle(channel.videos[videoIdx].title);
                tvVideoIndexRef.current = videoIdx;
                // Wait for player to be ready, then play
                setTimeout(() => tvPlayerRef.current?.playVideo(vid, time), 500);
                return;
              }
            }
            // Just tune into the channel (live schedule)
            tvTuneIn(channel);
          }
        }
      })
      .catch(() => setTvChannels([]));
  }, [sectionMode]);

  const tvTuneIn = useCallback((channel: TVChannel) => {
    const np = getNowPlaying(channel);
    if (!np) return;
    setTvCurrentChannel(channel);
    setTvVideoId(np.video.videoId);
    setTvOffsetSeconds(np.offsetSeconds);
    setTvVideoTitle(np.video.title);
    tvVideoIndexRef.current = np.videoIndex;
    tvPlayerRef.current?.playVideo(np.video.videoId, np.offsetSeconds);
    if (tvAdvanceTimerRef.current) clearTimeout(tvAdvanceTimerRef.current);
    tvAdvanceTimerRef.current = setTimeout(() => tvAdvanceToNext(channel), np.secondsUntilNext * 1000);
  }, []);

  const tvAdvanceToNext = useCallback((channel: TVChannel) => {
    const np = getNowPlaying(channel);
    if (!np) return;
    setTvVideoId(np.video.videoId);
    setTvOffsetSeconds(np.offsetSeconds);
    setTvVideoTitle(np.video.title);
    tvVideoIndexRef.current = np.videoIndex;
    tvPlayerRef.current?.playVideo(np.video.videoId, np.offsetSeconds);
    if (tvAdvanceTimerRef.current) clearTimeout(tvAdvanceTimerRef.current);
    tvAdvanceTimerRef.current = setTimeout(() => tvAdvanceToNext(channel), np.secondsUntilNext * 1000);
  }, []);

  const tvSkip = useCallback(() => {
    if (!tvCurrentChannel || tvCurrentChannel.videos.length === 0) return;
    const nextIndex = (tvVideoIndexRef.current + 1) % tvCurrentChannel.videos.length;
    const nextVideo = tvCurrentChannel.videos[nextIndex];
    tvVideoIndexRef.current = nextIndex;
    const maxOffset = Math.max(0, nextVideo.durationSeconds - 30);
    const randomOffset = maxOffset > 0 ? Math.floor(Math.random() * maxOffset) : 0;
    setTvOffsetSeconds(randomOffset);
    setTvVideoId(nextVideo.videoId);
    setTvVideoTitle(nextVideo.title);
    // Directly tell the player to load and seek — no prop/effect dependency
    tvPlayerRef.current?.playVideo(nextVideo.videoId, randomOffset);
    if (tvAdvanceTimerRef.current) clearTimeout(tvAdvanceTimerRef.current);
  }, [tvCurrentChannel]);

  const tvHandleEnded = useCallback(() => {
    if (!tvCurrentChannel) return;
    const nextIndex = (tvVideoIndexRef.current + 1) % tvCurrentChannel.videos.length;
    const nextVideo = tvCurrentChannel.videos[nextIndex];
    tvVideoIndexRef.current = nextIndex;
    setTvVideoId(nextVideo.videoId);
    setTvOffsetSeconds(0);
    setTvVideoTitle(nextVideo.title);
    tvPlayerRef.current?.playVideo(nextVideo.videoId, 0);
  }, [tvCurrentChannel]);

  const fetchLikedTracks = useCallback(async () => {
    // NTS filter active → query the masterlist (which carries the enriched
    // Genres); liked.csv has no genre column so it can't filter by NTS.
    const ng = filters.ntsGenres, ns = filters.ntsSubgenres;
    if (ng.length > 0 || ns.length > 0) {
      try {
        const rows = await query<{
          trackName: string; artistNames: string; albumName: string; genres: string | null;
          tempo: number | null; duration: string; key: number | null; videoId: string;
          soundcloudId: string | null; likedPosition: number | null; firstLikedAt: string | null;
          energy: number | null; danceability: number | null; valence: number | null;
        }>(buildLikedTracksQuery("", ng, ns));
        setLikedTracks(rows.map((r) => ({
          trackName: r.trackName, artistNames: r.artistNames, albumName: r.albumName || "",
          genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
          tempo: Number(r.tempo) || 0, duration: r.duration || "", key: Number(r.key) || 0, popularity: 0,
          videoId: r.videoId || "", soundcloudId: r.soundcloudId || "", bandcampId: "",
          likedPosition: r.likedPosition ?? null, firstLikedAt: r.firstLikedAt ?? null,
          energy: r.energy ?? null, danceability: r.danceability ?? null, valence: r.valence ?? null,
        })));
      } catch { setLikedTracks([]); }
      return;
    }
    try {
      // Fetch the pre-built liked.csv directly — much faster than waiting for
      // DuckDB to parse the full 74K-row masterlist. liked.csv is generated by
      // sync_liked.py with rows already sorted by Liked Position.
      const resp = await fetch("/data/liked.csv");
      if (!resp.ok) throw new Error("liked.csv not found");
      const text = await resp.text();
      const lines = text.trim().split("\n");
      if (lines.length < 2) { setLikedTracks([]); return; }

      // Parse header so column order changes don't break us.
      const parseLine = (line: string): string[] => {
        const cells: string[] = [];
        let cur = "", inQ = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
            else inQ = !inQ;
          } else if (ch === "," && !inQ) { cells.push(cur); cur = ""; }
          else cur += ch;
        }
        cells.push(cur);
        return cells;
      };
      const header = parseLine(lines[0]);
      const idx = (name: string) => header.indexOf(name);
      const iTrack = idx("Track Name"), iArtist = idx("Artist Name(s)"),
            iAlbum = idx("Album Name"), iTempo = idx("Tempo"), iDur = idx("Duration"),
            iKey = idx("Key"), iPos = idx("Liked Position"), iVid = idx("Video ID"),
            iSc = idx("Soundcloud ID"),
            iFla = idx("First Liked At"), iEnergy = idx("Energy"),
            iDance = idx("Danceability"), iVal = idx("Valence");

      const num = (s: string | undefined): number | null => {
        if (!s || !s.trim()) return null;
        const n = parseFloat(s);
        return Number.isFinite(n) ? n : null;
      };

      const tracks: Track[] = [];
      const at = new Map<string, number>();   // Video ID -> index in `tracks`: one row per song
      for (let i = 1; i < lines.length; i++) {
        const c = parseLine(lines[i]);
        if (!c[iVid]) continue;
        // The same liked song can be on two rows (see ONE_PER_SONG in queries.ts). sync_liked.py
        // now writes one, but keep the list right even if an older file is served: first row
        // wins its place, and a later copy only replaces it when it brings the BPM.
        const dupAt = at.get(c[iVid]);
        if (dupAt != null && (tracks[dupAt].tempo > 0 || !(parseFloat(c[iTempo] || "0") > 0))) continue;
        const posStr = c[iPos] || "";
        const pos = posStr ? parseInt(posStr, 10) : null;
        const slot = dupAt ?? tracks.length;
        at.set(c[iVid], slot);
        tracks[slot] = ({
          trackName: c[iTrack] || "",
          artistNames: c[iArtist] || "",
          albumName: c[iAlbum] || "",
          genres: [],
          tempo: parseFloat(c[iTempo] || "0") || 0,
          duration: c[iDur] || "",
          key: parseInt(c[iKey] || "0", 10) || 0,
          popularity: 0,
          videoId: c[iVid] || "",
          soundcloudId: c[iSc] || "",
          bandcampId: "",
          likedPosition: Number.isFinite(pos as number) ? pos : null,
          firstLikedAt: iFla >= 0 ? (c[iFla] || null) : null,
          energy: iEnergy >= 0 ? num(c[iEnergy]) : null,
          danceability: iDance >= 0 ? num(c[iDance]) : null,
          valence: iVal >= 0 ? num(c[iVal]) : null,
        });
      }
      setLikedTracks(tracks);
    } catch {
      setLikedTracks([]);
    }
  }, [filters.ntsGenres, filters.ntsSubgenres]);

  useEffect(() => {
    if (tab === "liked") fetchLikedTracks();
  }, [tab, fetchLikedTracks]);

  // Saved albums (albums.csv + genres), loaded once: when the Albums tab opens, or the first
  // time an artist or album name is clicked anywhere.
  const albumsPromiseRef = useRef<Promise<SavedAlbum[]> | null>(null);
  const loadSavedAlbums = useCallback((): Promise<SavedAlbum[]> => {
    if (!albumsPromiseRef.current) {
      albumsPromiseRef.current = Promise.all([
      fetch("/data/albums.csv").then((r) => r.text()),
      fetch("/data/album-genres.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ])
      .then(([csv, albumGenres]: [string, Record<string, string>]) => {
        const allLines = csv.trim().split("\n");
        const header = (allLines[0] || "").split(",");
        const hasPosition = header[0] === "position";
        const lines = allLines.slice(1);
        const albums: SavedAlbum[] = lines.map((line) => {
          const cells: string[] = [];
          let cur = "", inQ = false;
          for (const ch of line) {
            if (ch === '"') inQ = !inQ;
            else if (ch === "," && !inQ) { cells.push(cur); cur = ""; }
            else cur += ch;
          }
          cells.push(cur);
          // New format (after sync_albums.py update): position, browseId, title, artist, year, trackCount
          // Old format: browseId, title, artist, year, trackCount  (position will be null until next sync)
          const offset = hasPosition ? 1 : 0;
          const positionStr = hasPosition ? cells[0] : "";
          const position = positionStr ? parseInt(positionStr, 10) : null;
          const browseId = cells[offset] || "";
          const g = albumGenres[browseId];
          return {
            position: Number.isFinite(position as number) ? position : null,
            browseId,
            title: cells[offset + 1] || "",
            artist: cells[offset + 2] || "",
            year: cells[offset + 3] || "",
            trackCount: parseInt(cells[offset + 4] || "0", 10),
            genres: g ? g.split(",").map((x) => x.trim()).filter(Boolean) : [],
          };
        }).filter((a) => a.title && a.artist);
        setSavedAlbums(albums);
        return albums;
      })
      .catch(() => { albumsPromiseRef.current = null; setSavedAlbums([]); return [] as SavedAlbum[]; });
    }
    return albumsPromiseRef.current;
  }, []);
  useEffect(() => {
    if (tab === "albums") loadSavedAlbums();
  }, [tab, loadSavedAlbums]);

  // A short message at the bottom of the screen (e.g. "not in your saved albums")
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  // Click an artist name anywhere: the Albums tab, narrowed to the albums I have saved by them
  const openArtistAlbums = useCallback(async (artistName: string) => {
    const name = artistName.trim();
    const n = name.toLowerCase();
    const albums = await loadSavedAlbums();
    const has = albums.some((a) => a.artist.toLowerCase().split(/\s*[,;&]\s*/).includes(n) || a.artist.toLowerCase() === n);
    if (!has) { showToast(`No saved albums by ${name}`); return; }
    setSectionMode("browse"); setTamilMode(false); setIlaiyaraajaMode(false);
    setSelectedAlbum(null); setAlbumsExpanded(false);
    setAlbumsSearch(name);
    setTab("albums");
  }, [loadSavedAlbums, showToast]);

  // Click an album name anywhere: that album's page, if it is one of my saved albums
  const openAlbumByName = useCallback(async (albumName: string, artistNames: string) => {
    const t = albumName.trim().toLowerCase();
    if (!t) return;
    const albums = await loadSavedAlbums();
    const artists = artistNames.toLowerCase().split(/\s*[,;&]\s*/).filter(Boolean);
    const same = albums.filter((a) => a.title.trim().toLowerCase() === t);
    const found = same.find((a) => artists.some((x) => a.artist.toLowerCase().includes(x))) || same[0];
    if (!found) { showToast(`"${albumName.trim()}" is not in your saved albums`); return; }
    setSectionMode("browse"); setTamilMode(false); setIlaiyaraajaMode(false);
    setAlbumsExpanded(false); setAlbumsSearch("");
    setTab("albums");
    setSelectedAlbum(found);
  }, [loadSavedAlbums, showToast]);

  const fetchAlbumTracks = useCallback(async (album: SavedAlbum) => {
    try {
      const sql = buildAlbumTracksQuery(album.title, album.artist);
      const rows = await query<{
        trackName: string; artistNames: string; albumName: string;
        genres: string | null; tempo: number | null; duration: string;
        key: number | null; popularity: number | null;
        videoId: string; soundcloudId: string | null; bandcampId: string | null; trackNo: number | null;
      }>(sql);
      setAlbumTracks(rows.map((r) => ({
        ...(r.trackNo != null ? { trackNo: Number(r.trackNo) } : {}),
        trackName: r.trackName, artistNames: r.artistNames, albumName: r.albumName || "",
        genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
        tempo: Number(r.tempo) || 0, duration: r.duration || "",
        key: Number(r.key) || 0, popularity: Number(r.popularity) || 0,
        videoId: r.videoId || "", soundcloudId: r.soundcloudId || "", bandcampId: r.bandcampId || "",
      })));
    } catch {
      setAlbumTracks([]);
    }
  }, []);

  useEffect(() => {
    if (selectedAlbum) fetchAlbumTracks(selectedAlbum);
    else setAlbumTracks([]);
  }, [selectedAlbum, fetchAlbumTracks]);

  const albumsScrollRef = useRef<HTMLDivElement>(null);
  const browseScrollRef = useRef<HTMLDivElement>(null);

  const filteredAlbums = useMemo(() => {
    const q = albumsSearch.trim().toLowerCase();
    const ng = filters.ntsGenres, ns = filters.ntsSubgenres;
    const ntsActive = ng.length > 0 || ns.length > 0;
    const subsLower = new Set(ns.map((s) => s.trim().toLowerCase()));
    // Album matches iff it satisfies EVERY selected facet (AND / intersection),
    // mirroring ntsGenreClause: each top is a facet (refined to its chosen
    // subgenres if any), each subgenre whose top isn't selected is its own facet.
    const albumMatchesNts = (al: SavedAlbum) => {
      if (!ntsActive) return true;
      const toks = new Set(al.genres.map((t) => t.trim().toLowerCase()));
      for (const top of ng) {
        const chosen = (NTS_SUBGENRES[top] || []).filter((sd) => subsLower.has(sd.trim().toLowerCase()));
        const ok = chosen.length
          ? chosen.some((sd) => toks.has(sd.trim().toLowerCase()))
          : [...toks].some((t) => NTS_TOKEN_TO_TOP[t] === top);
        if (!ok) return false;
      }
      for (const s of ns) {
        const parent = Object.keys(NTS_SUBGENRES).find((t) => (NTS_SUBGENRES[t] || []).includes(s));
        if (parent && ng.includes(parent)) continue;
        if (!toks.has(s.trim().toLowerCase())) return false;
      }
      return true;
    };
    const filtered = savedAlbums.filter((a) =>
      (!q || a.title.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q)) &&
      albumMatchesNts(a)
    );
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (albumsSort) {
        case "recency": {
          // null position sorts to end (no recency data yet — pre-backfill rows)
          const ap = a.position ?? Number.MAX_SAFE_INTEGER;
          const bp = b.position ?? Number.MAX_SAFE_INTEGER;
          if (ap !== bp) return ap - bp;
          // tiebreak: newest year first
          return (parseInt(b.year) || 0) - (parseInt(a.year) || 0);
        }
        case "release": {
          // Newest album release year first; tiebreak by artist alpha
          const yd = (parseInt(b.year) || 0) - (parseInt(a.year) || 0);
          if (yd !== 0) return yd;
          return a.artist.localeCompare(b.artist);
        }
        case "title": return a.title.localeCompare(b.title);
        case "artist": return a.artist.localeCompare(b.artist);
      }
    });
    return sorted;
  }, [savedAlbums, albumsSearch, albumsSort, filters.ntsGenres, filters.ntsSubgenres]);

  // Faceted availability: which NTS chips still yield results given the current
  // selection. Computed from the already-filtered set so adding a genre that
  // doesn't co-occur greys out. Undefined = all clickable (no genre data yet).
  const albumsNtsAvailable = useMemo(
    () => availableFacets(filteredAlbums.map((a) => a.genres)),
    [filteredAlbums],
  );
  const albumsNtsPresent = useMemo(
    () => availableFacets(savedAlbums.map((a) => a.genres)),
    [savedAlbums],
  );
  const ntsFilterActive = filters.ntsGenres.length > 0 || filters.ntsSubgenres.length > 0;
  const likedNtsAvailable = useMemo(
    () => (ntsFilterActive ? availableFacets(likedTracks.map((t) => t.genres)) : undefined),
    [likedTracks, ntsFilterActive],
  );
  const browseNtsAvailable = useMemo(
    () => (ntsFilterActive ? availableFacets(filteredTracks.map((t) => t.genres)) : undefined),
    [filteredTracks, ntsFilterActive],
  );
  // Artist detail: filter the artist's own tracks by the NTS selection.
  const artistNtsTracks = useMemo(
    () => (ntsFilterActive ? tracks.filter((t) => matchesNtsFilter(t.genres, filters.ntsGenres, filters.ntsSubgenres)) : tracks),
    [tracks, ntsFilterActive, filters.ntsGenres, filters.ntsSubgenres],
  );
  const artistNtsPresent = useMemo(() => availableFacets(tracks.map((t) => t.genres)), [tracks]);
  const artistNtsAvailable = useMemo(
    () => (ntsFilterActive ? availableFacets(artistNtsTracks.map((t) => t.genres)) : undefined),
    [artistNtsTracks, ntsFilterActive],
  );

  const albumsVirtualizer = useVirtualizer({
    count: filteredAlbums.length,
    getScrollElement: () => albumsScrollRef.current,
    estimateSize: () => 56,
    overscan: 12,
  });

  const fetchTracks = useCallback(async (artist: Artist, bpmMin: number, bpmMax: number, halfTime: boolean) => {
    setTracksLoading(true);
    try {
      const sql = buildTracksQuery(artist.artist, artist.aliases, bpmMin, bpmMax, halfTime);
      const rows = await query<{
        trackName: string;
        artistNames: string;
        albumName: string;
        genres: string | null;
        tempo: number | null;
        duration: string;
        key: number | null;
        popularity: number | null;
        videoId: string;
        soundcloudId: string | null;
        bandcampId: string | null;
        releaseDate: string | null;
      }>(sql);

      setTracks(
        rows.map((r) => ({
          trackName: r.trackName,
          artistNames: r.artistNames,
          albumName: r.albumName || "",
          genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
          tempo: Number(r.tempo) || 0,
          duration: r.duration || "",
          key: Number(r.key) || 0,
          popularity: Number(r.popularity) || 0,
          videoId: r.videoId || "",
          soundcloudId: r.soundcloudId || "",
          bandcampId: r.bandcampId || "",
          releaseDate: r.releaseDate || "",
        }))
      );
    } catch {
      setTracks([]);
    }
    setTracksLoading(false);
  }, []);

  const handleSelectArtist = useCallback(async (artist: Artist | null) => {
    setSelectedArtist(artist);
    if (artist) {
      prevSectionMode.current = sectionMode;
      setBrowseView("artists");
    }
    if (!artist) {
      setTracks([]);
      setArtistFilteredTracks(null);
      return;
    }
    fetchTracks(artist, filters.bpmMin, filters.bpmMax, filters.halfTime);
  }, [fetchTracks, filters.bpmMin, filters.bpmMax, filters.halfTime, sectionMode]);

  // Navigate to artist by name — finds in allArtists or creates a temporary artist object
  const navigateToArtist = useCallback((artistName: string) => {
    const found = allArtists.find((a) =>
      a.artist.toLowerCase() === artistName.toLowerCase() ||
      a.aliases.some((alias) => alias.toLowerCase() === artistName.toLowerCase())
    );
    if (found) {
      setSectionMode("browse");
      setTamilMode(false);
      handleSelectArtist(found);
    } else {
      const tempArtist: Artist = {
        artist: artistName,
        aliases: [],
        channel: "Soul",
        samay: "Day/Night",
        desi: "Non-Desi",
        vibes: [],
        bpmLow: 0,
        bpmHigh: 300,
        pillars: [],
      };
      setSectionMode("browse");
      setTamilMode(false);
      handleSelectArtist(tempArtist);
    }
  }, [allArtists, handleSelectArtist]);

  // Re-fetch tracks when BPM filters change while viewing an artist
  useEffect(() => {
    if (selectedArtist) {
      fetchTracks(selectedArtist, filters.bpmMin, filters.bpmMax, filters.halfTime);
    }
  }, [filters.bpmMin, filters.bpmMax, filters.halfTime]);

  // --- Crate mode ------------------------------------------------------------
  const cratesRef = useRef(crates);
  useEffect(() => { cratesRef.current = crates; }, [crates]);
  useEffect(() => {
    if (typeof window !== "undefined") localStorage.setItem(CRATES_KEY, JSON.stringify(crates));
  }, [crates]);

  const addToCrate = useCallback((slot: number, track: Track) => {
    setCrates((prev) => prev.map((c, i) => i === slot
      ? { ...c, tracks: [...c.tracks, { ...track, id: `${track.trackName}-${Date.now()}-${c.tracks.length}`, position: c.tracks.length }] }
      : c));
  }, []);
  const removeFromCrate = useCallback((slot: number, id: string) => {
    setCrates((prev) => prev.map((c, i) => i === slot
      ? { ...c, tracks: c.tracks.filter((t) => t.id !== id).map((t, p) => ({ ...t, position: p })) } : c));
  }, []);
  const newCrate = useCallback((slot: number) => {
    setCrates((prev) => prev.map((c, i) => (i === slot ? { name: `Crate ${slot + 1}`, tracks: [], setlistId: null } : c)));
  }, []);
  const saveCrate = useCallback((slot: number) => {
    const c = cratesRef.current[slot];
    if (!c || c.tracks.length === 0) return;
    const id = c.setlistId || `crate-${Date.now()}`;
    const saved = loadSavedSetlists();
    saved.setlists[id] = { name: c.name, tracks: c.tracks };
    saveSavedSetlists(saved);
    setSavedSetlists(saved);
    setCrates((prev) => prev.map((x, i) => (i === slot ? { ...x, setlistId: id } : x)));
  }, []);
  const openCrateInto = useCallback((slot: number, id: string) => {
    const s = loadSavedSetlists().setlists[id];
    if (s) setCrates((prev) => prev.map((c, i) => (i === slot ? { name: s.name, tracks: s.tracks, setlistId: id } : c)));
    setCratePickerSlot(null);
  }, []);
  const playFromCrate = useCallback((track: SetlistTrack) => { setSetlistMode(false); setNowPlaying(track); }, []);

  const addToSetlist = useCallback((track: Track) => {
    if (crateMode) { addToCrate(activeCrate, track); return; }
    setSetlist((prev) => {
      // Auto-create intro chapter when first track is added
      if (prev.length === 0) {
        setChapters([{ id: `ch-${Date.now()}`, type: "intro", startIndex: 0, seedTrackIds: [] }]);
      }
      const id = `${track.trackName}-${track.artistNames}-${Date.now()}`;
      return [...prev, { ...track, id, position: prev.length }];
    });
  }, [crateMode, activeCrate, addToCrate]);

  const removeFromSetlist = useCallback((id: string) => {
    setSetlist((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id).map((t, i) => ({ ...t, position: i }));
      // Adjust chapter startIndexes
      if (idx >= 0) {
        setChapters((chs) => chs
          .map((ch) => ({
            ...ch,
            startIndex: ch.startIndex > idx ? ch.startIndex - 1 : ch.startIndex,
            seedTrackIds: ch.seedTrackIds.filter((sid) => sid !== id),
          }))
          .filter((ch) => ch.startIndex < next.length || next.length === 0)
        );
      }
      return next;
    });
  }, []);

  const reorderTrack = useCallback((fromIndex: number, toIndex: number) => {
    setSetlist((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next.map((t, i) => ({ ...t, position: i }));
    });
  }, []);

  const rowToTrack = useCallback((r: {
    trackName: string;
    artistNames: string;
    albumName: string;
    genres: string | null;
    tempo: number | null;
    duration: string;
    key: number | null;
    popularity: number | null;
    videoId: string;
    soundcloudId: string | null;
    bandcampId: string | null;
    trackNo?: number | null;
  }): Track => ({
    ...(r.trackNo != null ? { trackNo: Number(r.trackNo) } : {}),
    trackName: r.trackName,
    artistNames: r.artistNames,
    albumName: r.albumName || "",
    genres: r.genres ? r.genres.split(",").map((g) => g.trim()) : [],
    tempo: Number(r.tempo) || 0,
    duration: r.duration || "",
    key: Number(r.key) || 0,
    popularity: Number(r.popularity) || 0,
    videoId: r.videoId || "",
    soundcloudId: r.soundcloudId || "",
    bandcampId: r.bandcampId || "",
  }), []);

  type TrackRow = {
    trackName: string; artistNames: string; albumName: string;
    genres: string | null; tempo: number | null; duration: string;
    key: number | null; popularity: number | null; videoId: string;
    soundcloudId: string | null; bandcampId: string | null; trackNo?: number | null;
  };

  const recentExcludeKeys = useMemo(() =>
    recentlyPlayed.map((t) => `${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`),
    [recentlyPlayed]
  );

  // Before the masterlist has loaded (first seconds of a visit), radio picks from
  // radio-seed.json: 500 playable songs by curated artists, written at build time. Only
  // songs by the artists currently in view count, so an active search still applies.
  const seedRef = useRef<Promise<TrackRow[]> | null>(null);
  const pickSeedTrack = useCallback(async (pool: Artist[]): Promise<Track | null> => {
    warmMasterlist();   // the seed is a stopgap: the picks after it should come from the library
    if (!seedRef.current) {
      seedRef.current = fetch("/data/radio-seed.json").then((r) => (r.ok ? r.json() : [])).catch(() => []);
    }
    const seed = await seedRef.current;
    const names = new Set<string>();
    for (const a of pool) for (const n of [a.artist, ...a.aliases]) names.add(n.toLowerCase());
    const recentSet = new Set(recentExcludeKeys);
    const ok = seed.filter((r) =>
      r.artistNames.toLowerCase().split(";").some((n) => names.has(n)) &&
      !recentSet.has(`${r.trackName.toLowerCase()}:::${r.artistNames.toLowerCase()}`)
    );
    return ok.length > 0 ? rowToTrack(ok[Math.floor(Math.random() * ok.length)]) : null;
  }, [recentExcludeKeys, rowToTrack]);

  // The songs of the artists in view, kept as their own DuckDB table so a radio pick does
  // not re-match 600+ artist names against the whole masterlist every time.
  const radioPoolRef = useRef<{ key: string; table: Promise<string | undefined> } | null>(null);
  const radioPool = useCallback((radioArtists: RadioArtist[]): Promise<string | undefined> => {
    const key = radioArtists.map((a) => a.artist).join("|");
    if (radioPoolRef.current?.key !== key) {
      radioPoolRef.current = {
        key,
        // one table, replaced when the artist set changes; on failure picks fall back to the masterlist
        table: query(buildRadioPoolQuery(radioArtists, "radio_pool")).then(() => "radio_pool", () => undefined),
      };
    }
    return radioPoolRef.current.table;
  }, []);

  // --- Albums tab: every song of the albums in the current filter, as one list ---
  const ALBUMS_EXPAND_MAX = 300;   // albums per "All songs" view (keeps the query a sane size)
  const [albumsExpanded, setAlbumsExpanded] = useState(false);
  const [expandedTracks, setExpandedTracks] = useState<Track[] | null>(null);   // null = loading
  const fetchAlbumsTracks = useCallback(async (albums: SavedAlbum[]): Promise<Track[]> => {
    if (albums.length === 0) return [];
    const rows = await query<TrackRow>(buildAlbumsTracksQuery(albums));
    // albums in the order shown, songs in album order inside each
    const order = new Map(albums.map((a, i) => [a.title.toLowerCase(), i]));
    const pos = (r: TrackRow) => order.get((r.albumName || "").toLowerCase()) ?? albums.length;
    return rows
      .sort((a, b) => pos(a) - pos(b) || (a.trackNo ?? 9999) - (b.trackNo ?? 9999) || a.trackName.localeCompare(b.trackName))
      .map(rowToTrack);
  }, [rowToTrack]);
  useEffect(() => {
    if (!albumsExpanded || tab !== "albums") return;
    let cancelled = false;
    setExpandedTracks(null);
    fetchAlbumsTracks(filteredAlbums.slice(0, ALBUMS_EXPAND_MAX))
      .then((t) => { if (!cancelled) setExpandedTracks(t); })
      .catch(() => { if (!cancelled) setExpandedTracks([]); });
    return () => { cancelled = true; };
  }, [albumsExpanded, tab, filteredAlbums, fetchAlbumsTracks]);
  // Shuffle the filter's songs: a random start, and "next" keeps picking inside the same songs
  const shuffleAlbums = useCallback(async () => {
    const list = albumsExpanded && expandedTracks ? expandedTracks
      : await fetchAlbumsTracks(filteredAlbums.slice(0, ALBUMS_EXPAND_MAX)).catch(() => []);
    if (list.length) playInListRef.current(list[Math.floor(Math.random() * list.length)], list, true, "Albums shuffle");
  }, [albumsExpanded, expandedTracks, fetchAlbumsTracks, filteredAlbums]);

  // Helper: pick random from a track pool, avoiding recents
  const pickRandomFromPool = useCallback((pool: Track[]) => {
    if (pool.length === 0) return;
    const recentSet = new Set(recentExcludeKeys);
    const candidates = pool.filter(
      (t) => !recentSet.has(`${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`)
    );
    const finalPool = candidates.length > 0 ? candidates : pool;
    setNowPlaying(finalPool[Math.floor(Math.random() * finalPool.length)]);
  }, [recentExcludeKeys]);

  // Pure random — no BPM/key scoring, just surprise me
  const playNext = useCallback(async () => {
    // Use prefetched track if available and matches mode
    const pf = prefetchRef.current;
    if (pf && !pf.forRadio) {
      prefetchRef.current = null;
      setNowPlaying(pf.track);
      return;
    }

    if (ilaiyaraajaMode) {
      if (ilaiyaraajaTracks.length === 0) return;
      if (nowPlaying) {
        const idx = ilaiyaraajaTracks.findIndex(
          (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
        );
        const next = idx >= 0 && idx < ilaiyaraajaTracks.length - 1 ? ilaiyaraajaTracks[idx + 1] : ilaiyaraajaTracks[0];
        setNowPlaying(next);
      } else {
        setNowPlaying(ilaiyaraajaTracks[0]);
      }
      return;
    }

    if (tamilMode) {
      if (tamilTracks.length === 0) return;
      if (nowPlaying) {
        const idx = tamilTracks.findIndex(
          (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
        );
        const next = idx >= 0 && idx < tamilTracks.length - 1 ? tamilTracks[idx + 1] : tamilTracks[0];
        setNowPlaying(next);
      } else {
        setNowPlaying(tamilTracks[0]);
      }
      return;
    }

    if (sectionMode === "ambient") {
      // Play next track sequentially in the list
      if (sectionTracks.length === 0) return;
      if (nowPlaying) {
        const idx = sectionTracks.findIndex(
          (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
        );
        const next = idx >= 0 && idx < sectionTracks.length - 1 ? sectionTracks[idx + 1] : sectionTracks[0];
        setNowPlaying(next);
      } else {
        setNowPlaying(sectionTracks[0]);
      }
      return;
    }

    // Artist detail view — play from filtered tracks if filter is active, otherwise all artist tracks
    if (selectedArtist) {
      const pool = artistFilteredTracks && artistFilteredTracks.length < tracks.length
        ? artistFilteredTracks
        : tracks;
      if (pool.length > 0) {
        pickRandomFromPool(pool);
        return;
      }
    }

    if (browseView === "tracks" && filteredTracks.length > 0) {
      pickRandomFromPool(filteredTracks);
      return;
    }

    if (artists.length === 0) return;
    const radioArtists: RadioArtist[] = artists.map((a) => ({ artist: a.artist, aliases: a.aliases }));

    try {
      if (!isMasterlistReady()) {
        const t = await pickSeedTrack(artists);
        if (t) { setNowPlaying(t); return; }
      }
      const sql = buildScoredRandomQuery(radioArtists, 0, undefined, recentExcludeKeys, await radioPool(radioArtists));
      const rows = await query<TrackRow>(sql);
      if (rows.length > 0) setNowPlaying(rowToTrack(rows[0]));
    } catch {}
  }, [radioPool, pickSeedTrack, artists, recentExcludeKeys, rowToTrack, ilaiyaraajaMode, ilaiyaraajaTracks, tamilMode, tamilTracks, sectionMode, sectionTracks, pickRandomFromPool, browseView, filteredTracks, selectedArtist, artistFilteredTracks, tracks]);

  // Radio next — BPM proximity + key compatibility scoring
  const playRadio = useCallback(async () => {
    // Use prefetched track if available and matches mode
    const pf = prefetchRef.current;
    if (pf && pf.forRadio) {
      prefetchRef.current = null;
      setNowPlaying(pf.track);
      return;
    }

    // Helper: pick from pool with BPM scoring
    const pickBpmScored = (pool: Track[]) => {
      if (pool.length === 0) return;
      const recentSet = new Set(recentExcludeKeys);
      const candidates = pool.filter(
        (t) => !recentSet.has(`${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`)
      );
      const finalPool = candidates.length > 0 ? candidates : pool;
      const currentBPM = nowPlaying?.tempo || 0;
      if (currentBPM > 0) {
        const scored = finalPool.map((t) => ({
          track: t,
          score: Math.max(0, 30 - Math.abs((t.tempo || 0) - currentBPM)) + Math.random() * 15,
        }));
        scored.sort((a, b) => b.score - a.score);
        setNowPlaying(scored[0].track);
      } else {
        setNowPlaying(finalPool[Math.floor(Math.random() * finalPool.length)]);
      }
    };

    if (ilaiyaraajaMode) {
      pickBpmScored(ilaiyaraajaTracks);
      return;
    }

    if (tamilMode) {
      pickBpmScored(tamilTracks);
      return;
    }

    if (sectionMode === "ambient") {
      pickBpmScored(sectionTracks);
      return;
    }

    // Artist detail view — play from filtered tracks if filter is active
    if (selectedArtist) {
      const pool = artistFilteredTracks && artistFilteredTracks.length < tracks.length
        ? artistFilteredTracks
        : tracks;
      if (pool.length > 0) {
        pickBpmScored(pool);
        return;
      }
    }

    if (browseView === "tracks" && filteredTracks.length > 0) {
      pickBpmScored(filteredTracks);
      return;
    }

    if (artists.length === 0) return;
    const radioArtists: RadioArtist[] = artists.map((a) => ({ artist: a.artist, aliases: a.aliases }));
    const currentBPM = nowPlaying?.tempo || 0;
    const currentKey = nowPlaying?.key;
    const compatKeys = currentKey != null && currentKey >= 0 ? getCompatibleKeys(currentKey) : undefined;

    try {
      if (!isMasterlistReady()) {
        const t = await pickSeedTrack(artists);
        if (t) { setNowPlaying(t); return; }
      }
      const sql = buildScoredRandomQuery(radioArtists, currentBPM, compatKeys, recentExcludeKeys, await radioPool(radioArtists));
      const rows = await query<TrackRow>(sql);
      if (rows.length > 0) setNowPlaying(rowToTrack(rows[0]));
    } catch {}
  }, [radioPool, pickSeedTrack, artists, nowPlaying, recentExcludeKeys, rowToTrack, ilaiyaraajaMode, ilaiyaraajaTracks, tamilMode, tamilTracks, sectionMode, sectionTracks, browseView, filteredTracks, selectedArtist, artistFilteredTracks, tracks]);

  // Autoplay from URL param (?autoplay=1) — one-shot on first load
  useEffect(() => {
    if (!pendingAutoplay.current || loading || allArtists.length === 0) return;
    if (nowPlaying) return; // already playing (e.g. ?t= was in URL)
    pendingAutoplay.current = false;
    setRadioMode(true);
    playRadio();
  }, [loading, allArtists, nowPlaying, playRadio]);

  // --- Setlist playback ---
  const playFromSetlist = useCallback((track: SetlistTrack, index: number) => {
    setSetlistMode(true);
    setRadioMode(false);
    setChannelMode(false);
    setlistIndexRef.current = index;
    setNowPlaying(track);
  }, []);

  const playNextInSetlist = useCallback(() => {
    const nextIndex = setlistIndexRef.current + 1;
    if (nextIndex < setlist.length) {
      setlistIndexRef.current = nextIndex;
      setNowPlaying(setlist[nextIndex]);
    } else {
      // End of setlist — stop
      setSetlistMode(false);
      setlistIndexRef.current = -1;
    }
  }, [setlist]);

  // --- Channel radio: start at the clicked track, then shuffle through the rest; reshuffle at the end ---
  // A channel song is YouTube (videoId) or SoundCloud-only (soundcloudId).
  const trackIdentity = (t?: Track | null) => (t ? t.videoId || `sc:${t.soundcloudId}` : "");

  const playChannel = useCallback((list: Track[], startIndex: number, name = "") => {
    if (!list.length) return;
    channelNameRef.current = name;
    const start = list[startIndex] ?? list[0];
    const rest = list.filter((t) => t !== start).sort(() => Math.random() - 0.5);
    channelQueueRef.current = [start, ...rest];
    channelIdxRef.current = 0;
    setSetlistMode(false);
    setRadioMode(false);
    setChannelMode(true);
    setNowPlaying(start);
  }, []);

  const playNextInChannel = useCallback(() => {
    const q = channelQueueRef.current;
    if (!q.length) return;
    let i = channelIdxRef.current + 1;
    if (i >= q.length) { channelQueueRef.current = [...q].sort(() => Math.random() - 0.5); i = 0; }
    channelIdxRef.current = i;
    setNowPlaying(channelQueueRef.current[i]);
  }, []);

  // Only continue the channel while what's playing came from it (a track played from elsewhere ends it)
  const inChannel = channelMode && !!nowPlaying && trackIdentity(channelQueueRef.current[channelIdxRef.current]) === trackIdentity(nowPlaying);

  const playPrevInChannel = useCallback(() => {
    const i = channelIdxRef.current - 1;
    if (i < 0) return;
    channelIdxRef.current = i;
    setNowPlaying(channelQueueRef.current[i]);
  }, []);

  // --- List playback: next / previous stay inside the list the song was started from ---
  // `label` is shown in the player as "From …"
  const playInList = useCallback((track: Track, tracks: Track[], random = false, label = "") => {
    listCtxRef.current = { tracks: tracks.includes(track) ? tracks : [track, ...tracks], random, label };
    listPickRef.current = null;
    setSetlistMode(false);
    setChannelMode(false);
    setListMode(true);
    setNowPlaying(track);
  }, []);

  playInListRef.current = playInList;

  // Same object as a row of the list: a song started from anywhere else ends list playback
  const inList = useMemo(
    () => listMode && !!nowPlaying && !!listCtxRef.current?.tracks.includes(nowPlaying),
    [listMode, nowPlaying]
  );

  const pickNextInList = useCallback((): Track | null => {
    const ctx = listCtxRef.current;
    if (!ctx || ctx.tracks.length === 0 || !nowPlaying) return null;
    const list = ctx.tracks;
    if (!radioMode && !ctx.random) {
      return list[(list.indexOf(nowPlaying) + 1) % list.length];
    }
    const recentSet = new Set(recentExcludeKeys);
    const fresh = list.filter((t) => !recentSet.has(`${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`));
    const pool = fresh.length > 0 ? fresh : list;
    const bpm = radioMode ? nowPlaying.tempo || 0 : 0;
    if (bpm > 0) {
      // Radio on: same BPM-closeness scoring as the main radio, kept inside the list
      let best = pool[0], bestScore = -1;
      for (const t of pool) {
        const score = Math.max(0, 30 - Math.abs((t.tempo || 0) - bpm)) + Math.random() * 15;
        if (score > bestScore) { best = t; bestScore = score; }
      }
      return best;
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }, [nowPlaying, radioMode, recentExcludeKeys]);

  const playNextInList = useCallback(() => {
    const pre = listPickRef.current;
    listPickRef.current = null;
    const next = pre && pre.from === nowPlaying ? pre.track : pickNextInList();
    if (next) setNowPlaying(next);
  }, [nowPlaying, pickNextInList]);

  const playPrevInList = useCallback(() => {
    const ctx = listCtxRef.current;
    if (!ctx || !nowPlaying) return;
    listPickRef.current = null;
    if (!ctx.random && !radioMode) {
      const i = ctx.tracks.indexOf(nowPlaying);
      setNowPlaying(ctx.tracks[(i - 1 + ctx.tracks.length) % ctx.tracks.length]);
      return;
    }
    // random order: go back through what was actually played, staying in the list
    const i = recentlyPlayed.indexOf(nowPlaying);
    const prev = recentlyPlayed.slice(i + 1).find((t) => ctx.tracks.includes(t));
    if (prev) setNowPlaying(prev);
  }, [nowPlaying, radioMode, recentlyPlayed]);

  const playPrevInSetlist = useCallback(() => {
    const prevIndex = setlistIndexRef.current - 1;
    if (prevIndex >= 0) {
      setlistIndexRef.current = prevIndex;
      setNowPlaying(setlist[prevIndex]);
    }
  }, [setlist]);

  const playPrevRecent = useCallback(() => {
    if (!nowPlaying) return;
    const idx = recentlyPlayed.findIndex(
      (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
    );
    const prev = recentlyPlayed[idx + 1] || recentlyPlayed[1];
    if (prev) setNowPlaying(prev);
  }, [nowPlaying, recentlyPlayed]);

  // One "next" and one "previous" for every control (player buttons, N key, lock screen):
  // setlist, then channel, then the list the song came from, then radio / random.
  const advanceNext = setlistMode ? playNextInSetlist : inChannel ? playNextInChannel : inList ? playNextInList : radioMode ? playRadio : playNext;
  const advancePrev = setlistMode ? playPrevInSetlist : inChannel ? playPrevInChannel : inList ? playPrevInList : playPrevRecent;
  const advancePrevRef = useRef(advancePrev);
  advancePrevRef.current = advancePrev;
  playRandomRef.current = advanceNext;

  // Shown in the player: where the current song came from, i.e. where Next will stay
  const playingFrom = !nowPlaying ? "" : setlistMode ? (savedSetlists.active || "Setlist")
    : inChannel ? (channelNameRef.current || "Channel")
    : inList ? (listCtxRef.current?.label || "")
    : radioMode ? "Radio" : "";

  // When a song ends (or cannot be played): carry on wherever the song came from
  const handleAutoNext = useCallback(() => {
    if (setlistMode) playNextInSetlist();
    else if (inChannel) playNextInChannel();
    else if (inList) playNextInList();
    else if (radioMode) playRadio();
  }, [setlistMode, playNextInSetlist, inChannel, playNextInChannel, inList, playNextInList, radioMode, playRadio]);

  // --- Prefetch next track in background ---
  const resolveVideoId = useCallback(async (trackName: string, artistNames: string): Promise<string | null> => {
    const artist = artistNames.split(";")[0].trim();
    const q = `${trackName} ${artist}`;
    try {
      const res = await fetch(`/api/search-yt?q=${encodeURIComponent(q)}`);
      if (!res.ok) return null;
      const data = await res.json();
      return data.videoId || null;
    } catch { return null; }
  }, []);

  const prefetchNext = useCallback(async (forRadio: boolean): Promise<Track | null> => {
    prefetchAbortRef.current?.abort();
    const abort = new AbortController();
    prefetchAbortRef.current = abort;

    try {
      let nextTrack: Track | null = null;

      // Pick from section/tamil pool or from artist radio
      const pickFromPool = (pool: Track[]): Track | null => {
        if (pool.length === 0) return null;
        const recentSet = new Set(recentExcludeKeys);
        const candidates = pool.filter(
          (t) => !recentSet.has(`${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`)
        );
        const finalPool = candidates.length > 0 ? candidates : pool;
        if (forRadio && nowPlaying?.tempo) {
          const scored = finalPool.map((t) => ({
            track: t,
            score: Math.max(0, 30 - Math.abs((t.tempo || 0) - (nowPlaying?.tempo || 0))) + Math.random() * 15,
          }));
          scored.sort((a, b) => b.score - a.score);
          return scored[0].track;
        }
        return finalPool[Math.floor(Math.random() * finalPool.length)];
      };

      if (ilaiyaraajaMode) {
        if (forRadio) {
          nextTrack = pickFromPool(ilaiyaraajaTracks);
        } else {
          const idx = nowPlaying ? ilaiyaraajaTracks.findIndex(
            (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
          ) : -1;
          nextTrack = idx >= 0 && idx < ilaiyaraajaTracks.length - 1 ? ilaiyaraajaTracks[idx + 1] : ilaiyaraajaTracks[0];
        }
      } else if (tamilMode) {
        if (forRadio) {
          nextTrack = pickFromPool(tamilTracks);
        } else {
          const idx = nowPlaying ? tamilTracks.findIndex(
            (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
          ) : -1;
          nextTrack = idx >= 0 && idx < tamilTracks.length - 1 ? tamilTracks[idx + 1] : tamilTracks[0];
        }
      } else if (sectionMode === "ambient") {
        if (forRadio) {
          nextTrack = pickFromPool(sectionTracks);
        } else {
          // Sequential next for non-radio
          const idx = nowPlaying ? sectionTracks.findIndex(
            (t) => t.trackName === nowPlaying.trackName && t.artistNames === nowPlaying.artistNames
          ) : -1;
          nextTrack = idx >= 0 && idx < sectionTracks.length - 1 ? sectionTracks[idx + 1] : sectionTracks[0];
        }
      } else if (selectedArtist && tracks.length > 0) {
        // Artist page: same pool playNext / playRadio use, so the prefetched song stays with the artist
        nextTrack = pickFromPool(artistFilteredTracks && artistFilteredTracks.length < tracks.length ? artistFilteredTracks : tracks);
      } else if (browseView === "tracks" && filteredTracks.length > 0) {
        nextTrack = pickFromPool(filteredTracks);
      } else {
        if (artists.length === 0) return null;
        const radioArtists: RadioArtist[] = artists.map((a) => ({ artist: a.artist, aliases: a.aliases }));
        const currentBPM = forRadio ? (nowPlaying?.tempo || 0) : 0;
        const currentKey = forRadio ? nowPlaying?.key : undefined;
        const compatKeys = currentKey != null && currentKey >= 0 ? getCompatibleKeys(currentKey) : undefined;
        // masterlist still loading (first seconds of a visit): take the next song from the seed
        // too, so even the first Next has something buffered
        if (!isMasterlistReady()) nextTrack = await pickSeedTrack(artists);
        if (!nextTrack) {
          const sql = buildScoredRandomQuery(radioArtists, currentBPM, compatKeys, recentExcludeKeys, await radioPool(radioArtists));
          const rows = await query<TrackRow>(sql);
          if (rows.length > 0) nextTrack = rowToTrack(rows[0]);
        }
      }

      if (abort.signal.aborted || !nextTrack) return null;

      // Pre-resolve videoId if missing
      if (!nextTrack.videoId && !nextTrack.soundcloudId && !nextTrack.soundcloudUrl && !nextTrack.mixcloudKey) {
        const vid = await resolveVideoId(nextTrack.trackName, nextTrack.artistNames);
        if (abort.signal.aborted) return null;
        if (vid) nextTrack = { ...nextTrack, videoId: vid };
      }

      if (abort.signal.aborted) return null;
      prefetchRef.current = { track: nextTrack, forRadio };
      return nextTrack;
    } catch { return null; }
  }, [artists, nowPlaying, recentExcludeKeys, rowToTrack, ilaiyaraajaMode, ilaiyaraajaTracks, tamilMode, tamilTracks, sectionMode, sectionTracks, resolveVideoId, browseView, filteredTracks, selectedArtist, artistFilteredTracks, tracks, pickSeedTrack, radioPool]);

  // A second after a song starts, work out what comes next and hand it to the player, which
  // buffers it in a second (silent) player so the changeover has no loading gap.
  useEffect(() => {
    setUpNext(null);
    if (!nowPlaying) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      let next: Track | null;
      if (setlistMode) next = setlist[setlistIndexRef.current + 1] ?? null;
      else if (inChannel) next = channelQueueRef.current[channelIdxRef.current + 1] ?? null;
      else if (inList) {
        next = pickNextInList();
        listPickRef.current = next ? { from: nowPlaying, track: next } : null;
      } else next = await prefetchNext(radioMode);
      if (!cancelled) setUpNext(next);
    }, 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [nowPlaying, radioMode, prefetchNext, setlistMode, setlist, inChannel, inList, pickNextInList]);

  // --- Lock screen / MediaSession controls ---
  // Title, artist and cover here; next / previous follow the same rules as the on-screen
  // buttons (setlist, channel, list, radio). Play, pause, seek and the progress position are
  // set by the player itself (src/components/youtube-player.tsx).
  useEffect(() => {
    if (!("mediaSession" in navigator) || !nowPlaying) return;
    const artist = nowPlaying.artistNames.split(";")[0].trim();
    navigator.mediaSession.metadata = new MediaMetadata({
      title: nowPlaying.trackName,
      artist,
      album: nowPlaying.albumName || undefined,
      artwork: nowPlaying.videoId
        ? [
            { src: `https://i.ytimg.com/vi/${nowPlaying.videoId}/mqdefault.jpg`, sizes: "320x180", type: "image/jpeg" },
            { src: `https://i.ytimg.com/vi/${nowPlaying.videoId}/hqdefault.jpg`, sizes: "480x360", type: "image/jpeg" },
          ]
        : [{ src: "/icon-512.png", sizes: "512x512", type: "image/png" }],
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => playRandomRef.current?.());
    navigator.mediaSession.setActionHandler("previoustrack", () => advancePrevRef.current());
  }, [nowPlaying]);

  const handleImport = useCallback(async (lines: { track: string; artist: string }[]) => {
    try {
      const sql = buildBatchTrackLookupQuery(lines);
      const rows = await query<{
        trackName: string;
        artistNames: string;
        albumName: string;
        genres: string | null;
        tempo: number | null;
        duration: string;
        key: number | null;
        popularity: number | null;
        videoId: string;
        soundcloudId: string | null;
        bandcampId: string | null;
      }>(sql);

      const lookup = new Map<string, typeof rows[0]>();
      for (const r of rows) {
        lookup.set(r.trackName.toLowerCase(), r);
      }

      const newTracks: SetlistTrack[] = lines.map((line, i) => {
        const match = lookup.get(line.track.toLowerCase());
        const id = `${line.track}-${line.artist}-${Date.now()}-${i}`;
        // Only trust a title match (incl. its videoId) when the artist agrees too;
        // otherwise keep the imported identity as a stub and resolve by search at play,
        // so a same-titled different song is never substituted.
        const plArtist = line.artist.split(/[;,]/)[0].trim().toLowerCase();
        const enrich = match && plArtist && match.artistNames.toLowerCase().includes(plArtist) ? match : null;
        return {
          trackName: line.track,
          artistNames: line.artist,
          albumName: enrich?.albumName || "",
          genres: enrich?.genres ? enrich.genres.split(",").map((g) => g.trim()) : [],
          tempo: enrich ? Number(enrich.tempo) || 0 : 0,
          duration: enrich?.duration || "",
          key: enrich ? Number(enrich.key) || 0 : 0,
          popularity: enrich ? Number(enrich.popularity) || 0 : 0,
          videoId: enrich?.videoId || "",
          soundcloudId: enrich?.soundcloudId || "",
          bandcampId: enrich?.bandcampId || "",
          id,
          position: i,
        };
      });

      setSetlist(newTracks);
    } catch {
      const newTracks: SetlistTrack[] = lines.map((line, i) => ({
        trackName: line.track,
        artistNames: line.artist,
        albumName: "",
        genres: [],
        tempo: 0,
        duration: "",
        key: 0,
        popularity: 0,
        videoId: "",
        soundcloudId: "",
        bandcampId: "",
        id: `${line.track}-${line.artist}-${Date.now()}-${i}`,
        position: i,
      }));
      setSetlist(newTracks);
    }
  }, []);

  // --- Multi-setlist operations ---

  const handleSave = useCallback(() => {
    const id = setlistId || `setlist-${Date.now()}`;
    const name = setlistName || "Untitled";

    const updated: SavedSetlists = {
      active: id,
      setlists: {
        ...savedSetlists.setlists,
        [id]: { name, tracks: setlist, chapters },
      },
    };
    setSavedSetlists(updated);
    saveSavedSetlists(updated);
    setSetlistId(id);
    setSetlistName(name);
  }, [setlistId, setlistName, setlist, chapters, savedSetlists]);

  const handleNew = useCallback(() => {
    const name = prompt("Setlist name:");
    if (!name) return;

    const id = `setlist-${Date.now()}`;
    setSetlist([]);
    setSetlistName(name);
    setSetlistId(id);
    setChapters([]);
    setChapterSuggestions([]);
    setSuggestingForChapter(null);

    const updated: SavedSetlists = {
      active: id,
      setlists: {
        ...savedSetlists.setlists,
        [id]: { name, tracks: [] },
      },
    };
    setSavedSetlists(updated);
    saveSavedSetlists(updated);
  }, [savedSetlists]);

  const handleLoadBrowser = useCallback((id: string) => {
    const entry = savedSetlists.setlists[id];
    if (!entry) return;
    setSetlist(entry.tracks);
    setSetlistName(entry.name);
    setSetlistId(id);
    setChapters(entry.chapters || []);
    setChapterSuggestions([]);
    setSuggestingForChapter(null);

    const updated = { ...savedSetlists, active: id };
    setSavedSetlists(updated);
    saveSavedSetlists(updated);
  }, [savedSetlists]);

  const handleLoadVault = useCallback(async (entry: SetlistManifestEntry) => {
    try {
      const csvRows = await fetchSetlistCSV(entry.file);

      // Hydrate from masterlist via DuckDB
      const lines = csvRows.map((r) => ({ track: r.track, artist: r.artist }));
      let hydratedTracks: SetlistTrack[];

      if (lines.length > 0) {
        try {
          const sql = buildBatchTrackLookupQuery(lines);
          const rows = await query<{
            trackName: string;
            artistNames: string;
            albumName: string;
            genres: string | null;
            tempo: number | null;
            duration: string;
            key: number | null;
            popularity: number | null;
            videoId: string;
            soundcloudId: string | null;
            bandcampId: string | null;
          }>(sql);

          const lookup = new Map<string, typeof rows[0]>();
          for (const r of rows) {
            lookup.set(r.trackName.toLowerCase(), r);
          }

          hydratedTracks = csvRows.map((csvRow, i) => {
            const match = lookup.get(csvRow.track.toLowerCase());
            // Only trust a title match (incl. its videoId) when the artist agrees too;
            // otherwise keep CSV identity as a stub and let the player resolve by search,
            // so a same-titled different song is never substituted.
            const plArtist = csvRow.artist.split(/[;,]/)[0].trim().toLowerCase();
            const enrich = match && plArtist && match.artistNames.toLowerCase().includes(plArtist) ? match : null;
            return {
              trackName: csvRow.track,
              artistNames: csvRow.artist,
              albumName: enrich?.albumName || "",
              genres: enrich?.genres ? enrich.genres.split(",").map((g) => g.trim()) : [],
              tempo: enrich ? Number(enrich.tempo) || 0 : (csvRow.bpm ? Number(csvRow.bpm) : 0),
              duration: csvRow.duration || enrich?.duration || "",
              key: enrich ? Number(enrich.key) || 0 : (csvRow.key ? Number(csvRow.key) : 0),
              popularity: enrich ? Number(enrich.popularity) || 0 : 0,
              videoId: enrich?.videoId || "",
              soundcloudId: enrich?.soundcloudId || "",
              bandcampId: enrich?.bandcampId || "",
              id: `vault-${entry.id}-${i}`,
              position: i,
            };
          });
        } catch {
          // Fallback: use CSV data directly
          hydratedTracks = csvRows.map((csvRow, i) => ({
            trackName: csvRow.track,
            artistNames: csvRow.artist,
            albumName: "",
            genres: [],
            tempo: csvRow.bpm ? Number(csvRow.bpm) : 0,
            duration: csvRow.duration || "",
            key: csvRow.key ? Number(csvRow.key) : 0,
            popularity: 0,
            videoId: "",
          soundcloudId: "",
          bandcampId: "",
            id: `vault-${entry.id}-${i}`,
            position: i,
          }));
        }
      } else {
        hydratedTracks = [];
      }

      // Load as a new browser copy
      const newId = `vault-${entry.id}-${Date.now()}`;
      setSetlist(hydratedTracks);
      setSetlistName(entry.name);
      setSetlistId(newId);
      setChapters([]);
      setChapterSuggestions([]);
      setSuggestingForChapter(null);

      const updated: SavedSetlists = {
        active: newId,
        setlists: {
          ...savedSetlists.setlists,
          [newId]: { name: entry.name, tracks: hydratedTracks },
        },
      };
      setSavedSetlists(updated);
      saveSavedSetlists(updated);
    } catch (e) {
      console.error("Failed to load vault setlist:", e);
    }
  }, [savedSetlists]);

  const handleLoadPlaylist = useCallback(async (playlistId: string, title: string) => {
    try {
      setPlaylistLoading(playlistId);
      const playlist = await fetchPlaylist(playlistId);
      const lines = playlist.tracks.map((t) => ({ track: t.title, artist: t.artist }));

      let hydratedTracks: SetlistTrack[];

      if (lines.length > 0) {
        try {
          // Batch lookup in chunks to handle large playlists
          const CHUNK = 200;
          type MasterlistRow = { trackName: string; artistNames: string; albumName: string; genres: string | null; tempo: number | null; duration: string; key: number | null; popularity: number | null; videoId: string; soundcloudId: string | null; bandcampId: string | null };
          const lookup = new Map<string, MasterlistRow>();

          for (let i = 0; i < lines.length; i += CHUNK) {
            const chunk = lines.slice(i, i + CHUNK);
            const sql = buildBatchTrackLookupQuery(chunk);
            const rows = await query<MasterlistRow>(sql);
            for (const r of rows) {
              lookup.set(r.trackName.toLowerCase(), r);
            }
          }

          hydratedTracks = playlist.tracks.map((pt, i) => {
            const match = lookup.get(pt.title.toLowerCase());
            // Playlist identity (videoId/title/artist) is authoritative; only borrow
            // cosmetic metadata from a match when the artist agrees, since title-only
            // matches collide across the 65K-row masterlist and would swap the song.
            const plArtist = pt.artist.split(/[;,]/)[0].trim().toLowerCase();
            const enrich = match && plArtist && match.artistNames.toLowerCase().includes(plArtist) ? match : null;
            return {
              trackName: pt.title,
              artistNames: pt.artist,
              albumName: pt.album || enrich?.albumName || "",
              genres: enrich?.genres ? enrich.genres.split(",").map((g) => g.trim()) : [],
              tempo: enrich ? Number(enrich.tempo) || 0 : 0,
              duration: pt.duration || enrich?.duration || "",
              key: enrich ? Number(enrich.key) || 0 : 0,
              popularity: enrich ? Number(enrich.popularity) || 0 : 0,
              videoId: pt.videoId || enrich?.videoId || "",
              soundcloudId: enrich?.soundcloudId || "",
              bandcampId: enrich?.bandcampId || "",
              id: `pl-${playlistId}-${i}`,
              position: i,
            };
          });
        } catch {
          hydratedTracks = playlist.tracks.map((pt, i) => ({
            trackName: pt.title,
            artistNames: pt.artist,
            albumName: pt.album || "",
            genres: [],
            tempo: 0,
            duration: pt.duration || "",
            key: 0,
            popularity: 0,
            videoId: pt.videoId || "",
            soundcloudId: "",
            bandcampId: "",
            id: `pl-${playlistId}-${i}`,
            position: i,
          }));
        }
      } else {
        hydratedTracks = [];
      }

      const newId = `playlist-${playlistId}-${Date.now()}`;
      setSetlist(hydratedTracks);
      setSetlistName(title);
      setSetlistId(newId);
      setChapters([]);
      setChapterSuggestions([]);
      setSuggestingForChapter(null);

      const updated: SavedSetlists = {
        active: newId,
        setlists: {
          ...savedSetlists.setlists,
          [newId]: { name: title, tracks: hydratedTracks },
        },
      };
      setSavedSetlists(updated);
      saveSavedSetlists(updated);
      setTab("browse");
    } catch (e) {
      console.error("Failed to load playlist:", e);
    } finally {
      setPlaylistLoading(null);
    }
  }, [savedSetlists]);

  // Multi-playlist shuffle: merge N playlists into one deduped pool, shuffle, play through.
  // Transient — not written to savedSetlists, so it never touches localStorage.
  const handleShufflePlaylists = useCallback(async (selected: { id: string; title: string }[]) => {
    if (selected.length === 0) return;
    try {
      setPlaylistLoading(selected[0].id);

      type Raw = { title: string; artist: string; album: string; videoId: string; duration: string };
      const byKey = new Map<string, { raw: Raw; sources: { playlistId: string; title: string }[] }>();
      for (const sel of selected) {
        const playlist = await fetchPlaylist(sel.id);
        for (const t of playlist.tracks) {
          const key = t.videoId || `${t.title.toLowerCase()}:::${t.artist.toLowerCase()}`;
          const existing = byKey.get(key);
          if (existing) {
            if (!existing.sources.some((s) => s.playlistId === sel.id)) existing.sources.push({ playlistId: sel.id, title: sel.title });
          } else {
            byKey.set(key, { raw: t, sources: [{ playlistId: sel.id, title: sel.title }] });
          }
        }
      }

      const unique = [...byKey.values()];

      // Batch-enrich against masterlist for BPM/key/genre (chunked), same as single-playlist load
      const CHUNK = 200;
      type MasterlistRow = { trackName: string; artistNames: string; albumName: string; genres: string | null; tempo: number | null; duration: string; key: number | null; popularity: number | null; videoId: string; soundcloudId: string | null; bandcampId: string | null };
      const lookup = new Map<string, MasterlistRow>();
      const lines = unique.map((u) => ({ track: u.raw.title, artist: u.raw.artist }));
      try {
        for (let i = 0; i < lines.length; i += CHUNK) {
          const chunk = lines.slice(i, i + CHUNK);
          const sql = buildBatchTrackLookupQuery(chunk);
          const rows = await query<MasterlistRow>(sql);
          for (const r of rows) lookup.set(r.trackName.toLowerCase(), r);
        }
      } catch {}

      const tracks: SetlistTrack[] = unique.map((u, i) => {
        const match = lookup.get(u.raw.title.toLowerCase());
        // Title-only matches collide constantly across the 65K-row masterlist, so only
        // trust a match for cosmetic metadata (BPM/key/genre) when the artist also agrees.
        // Identity (videoId/title/artist) always stays the playlist's own, so shuffle never
        // plays a different same-titled song.
        const plArtist = u.raw.artist.split(/[;,]/)[0].trim().toLowerCase();
        const enrich = match && plArtist && match.artistNames.toLowerCase().includes(plArtist) ? match : null;
        return {
          trackName: u.raw.title,
          artistNames: u.raw.artist,
          albumName: u.raw.album || enrich?.albumName || "",
          genres: enrich?.genres ? enrich.genres.split(",").map((g) => g.trim()) : [],
          tempo: enrich ? Number(enrich.tempo) || 0 : 0,
          duration: u.raw.duration || enrich?.duration || "",
          key: enrich ? Number(enrich.key) || 0 : 0,
          popularity: enrich ? Number(enrich.popularity) || 0 : 0,
          videoId: u.raw.videoId || enrich?.videoId || "",
          soundcloudId: enrich?.soundcloudId || "",
          bandcampId: enrich?.bandcampId || "",
          id: `pool-${i}`,
          position: i,
          sources: u.sources,
        };
      });

      // Fisher-Yates shuffle, then renumber positions
      for (let i = tracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
      }
      tracks.forEach((t, i) => { t.position = i; });

      setSetlist(tracks);
      setSetlistName(`${selected.length} playlists`);
      setSetlistId(`pool-${Date.now()}`);
      setChapters([]);
      setChapterSuggestions([]);
      setSuggestingForChapter(null);
      setTab("browse");

      if (tracks.length > 0) playFromSetlist(tracks[0], 0);
    } catch (e) {
      console.error("Failed to shuffle playlists:", e);
    } finally {
      setPlaylistLoading(null);
    }
  }, [playFromSetlist]);

  const handleDeleteBrowser = useCallback((id: string) => {
    const { [id]: _, ...rest } = savedSetlists.setlists;
    const updated: SavedSetlists = {
      active: savedSetlists.active === id ? null : savedSetlists.active,
      setlists: rest,
    };
    setSavedSetlists(updated);
    saveSavedSetlists(updated);

    // If we deleted the active setlist, clear the UI
    if (setlistId === id) {
      setSetlist([]);
      setSetlistName(null);
      setSetlistId(null);
      setChapters([]);
      setChapterSuggestions([]);
      setSuggestingForChapter(null);
    }
  }, [savedSetlists, setlistId]);

  const handleRename = useCallback((name: string) => {
    setSetlistName(name);
    if (setlistId && savedSetlists.setlists[setlistId]) {
      const updated: SavedSetlists = {
        ...savedSetlists,
        setlists: {
          ...savedSetlists.setlists,
          [setlistId]: { ...savedSetlists.setlists[setlistId], name },
        },
      };
      setSavedSetlists(updated);
      saveSavedSetlists(updated);
    }
  }, [setlistId, savedSetlists]);

  // --- Chapter operations ---

  const handleRequestSuggestions = useCallback(async (chapterId: string) => {
    const chapter = chapters.find((c) => c.id === chapterId);
    if (!chapter) return;

    // Find the tracks in this chapter
    const sorted = [...chapters].sort((a, b) => a.startIndex - b.startIndex);
    const ci = sorted.findIndex((c) => c.id === chapterId);
    const endIndex = ci < sorted.length - 1 ? sorted[ci + 1].startIndex : setlist.length;
    const chapterTracks = setlist.slice(chapter.startIndex, endIndex);

    if (chapterTracks.length === 0) {
      setChapterSuggestions([]);
      setSuggestingForChapter(null);
      return;
    }

    // Compute chapter averages
    const bpms = chapterTracks.map((t) => t.tempo).filter((b) => b > 0);
    const avgBpm = bpms.length > 0 ? bpms.reduce((a, b) => a + b, 0) / bpms.length : 120;
    const keys = chapterTracks.map((t) => t.key).filter((k) => k > 0);
    const dominantKey = getMostCommonKey(keys);
    const compatKeys = dominantKey > 0 ? getCompatibleKeys(dominantKey) : [];

    // Determine target chapter type: use the NEXT chapter's type if it exists, otherwise same type
    const nextChapter = ci < sorted.length - 1 ? sorted[ci + 1] : null;
    const targetType = nextChapter ? nextChapter.type : chapter.type;

    // Exclude current setlist tracks
    const excludeKeys = setlist.map((t) =>
      `${t.trackName.toLowerCase()}:::${t.artistNames.toLowerCase()}`
    );

    try {
      const sql = buildChapterSuggestionQuery(avgBpm, compatKeys, targetType, excludeKeys);
      const rows = await query<Track>(sql);
      setChapterSuggestions(rows);
      setSuggestingForChapter(chapterId);
    } catch (e) {
      console.error("Failed to get chapter suggestions:", e);
    }
  }, [chapters, setlist]);

  const handleAddSuggestion = useCallback((track: Track) => {
    addToSetlist(track);
    // Remove this track from suggestions
    setChapterSuggestions((prev) => prev.filter((t) => t.trackName !== track.trackName || t.artistNames !== track.artistNames));
  }, [addToSetlist]);

  const handleToggleSeed = useCallback((chapterId: string, trackId: string) => {
    setChapters((prev) => prev.map((ch) => {
      if (ch.id !== chapterId) return ch;
      const seeds = ch.seedTrackIds.includes(trackId)
        ? ch.seedTrackIds.filter((id) => id !== trackId)
        : [...ch.seedTrackIds, trackId];
      return { ...ch, seedTrackIds: seeds };
    }));
  }, []);

  const handleAutoSort = useCallback(() => {
    setSetlist((prev) => {
      const sorted = sortByHarmonicFlow(prev);
      return sorted.map((t, i) => ({ ...t, position: i }));
    });
  }, []);

  const browserSetlistsList = Object.entries(savedSetlists.setlists).map(([id, data]) => ({
    id,
    name: data.name,
    trackCount: data.tracks.length,
  }));

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="text-center">
          <h1 className="text-sm font-bold text-red-500 uppercase tracking-widest mb-2">Error</h1>
          <p className="text-muted text-sm">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex h-screen overflow-hidden bg-background pt-[env(safe-area-inset-top)] ${nowPlaying ? "pb-56 md:pb-16" : ""}`}>
      {/* Left: Browse / Setlists */}
      <div className="flex-1 min-w-0 md:border-r border-border flex flex-col min-h-0">
        <div className="px-3 md:px-5 py-3 border-b border-border flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 md:gap-3 flex-wrap">
            <h1
              className="font-display text-sm font-bold uppercase tracking-[0.2em] cursor-pointer hover:text-red-400 transition-colors shrink-0"
              onClick={() => {
                // Full reset to the default browse state (artist, tab, section,
                // all filters incl. NTS/search, view, tamil/album drill-downs).
                handleSelectArtist(null);
                setTab("browse");
                setSectionMode("browse");
                prevSectionMode.current = "browse";
                setFilters(DEFAULT_FILTERS);
                setBrowseView("artists");
                setTamilMode(false);
                setIlaiyaraajaMode(false);
                setSelectedAlbum(null);
                setAlbumsSearch("");
              }}
            >{sectionMode === "tv" ? "Pyaar TV" : "Pyaar Radio"}</h1>
            <button
              onClick={() => { setSectionMode("tv"); setTamilMode(false); setIlaiyaraajaMode(false); }}
              className={`px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors shrink-0 ${
                sectionMode === "tv"
                  ? "bg-red-600 text-accent-foreground"
                  : "bg-surface text-muted hover:text-red-400"
              }`}
            >
              TV
            </button>
            <button
              onClick={() => { playRadio(); setRadioMode(true); setSetlistMode(false); }}
              disabled={artists.length === 0}
              className={`px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors shrink-0 ${
                radioMode
                  ? "bg-red-600 text-accent-foreground"
                  : "bg-surface text-muted hover:text-white disabled:text-muted"
              }`}
              title="Shuffle play from filtered artists"
            >
              Radio
            </button>
            <button
              onClick={() => {
                navigator.clipboard.writeText(buildShareUrl());
                setShareCopied(true);
                setTimeout(() => setShareCopied(false), 1500);
              }}
              className="px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors shrink-0 bg-surface text-muted hover:text-white"
              title="Copy shareable link with autoplay"
            >
              {shareCopied ? "Copied!" : "Share"}
            </button>
            <button
              onClick={toggleTheme}
              className="px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors shrink-0 bg-surface text-muted hover:text-white"
              title={theme === "dark" ? "Switch to the cream theme" : "Switch to the dark theme"}
              aria-label={theme === "dark" ? "Switch to the cream theme" : "Switch to the dark theme"}
            >
              {/* shows where the button takes you: sun = go light, moon = go dark */}
              <span aria-hidden="true" className="text-sm leading-none">{theme === "dark" ? "☀️" : "🌙"}</span>
            </button>
          </div>
          <div className="flex gap-1">
            <a
              href="/radar"
              className="px-3 py-1 text-[10px] uppercase tracking-wider transition-colors bg-surface text-muted hover:text-white"
              title="New releases from the artists and labels I follow"
            >
              Radar
            </a>
            <Link
              href="/sets"
              className="px-3 py-1 text-[10px] uppercase tracking-wider transition-colors bg-surface text-muted hover:text-white"
              title="My recorded mixes"
            >
              Sets
            </Link>
            <button
              onClick={() => setTab("browse")}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider transition-colors ${
                tab === "browse"
                  ? "bg-surface-alt text-white"
                  : "bg-surface text-muted hover:text-white"
              }`}
            >
              Browse
            </button>
            <button
              onClick={() => { setTab("liked"); handleSelectArtist(null); }}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider whitespace-nowrap transition-colors ${
                tab === "liked"
                  ? "bg-red-600 text-accent-foreground"
                  : "bg-surface text-muted hover:text-white"
              }`}
              title="All liked songs"
            >
              ♥ Liked
            </button>
            <button
              onClick={() => { setTab("albums"); setSelectedAlbum(null); handleSelectArtist(null); }}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider transition-colors ${
                tab === "albums"
                  ? "bg-red-600 text-accent-foreground"
                  : "bg-surface text-muted hover:text-white"
              }`}
              title="Saved albums"
            >
              Albums
            </button>
            <button
              onClick={() => setTab("setlists")}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider transition-colors ${
                tab === "setlists"
                  ? "bg-surface-alt text-white"
                  : "bg-surface text-muted hover:text-white"
              }`}
            >
              Setlists
              {browserSetlistsList.length > 0 && (
                <span className="ml-1.5 text-muted">{browserSetlistsList.length}</span>
              )}
            </button>
            <button
              onClick={() => { setTab("channels"); handleSelectArtist(null); }}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider transition-colors ${
                tab === "channels"
                  ? "bg-surface-alt text-white"
                  : "bg-surface text-muted hover:text-white"
              }`}
              title="Browse synced playlists to explore + add songs to Liked"
            >
              Channels
            </button>
            <button
              onClick={() => { setSectionMode("mixart"); setTab("browse"); handleSelectArtist(null); setTamilMode(false); setIlaiyaraajaMode(false); }}
              className={`px-3 py-1 text-[10px] uppercase tracking-wider transition-colors ${
                sectionMode === "mixart"
                  ? "bg-red-600 text-accent-foreground"
                  : "bg-surface text-muted hover:text-white"
              }`}
              title="Spin a cover into a looping video"
            >
              Mix Art Creator
            </button>
          </div>
        </div>

        {/* Platform sources — external accounts synced into Pyaar Radio */}
        <div className="px-3 md:px-5 py-2 border-b border-border flex items-center gap-1 flex-wrap">
          <span className="text-[10px] uppercase tracking-wider text-faint mr-1.5">Sources</span>
          <button
            onClick={() => { setTab("nts"); handleSelectArtist(null); }}
            className={`px-3 py-1 text-[10px] uppercase tracking-wider font-bold transition-colors ${
              tab === "nts"
                ? "bg-accent text-accent-foreground"
                : "bg-surface text-muted hover:text-white"
            }`}
            title="Saved NTS hosts + episodes"
          >
            NTS
          </button>
          <button
            onClick={() => { setTab("sc"); handleSelectArtist(null); }}
            className={`px-3 py-1 text-[10px] uppercase tracking-wider font-bold transition-colors ${
              tab === "sc"
                ? "bg-[#ff5500] text-white"
                : "bg-surface text-muted hover:text-white"
            }`}
            title="Liked SoundCloud tracks + playlists"
          >
            SoundCloud
          </button>
        </div>

        {tab === "nts" ? (
          <NtsPanel onPlay={(t, list) => playInList(t, list, false, "NTS")} nowPlaying={nowPlaying} />
        ) : tab === "sc" ? (
          <ScPanel onPlay={(t, list) => playInList(t, list, false, "SoundCloud")} nowPlaying={nowPlaying} />
        ) : tab === "channels" ? (
          <ChannelsPanel onPlayChannel={playChannel} nowPlaying={nowPlaying} />
        ) : tab === "albums" ? (
          selectedAlbum ? (
            <div className="flex-1 overflow-hidden flex flex-col">
              <div className="px-5 py-2 border-b border-border bg-background flex items-center gap-3">
                <button
                  onClick={() => setSelectedAlbum(null)}
                  className="text-[10px] text-muted hover:text-white uppercase tracking-wider transition-colors shrink-0"
                >
                  ← Albums
                </button>
                <div className="flex-1 min-w-0">
                  <div className="text-xs text-white truncate">{selectedAlbum.title}</div>
                  <div className="text-[10px] text-muted truncate">
                    {selectedAlbum.artist}{selectedAlbum.year ? ` · ${selectedAlbum.year}` : ""} · {albumTracks.length}/{selectedAlbum.trackCount} tracks
                  </div>
                </div>
              </div>
              <LibraryTrackList
                title={selectedAlbum.title}
                subtitle={`${selectedAlbum.artist}${selectedAlbum.year ? ` · ${selectedAlbum.year}` : ""}`}
                tracks={albumTracks}
                onAddToSetlist={addToSetlist}
                onPlay={(t, shown) => playInList(t, shown, false, selectedAlbum.title)}
                onArtistClick={openArtistAlbums}
                onAlbumClick={openAlbumByName}
                nowPlaying={nowPlaying}
                sortOptions={["number", "track", "artist", "bpm", "dur"]}
                defaultSort="number"
                emptyMessage="No tracks loaded — try syncing the album"
              />
            </div>
          ) : albumsExpanded ? (
            <div className="flex-1 overflow-hidden flex flex-col">
              <div className="px-5 py-2 border-b border-border bg-background flex items-center gap-3">
                <button
                  onClick={() => setAlbumsExpanded(false)}
                  className="text-[10px] text-muted hover:text-white uppercase tracking-wider transition-colors shrink-0"
                >
                  ← Albums
                </button>
                <div className="flex-1 min-w-0 text-[10px] text-muted uppercase tracking-wider truncate">
                  {expandedTracks ? `${expandedTracks.length.toLocaleString()} songs` : "Loading songs…"} · {Math.min(filteredAlbums.length, ALBUMS_EXPAND_MAX).toLocaleString()} albums
                  {filteredAlbums.length > ALBUMS_EXPAND_MAX ? ` (first ${ALBUMS_EXPAND_MAX} of ${filteredAlbums.length.toLocaleString()}: narrow the filter for the rest)` : ""}
                </div>
                <button
                  onClick={shuffleAlbums}
                  disabled={!expandedTracks?.length}
                  className="px-3 py-1 text-[10px] uppercase tracking-wider bg-accent text-accent-foreground hover:bg-red-500 disabled:opacity-40 transition-colors shrink-0"
                  title="Play a random song; Next keeps shuffling inside these songs"
                >
                  ▶ Shuffle
                </button>
              </div>
              <LibraryTrackList
                title="All songs"
                subtitle={`${Math.min(filteredAlbums.length, ALBUMS_EXPAND_MAX).toLocaleString()} albums`}
                tracks={expandedTracks || []}
                onAddToSetlist={addToSetlist}
                onPlay={(t, shown) => playInList(t, shown, false, "Albums filter")}
                onArtistClick={openArtistAlbums}
                onAlbumClick={openAlbumByName}
                nowPlaying={nowPlaying}
                sortOptions={["album", "artist", "track", "bpm", "dur"]}
                defaultSort="album"
                emptyMessage={expandedTracks ? "No songs from these albums in the library yet" : "Loading songs…"}
              />
            </div>
          ) : (
            <div className="flex-1 overflow-hidden flex flex-col">
              <div className="px-5 py-2 border-b border-border bg-background flex items-center gap-3 flex-wrap">
                <div className="flex items-baseline gap-2 shrink-0">
                  <span className="text-sm font-medium text-white">Saved Albums</span>
                  <span className="text-[10px] text-muted uppercase tracking-wider">
                    {(albumsSearch || filters.ntsGenres.length > 0 || filters.ntsSubgenres.length > 0) ? `${filteredAlbums.length}/` : ""}{savedAlbums.length.toLocaleString()}
                  </span>
                </div>
                <input
                  type="text"
                  placeholder="SEARCH ALBUM / ARTIST..."
                  value={albumsSearch}
                  onChange={(e) => setAlbumsSearch(e.target.value)}
                  className="flex-1 min-w-[12rem] bg-surface border border-border-strong px-3 py-1.5 text-xs uppercase tracking-wider text-white placeholder-faint focus:outline-none focus:border-red-500 transition-colors"
                />
                <button
                  onClick={() => setAlbumsExpanded(true)}
                  disabled={filteredAlbums.length === 0}
                  className="px-3 py-1.5 text-[10px] uppercase tracking-wider bg-surface border border-border-strong text-secondary hover:text-white hover:border-muted disabled:opacity-40 transition-colors shrink-0"
                  title="Show every song from the albums listed below as one list"
                >
                  All songs
                </button>
                <button
                  onClick={shuffleAlbums}
                  disabled={filteredAlbums.length === 0}
                  className="px-3 py-1.5 text-[10px] uppercase tracking-wider bg-accent text-accent-foreground hover:bg-red-500 disabled:opacity-40 transition-colors shrink-0"
                  title="Shuffle the songs of the albums listed below"
                >
                  ▶ Shuffle
                </button>
                <div className="flex items-center gap-1 ml-auto">
                  <span className="text-[10px] text-muted uppercase tracking-wider mr-1">Sort</span>
                  <select
                    value={albumsSort}
                    onChange={(e) => setAlbumsSort(e.target.value as AlbumSort)}
                    className="bg-surface border border-border-strong text-xs text-white px-2 py-1 focus:outline-none focus:border-red-500"
                  >
                    <option value="recency">Recently Saved</option>
                    <option value="release">Latest Release</option>
                    <option value="artist">A-Z Artist</option>
                    <option value="title">A-Z Title</option>
                  </select>
                </div>
              </div>
              <div className="px-5 py-2.5 border-b border-border">
                <NtsGenreFilter
                  genres={filters.ntsGenres}
                  subgenres={filters.ntsSubgenres}
                  available={albumsNtsAvailable}
                  present={albumsNtsPresent}
                  onToggleGenre={(g) => setFilters((f) => ({ ...f, ntsGenres: f.ntsGenres.includes(g) ? f.ntsGenres.filter((x) => x !== g) : [...f.ntsGenres, g] }))}
                  onToggleSub={(s) => setFilters((f) => ({ ...f, ntsSubgenres: f.ntsSubgenres.includes(s) ? f.ntsSubgenres.filter((x) => x !== s) : [...f.ntsSubgenres, s] }))}
                />
              </div>
              <div ref={albumsScrollRef} className="flex-1 overflow-y-auto">
                {filteredAlbums.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-faint">
                    {(albumsSearch || filters.ntsGenres.length > 0 || filters.ntsSubgenres.length > 0) ? "No albums match filter" : "No saved albums"}
                  </div>
                ) : (
                  <div style={{ height: `${albumsVirtualizer.getTotalSize()}px`, position: "relative", width: "100%" }}>
                    {albumsVirtualizer.getVirtualItems().map((vr) => {
                      const album = filteredAlbums[vr.index];
                      if (!album) return null;
                      return (
                        <div
                          key={album.browseId}
                          data-index={vr.index}
                          ref={albumsVirtualizer.measureElement}
                          onClick={() => setSelectedAlbum(album)}
                          className="px-5 py-2.5 border-b border-border-subtle hover:bg-background flex items-center gap-3 cursor-pointer group absolute left-0 right-0 top-0"
                          style={{ transform: `translateY(${vr.start}px)` }}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-xs text-secondary group-hover:text-white transition-colors truncate">
                              {album.title}
                            </div>
                            <div className="text-[10px] text-muted truncate mt-0.5">
                              {album.artist}{album.year ? ` · ${album.year}` : ""}
                            </div>
                          </div>
                          <span className="text-[10px] text-muted tabular-nums shrink-0">
                            {album.trackCount} tr
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        ) : tab === "liked" ? (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-5 py-2.5 border-b border-border">
              <NtsGenreFilter
                genres={filters.ntsGenres}
                subgenres={filters.ntsSubgenres}
                available={likedNtsAvailable}
                present={LIKED_PRESENT}
                onToggleGenre={(g) => setFilters((f) => ({ ...f, ntsGenres: f.ntsGenres.includes(g) ? f.ntsGenres.filter((x) => x !== g) : [...f.ntsGenres, g] }))}
                onToggleSub={(s) => setFilters((f) => ({ ...f, ntsSubgenres: f.ntsSubgenres.includes(s) ? f.ntsSubgenres.filter((x) => x !== s) : [...f.ntsSubgenres, s] }))}
              />
            </div>
            <LibraryTrackList
              title="♥ Liked Songs"
              tracks={likedTracks}
              onAddToSetlist={addToSetlist}
              onPlay={(t, shown) => playInList(t, shown, false, "Liked")}
              onArtistClick={openArtistAlbums}
              onAlbumClick={openAlbumByName}
              nowPlaying={nowPlaying}
              sortOptions={["recency", "track", "artist", "album", "energy", "danceability", "valence", "bpm"]}
              defaultSort="recency"
              emptyMessage="No liked songs yet — like tracks in YT Music and they'll appear here after the next sync"
            />
          </div>
        ) : tab === "setlists" ? (
          <div className="flex-1 overflow-y-auto">
            {vaultManifest.length > 0 && (
              <>
                <div className="px-5 py-1.5 border-b border-border bg-background">
                  <span className="text-[10px] text-muted uppercase tracking-wider">
                    Saved ({vaultManifest.length})
                  </span>
                </div>
                {vaultManifest.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-5 py-2.5 border-b border-border-subtle hover:bg-background flex items-center gap-3 cursor-pointer group"
                    onClick={() => {
                      handleLoadVault(entry);
                      setTab("browse");
                    }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-red-600 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-secondary group-hover:text-white transition-colors truncate">
                        {entry.name}
                      </div>
                    </div>
                    <span className="text-[10px] text-muted tabular-nums">
                      {entry.trackCount} tracks
                    </span>
                  </div>
                ))}
              </>
            )}
            {browserSetlistsList.length > 0 && (
              <>
                <div className="px-5 py-1.5 border-b border-border bg-background">
                  <span className="text-[10px] text-muted uppercase tracking-wider">
                    Browser ({browserSetlistsList.length})
                  </span>
                </div>
                {browserSetlistsList.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-5 py-2.5 border-b border-border-subtle hover:bg-background flex items-center gap-3 cursor-pointer group"
                    onClick={() => {
                      handleLoadBrowser(entry.id);
                      setTab("browse");
                    }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-surface-strong shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-secondary group-hover:text-white transition-colors truncate">
                        {entry.name}
                      </div>
                    </div>
                    <span className="text-[10px] text-muted tabular-nums mr-1">
                      {entry.trackCount} tracks
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteBrowser(entry.id);
                      }}
                      className="text-faint hover:text-red-500 opacity-0 group-hover:opacity-100 transition-all text-xs"
                    >
                      &times;
                    </button>
                  </div>
                ))}
              </>
            )}
            {vaultManifest.length === 0 && browserSetlistsList.length === 0 && playlistIndex.length === 0 && (
              <div className="flex-1 flex items-center justify-center py-20">
                <p className="text-muted text-xs uppercase tracking-widest text-center px-8">
                  No saved setlists<br />Use Save to store a setlist
                </p>
              </div>
            )}
            {playlistIndex.length > 0 && (
              <PlaylistPicker
                playlists={playlistIndex}
                loading={playlistLoading}
                onSelect={handleLoadPlaylist}
                onLoadMultiple={handleShufflePlaylists}
              />
            )}
          </div>
        ) : (
          <>
            <FilterPanel
              filters={filters}
              onChange={setFilters}
              ntsAvailable={browseNtsAvailable}
              ntsPresent={BROWSE_PRESENT}
              artistCount={artists.length}
              hidden={!!selectedArtist}
              tamilMode={tamilMode}
              onTamilToggle={() => { setTamilMode((v) => !v); setIlaiyaraajaMode(false); setSectionMode("browse"); }}
              tamilSearch={tamilSearch}
              onTamilSearchChange={setTamilSearch}
              tamilBpmMin={tamilBpmMin}
              tamilBpmMax={tamilBpmMax}
              onTamilBpmChange={(min, max) => { setTamilBpmMin(min); setTamilBpmMax(max); }}
              tamilTrackCount={tamilTracks.length}
              sectionMode={sectionMode}
              onSectionToggle={(section) => {
                if (section === "browse") {
                  setSectionMode("browse");
                } else {
                  setSectionMode(section);
                  setTamilMode(false);
                  setSectionSearch("");
                  setSectionBpmMin(0);
                  setSectionBpmMax(300);
                  setSectionDesi("");
                }
              }}
              sectionSearch={sectionSearch}
              onSectionSearchChange={setSectionSearch}
              sectionBpmMin={sectionBpmMin}
              sectionBpmMax={sectionBpmMax}
              onSectionBpmChange={(min, max) => { setSectionBpmMin(min); setSectionBpmMax(max); }}
              sectionTrackCount={sectionTracks.length}
              sectionDesi={sectionDesi}
              onSectionDesiChange={setSectionDesi}
              ilaiyaraajaMode={ilaiyaraajaMode}
              onIlaiyaraajaToggle={() => {
                setIlaiyaraajaMode((v) => {
                  if (!v) { setTamilMode(true); setSectionMode("browse"); }
                  return !v;
                });
              }}
              onBackToTamil={() => { setIlaiyaraajaMode(false); setTamilMode(true); }}
              ilaiyaraajaSearch={ilaiyaraajaSearch}
              onIlaiyaraajaSearchChange={setIlaiyaraajaSearch}
              ilaiyaraajaTrackCount={ilaiyaraajaTracks.length}
            />

            {sectionMode === "mixart" ? (
              <MixArtCreator onBack={() => setSectionMode("browse")} />
            ) : loading ? (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse mx-auto mb-3" />
                  <p className="text-muted text-xs uppercase tracking-widest">Loading</p>
                </div>
              </div>
            ) : ilaiyaraajaMode ? (
              <SectionTrackList
                tracks={ilaiyaraajaTracks}
                label="Ilaiyaraaja"
                search={ilaiyaraajaSearch}
                onSearchChange={setIlaiyaraajaSearch}
                accentColor="red"
                nowPlaying={nowPlaying}
                onPlay={(track) => playInList(track, ilaiyaraajaTracks, false, "Ilaiyaraaja")}
                onAddToSetlist={addToSetlist}
                emptyMessage={ilaiyaraajaSearch ? "No results" : "No tracks loaded"}
              />
            ) : tamilMode ? (
              <SectionTrackList
                tracks={tamilTracks}
                label="Tamil"
                search={tamilSearch}
                onSearchChange={setTamilSearch}
                accentColor="amber"
                nowPlaying={nowPlaying}
                onPlay={(track) => playInList(track, tamilTracks, false, "Tamil")}
                onAddToSetlist={addToSetlist}
                emptyMessage={tamilSearch ? "No results" : "No Tamil tracks loaded"}
                onArtistClick={openArtistAlbums}
              />
            ) : sectionMode === "tv" ? (
              <div className="flex-1 flex flex-col min-h-0">
                {/* TV section header */}
                <div className="px-5 py-2 border-b border-border flex items-center gap-2">
                  <button
                    onClick={() => setSectionMode("browse")}
                    className="px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors bg-red-600 text-accent-foreground"
                  >
                    Pyaar.TV
                  </button>
                  <span className="text-[10px] text-muted uppercase tracking-wider cursor-pointer hover:text-white transition-colors" onClick={() => setSectionMode("browse")}>
                    &larr; back to all
                  </span>
                </div>
                {/* TV player + guide layout */}
                <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
                  {/* Player */}
                  <div className="md:flex-1 md:min-w-0">
                    <TvPlayer
                      ref={tvPlayerRef}
                      onEnded={tvHandleEnded}
                      onSkip={tvSkip}
                      channelName={tvCurrentChannel?.name}
                      videoTitle={tvVideoTitle}
                    />
                  </div>
                  {/* Guide */}
                  <div className="flex-1 md:flex-none md:w-[340px] md:border-l border-border overflow-y-auto">
                    <TvGuide
                      channels={tvChannels}
                      activeChannelId={tvCurrentChannel?.id ?? null}
                      onSelectChannel={tvTuneIn}
                    />
                  </div>
                </div>
              </div>
            ) : sectionMode === "ambient" ? (
              <div className="flex-1 min-h-0 flex flex-col">
              {sectionNtsPresent.size > 0 && (
                <div className="px-5 py-2.5 border-b border-border shrink-0">
                  <NtsGenreFilter
                    genres={filters.ntsGenres}
                    subgenres={filters.ntsSubgenres}
                    present={sectionNtsPresent}
                    available={sectionNtsAvailable}
                    onToggleGenre={(g) => setFilters((f) => ({ ...f, ntsGenres: f.ntsGenres.includes(g) ? f.ntsGenres.filter((x) => x !== g) : [...f.ntsGenres, g] }))}
                    onToggleSub={(s) => setFilters((f) => ({ ...f, ntsSubgenres: f.ntsSubgenres.includes(s) ? f.ntsSubgenres.filter((x) => x !== s) : [...f.ntsSubgenres, s] }))}
                  />
                </div>
              )}
              <SectionTrackList
                tracks={sectionTracks}
                label={"Ambient"}
                search={sectionSearch}
                onSearchChange={setSectionSearch}
                accentColor={"purple"}
                nowPlaying={nowPlaying}
                onPlay={(track) => playInList(track, sectionTracks, false, "Ambient")}
                onAddToSetlist={addToSetlist}
                emptyMessage={sectionSearch ? "No results" : `No ${sectionMode} tracks tagged yet`}
                showGenre
                onArtistClick={openArtistAlbums}
              />
              </div>
            ) : selectedArtist ? (
              <div className="flex-1 min-h-0 flex flex-col">
                {admin && (
                  <div className="px-5 pt-3 shrink-0">
                    <AdminArtistEditor artist={selectedArtist} onSaved={fetchArtists} />
                  </div>
                )}
                {artistNtsPresent.size > 0 && (
                  <div className="px-5 py-2.5 border-b border-border shrink-0">
                    <NtsGenreFilter
                      genres={filters.ntsGenres}
                      subgenres={filters.ntsSubgenres}
                      present={artistNtsPresent}
                      available={artistNtsAvailable}
                      onToggleGenre={(g) => setFilters((f) => ({ ...f, ntsGenres: f.ntsGenres.includes(g) ? f.ntsGenres.filter((x) => x !== g) : [...f.ntsGenres, g] }))}
                      onToggleSub={(s) => setFilters((f) => ({ ...f, ntsSubgenres: f.ntsSubgenres.includes(s) ? f.ntsSubgenres.filter((x) => x !== s) : [...f.ntsSubgenres, s] }))}
                    />
                  </div>
                )}
                <TrackList
                  artist={selectedArtist}
                  tracks={artistNtsTracks}
                  loading={tracksLoading}
                  onBack={() => { handleSelectArtist(null); if (prevSectionMode.current !== "browse") { setSectionMode(prevSectionMode.current); } }}
                  onAddToSetlist={addToSetlist}
                  onPlay={(track) => playInList(track, artistFilteredTracks && artistFilteredTracks.length < artistNtsTracks.length ? artistFilteredTracks : artistNtsTracks, true, selectedArtist.artist)}
                  nowPlaying={nowPlaying}
                  onFilteredTracksChange={setArtistFilteredTracks}
                />
              </div>
            ) : (
              <div ref={browseScrollRef} className="flex-1 overflow-y-auto min-h-0 flex flex-col">
                {/* Featured artists — visible only on cold start */}
                {!filtersActive && featuredArtists.length > 0 && (
                  <div className="border-b border-border">
                    <div className="px-5 py-1.5 border-b border-border bg-background flex items-center justify-between">
                      <span className="text-[10px] text-muted uppercase tracking-wider">
                        Discover
                      </span>
                      <button
                        onClick={() => {
                          const shuffled = [...allArtists].sort(() => Math.random() - 0.5);
                          setFeaturedArtists(shuffled.slice(0, 5));
                        }}
                        className="text-[10px] text-muted hover:text-white uppercase tracking-wider transition-colors"
                        title="Shuffle"
                      >
                        &#8635;
                      </button>
                    </div>
                    {featuredArtists.map((artist) => (
                      <button
                        key={artist.artist}
                        onClick={() => handleSelectArtist(artist)}
                        className="w-full text-left px-5 py-3 hover:bg-surface border-b border-border-subtle transition-colors group"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium group-hover:text-red-500 transition-colors">
                            {artist.artist}
                          </span>
                          {artist.desi === "Desi" && (
                            <span className="text-[10px] text-red-600 uppercase tracking-wider">
                              Desi
                            </span>
                          )}
                          <span className="text-[10px] text-muted ml-auto tabular-nums">
                            {artist.bpmHigh > 0 && <>{artist.bpmLow}&ndash;{artist.bpmHigh}</>}
                          </span>
                        </div>
                        <div className="flex gap-2 mt-0.5">
                          {artist.vibes.map((v) => (
                            <span key={v} className="text-[10px] text-muted">
                              {v}
                            </span>
                          ))}
                          <span className="text-[10px] text-muted">&middot;</span>
                          <span className="text-[10px] text-muted">{artist.samay}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {searchTracks.length > 0 && (
                  <>
                    <div className="px-5 py-1.5 border-b border-border bg-background">
                      <span className="text-[10px] text-muted uppercase tracking-wider">
                        Tracks ({searchTracks.length})
                      </span>
                    </div>
                    <div className="border-b border-border">
                      {searchTracks.slice(0, 15).map((track, i) => {
                        const isPlaying = nowPlaying && track.trackName === nowPlaying.trackName && track.artistNames === nowPlaying.artistNames;
                        return (
                        <div
                          key={`${track.trackName}-${i}`}
                          draggable
                          onDragStart={(e) => { e.dataTransfer.setData("application/x-track", JSON.stringify(track)); e.dataTransfer.effectAllowed = "copy"; }}
                          className={`px-3 md:px-5 py-1.5 border-b border-border-subtle flex items-center gap-2 md:gap-3 group cursor-pointer transition-colors ${
                            isPlaying ? "bg-surface-strong" : "hover:bg-surface"
                          }`}
                          onDoubleClick={() => addToSetlist(track)}
                        >
                          <button
                            onClick={() => playInList(track, searchTracks, true, "Search results")}
                            className="text-muted hover:text-white transition-colors text-[10px]"
                            title="Preview"
                          >
                            &#9654;
                          </button>
                          <div className="flex-1 min-w-0">
                            <div className={`text-xs truncate transition-colors ${
                              isPlaying ? "text-white font-semibold" : "text-secondary group-hover:text-white"
                            }`}>
                              {track.trackName}
                            </div>
                            <div className="text-[10px] text-muted truncate">
                              {track.artistNames.split(";")[0]}
                            </div>
                          </div>
                          <span className="text-[10px] text-muted tabular-nums font-mono">
                            {track.tempo > 0 ? Math.round(track.tempo) : "—"}
                          </span>
                          <span className="text-[10px] text-muted hidden sm:inline">
                            {track.duration || "—"}
                          </span>
                          <button
                            onClick={() => addToSetlist(track)}
                            className="text-muted hover:text-red-500 transition-colors text-sm font-bold"
                            title="Add to setlist"
                          >
                            +
                          </button>
                        </div>
                        );
                      })}
                    </div>
                  </>
                )}
                {artists.length > 0 && (
                  <>
                    <div className="px-5 py-1.5 border-b border-border bg-background flex items-center justify-between">
                      <span className="text-[10px] text-muted uppercase tracking-wider">
                        {browseView === "tracks"
                          ? `Tracks (${filteredTracksLoading ? "…" : filteredTracks.length})`
                          : searchTracks.length > 0
                            ? `Artists (${artists.length})`
                            : filtersActive
                              ? `${artists.length} Artists`
                              : "All Artists"
                        }
                      </span>
                      {filtersActive && !filters.search && (
                        <div className="flex gap-0.5">
                          <button
                            onClick={() => setBrowseView("artists")}
                            className={`px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors ${
                              browseView === "artists"
                                ? "bg-surface-strong text-white"
                                : "bg-surface text-muted hover:text-secondary"
                            }`}
                          >
                            Artists
                          </button>
                          <button
                            onClick={() => setBrowseView("tracks")}
                            className={`px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors ${
                              browseView === "tracks"
                                ? "bg-surface-strong text-white"
                                : "bg-surface text-muted hover:text-secondary"
                            }`}
                          >
                            Tracks
                          </button>
                        </div>
                      )}
                    </div>
                    {browseView === "tracks" && filtersActive && !filters.search ? (
                      <div className="flex-1">
                        {filteredTracksLoading ? (
                          <div className="flex items-center justify-center py-12">
                            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                          </div>
                        ) : filteredTracks.length === 0 ? (
                          <div className="flex items-center justify-center py-12">
                            <p className="text-muted text-xs uppercase tracking-widest">No tracks match</p>
                          </div>
                        ) : (
                          filteredTracks.map((track, i) => {
                            const isPlaying = nowPlaying && track.trackName === nowPlaying.trackName && track.artistNames === nowPlaying.artistNames;
                            return (
                              <div
                                key={`ft-${track.trackName}-${track.artistNames}-${i}`}
                                draggable
                                onDragStart={(e) => { e.dataTransfer.setData("application/x-track", JSON.stringify(track)); e.dataTransfer.effectAllowed = "copy"; }}
                                className={`px-3 md:px-5 py-1.5 border-b border-border-subtle flex items-center gap-2 md:gap-3 group cursor-pointer transition-colors ${
                                  isPlaying ? "bg-surface-strong" : "hover:bg-surface"
                                }`}
                                onDoubleClick={() => addToSetlist(track)}
                              >
                                <button
                                  onClick={() => playInList(track, filteredTracks, true, "Filtered tracks")}
                                  className="text-muted hover:text-white transition-colors text-[10px]"
                                  title="Play"
                                >
                                  &#9654;
                                </button>
                                <div className="flex-1 min-w-0">
                                  <div className={`text-xs truncate transition-colors ${
                                    isPlaying ? "text-white font-semibold" : "text-secondary group-hover:text-white"
                                  }`}>
                                    {track.trackName}
                                  </div>
                                  <div className="text-[10px] text-muted truncate">
                                    {track.artistNames.split(";")[0]}
                                  </div>
                                </div>
                                <span className="text-[10px] text-muted tabular-nums font-mono">
                                  {track.tempo > 0 ? Math.round(track.tempo) : "—"}
                                </span>
                                <span className="text-[10px] text-muted hidden sm:inline">
                                  {track.duration || "—"}
                                </span>
                                <button
                                  onClick={() => addToSetlist(track)}
                                  className="text-muted hover:text-red-500 transition-colors text-sm font-bold"
                                  title="Add to setlist"
                                >
                                  +
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    ) : (
                      <ArtistList artists={artists} onSelect={handleSelectArtist} scrollElementRef={browseScrollRef} />
                    )}
                  </>
                )}
                {searchTracks.length === 0 && artists.length === 0 && (
                  <div className="flex-1 flex items-center justify-center">
                    <p className="text-muted text-xs uppercase tracking-widest">No results</p>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Right: Setlist — desktop (hidden in TV mode) */}
      {!sidebarOpen && sectionMode !== "tv" && sectionMode !== "mixart" && (
        <button
          onClick={() => showSidebar(true)}
          title="Show sidebar"
          className="hidden md:flex w-7 shrink-0 flex-col items-center justify-start gap-2 pt-3 border-l border-border bg-background text-muted hover:text-white hover:bg-surface transition-colors"
        >
          <span className="text-xs">&#9664;</span>
          <span className="text-[10px] uppercase tracking-wider [writing-mode:vertical-rl]">Sidebar{setlist.length ? ` · ${setlist.length}` : ""}</span>
        </button>
      )}
      <div className={`${sectionMode === "tv" || sectionMode === "mixart" || !sidebarOpen ? "hidden" : "hidden md:flex"} w-[380px] shrink-0 flex-col bg-background`}>
        {/* Sidebar mode: single Set builder vs 3-crate sorting stack */}
        <div className="px-3 py-2 border-b border-border flex items-center gap-2 shrink-0">
          <button onClick={() => showSidebar(false)} title="Hide sidebar"
            className="text-[10px] uppercase tracking-wider text-muted hover:text-white transition-colors mr-auto">Sidebar &#9654;</button>
          <button onClick={() => setCrateMode(false)}
            className={`px-2.5 py-0.5 text-[10px] uppercase tracking-wider transition-colors ${!crateMode ? "bg-accent text-accent-foreground" : "bg-surface text-muted hover:text-white"}`}>Set</button>
          <button onClick={() => setCrateMode(true)}
            className={`px-2.5 py-0.5 text-[10px] uppercase tracking-wider transition-colors ${crateMode ? "bg-accent text-accent-foreground" : "bg-surface text-muted hover:text-white"}`}>3 Crates</button>
        </div>
        {crateMode ? (
          <div className="flex-1 flex flex-col gap-2 p-2 overflow-hidden min-h-0">
            {crates.map((c, i) => (
              <div key={i} className={`relative flex flex-col min-h-0 ${activeCrate === i ? "flex-[4]" : "flex-1"}`}>
                <Crate
                  name={c.name} tracks={c.tracks} active={activeCrate === i}
                  onActivate={() => setActiveCrate(i)}
                  onDropTrack={(t) => addToCrate(i, t)}
                  onRemove={(id) => removeFromCrate(i, id)}
                  onPlay={(t) => playFromCrate(t)}
                  onOpen={() => { setCratePickerQuery(""); setCratePickerSlot(cratePickerSlot === i ? null : i); }}
                  onNew={() => newCrate(i)}
                  onSave={() => saveCrate(i)}
                />
                {cratePickerSlot === i && (() => {
                  const q = cratePickerQuery.trim().toLowerCase();
                  const matches = Object.entries(savedSetlists.setlists)
                    .filter(([, s]) => !q || s.name.toLowerCase().includes(q));
                  return (
                  <div className="absolute inset-x-2 top-9 z-20 bg-surface border border-border-strong max-h-52 overflow-y-auto shadow-xl">
                    <div className="px-2 py-1 border-b border-border flex items-center gap-2 sticky top-0 bg-surface">
                      <span className="text-[10px] uppercase tracking-wider text-faint shrink-0">Load</span>
                      <input
                        autoFocus value={cratePickerQuery}
                        onChange={(e) => setCratePickerQuery(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        placeholder="search setlists…"
                        className="flex-1 min-w-0 bg-background border border-border-strong px-2 py-0.5 text-[10px] text-white placeholder-faint focus:outline-none focus:border-accent"
                      />
                      <button onClick={() => setCratePickerSlot(null)} className="text-faint hover:text-white shrink-0">✕</button>
                    </div>
                    {matches.length === 0 ? (
                      <div className="px-2 py-2 text-[10px] text-faint">{Object.keys(savedSetlists.setlists).length === 0 ? "No saved setlists yet" : "No matches"}</div>
                    ) : matches.map(([id, s]) => (
                      <button key={id} onClick={() => openCrateInto(i, id)}
                        className="w-full text-left px-2 py-1.5 text-xs text-secondary hover:bg-surface-alt flex justify-between gap-2">
                        <span className="truncate">{s.name}</span><span className="text-faint shrink-0">{s.tracks.length}</span>
                      </button>
                    ))}
                  </div>
                  );
                })()}
              </div>
            ))}
          </div>
        ) : (
        <SetlistPanel
          tracks={setlist}
          setlistName={setlistName}
          nowPlaying={nowPlaying}
          chapters={chapters}
          suggestions={chapterSuggestions}
          suggestingForChapter={suggestingForChapter}
          onRemove={removeFromSetlist}
          onReorder={reorderTrack}
          onClear={() => { setSetlist([]); setChapters([]); setChapterSuggestions([]); setSuggestingForChapter(null); }}
          onImport={() => setImportOpen(true)}
          onOpen={() => setTab("setlists")}
          onSave={handleSave}
          onNew={handleNew}
          onRename={handleRename}
          onAutoSort={handleAutoSort}
          onPlay={playFromSetlist}
          onChaptersChange={setChapters}
          onRequestSuggestions={handleRequestSuggestions}
          onAddSuggestion={handleAddSuggestion}
          onToggleSeed={handleToggleSeed}
        />
        )}
        {recentlyPlayed.length > 0 && (
          <div className="border-t border-border-strong shrink-0">
            <button
              onClick={() => setRecentExpanded((v) => !v)}
              className="w-full px-4 py-2 flex items-center justify-between bg-surface text-xs text-secondary uppercase tracking-wider hover:text-white transition-colors"
            >
              <span>Recently Played ({recentlyPlayed.length})</span>
              <span>{recentExpanded ? "−" : "+"}</span>
            </button>
            {recentExpanded && (
              <div className="max-h-48 overflow-y-auto">
                {recentlyPlayed.map((track, i) => (
                  <div
                    key={`recent-${track.trackName}-${i}`}
                    className="px-4 py-1 border-t border-border-subtle hover:bg-background flex items-center gap-2 group"
                  >
                    <button className="flex-1 min-w-0 text-left" title="Play" onClick={() => setNowPlaying(track)}>
                      <div className={`text-xs truncate group-hover:text-white transition-colors ${track === nowPlaying ? "text-red-400" : "text-secondary"}`}>
                        {track.trackName}
                      </div>
                      <div className="text-[10px] text-muted truncate">
                        {track.artistNames.split(";")[0]}
                      </div>
                    </button>
                    <span className="text-[10px] text-muted tabular-nums font-mono shrink-0">
                      {track.tempo > 0 ? Math.round(track.tempo) : ""}
                    </span>
                    <button
                      onClick={() => addToSetlist(track)}
                      className="text-muted hover:text-red-500 transition-colors text-sm font-bold shrink-0"
                      title="Add to setlist"
                    >
                      +
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mobile: setlist toggle button (hidden in TV mode) */}
      <button
        onClick={() => setMobileSetlistOpen(true)}
        className={`${sectionMode === "tv" || sectionMode === "mixart" ? "hidden" : "md:hidden"} fixed bottom-12 right-4 z-30 bg-red-600 hover:bg-red-500 text-white w-12 h-12 rounded-full flex items-center justify-center shadow-lg transition-colors`}
        style={{ bottom: nowPlaying ? "3.5rem" : "1rem" }}
      >
        <span className="text-lg font-bold">{setlist.length || "+"}</span>
      </button>

      {/* Mobile: setlist drawer */}
      {mobileSetlistOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex flex-col">
          <div className="flex-shrink-0 bg-background/80 h-16" onClick={() => setMobileSetlistOpen(false)} />
          <div className="flex-1 bg-background border-t border-border flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2 border-b border-border">
              <span className="text-[10px] text-muted uppercase tracking-wider">Setlist</span>
              <button
                onClick={() => setMobileSetlistOpen(false)}
                className="text-muted hover:text-white text-lg"
              >
                &times;
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <SetlistPanel
                tracks={setlist}
                setlistName={setlistName}
                nowPlaying={nowPlaying}
                chapters={chapters}
                suggestions={chapterSuggestions}
                suggestingForChapter={suggestingForChapter}
                onRemove={removeFromSetlist}
                onReorder={reorderTrack}
                onClear={() => { setSetlist([]); setChapters([]); setChapterSuggestions([]); setSuggestingForChapter(null); }}
                onImport={() => setImportOpen(true)}
                onOpen={() => { setTab("setlists"); setMobileSetlistOpen(false); }}
                onSave={handleSave}
                onNew={handleNew}
                onRename={handleRename}
                onAutoSort={handleAutoSort}
                onPlay={playFromSetlist}
                onChaptersChange={setChapters}
                onRequestSuggestions={handleRequestSuggestions}
                onAddSuggestion={handleAddSuggestion}
                onToggleSeed={handleToggleSeed}
              />
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div role="status" className="fixed left-1/2 -translate-x-1/2 bottom-24 z-50 px-4 py-2 bg-surface-strong border border-border-strong text-xs text-foreground shadow-lg">
          {toast}
        </div>
      )}

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={handleImport}
      />

      <YouTubePlayer
        ref={playerRef}
        track={nowPlaying}
        nextTrack={upNext}
        playingFrom={playingFrom}
        onClose={() => { setNowPlaying(null); setRadioMode(false); setSetlistMode(false); setChannelMode(false); setListMode(false); }}
        radioMode={radioMode || setlistMode}
        onToggleRadio={() => {
          if (setlistMode) { setSetlistMode(false); setRadioMode(true); }
          else setRadioMode((r) => !r);
        }}
        onEnded={handleAutoNext}
        onShuffle={advanceNext}
        onPrev={setlistMode || inChannel || inList || recentlyPlayed.length > 1 ? advancePrev : undefined}
        onAddToSetlist={addToSetlist}
        onArtistClick={openArtistAlbums}
      />
    </div>
  );
}
