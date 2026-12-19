"use client";

import { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef } from "react";
import type { Track, SetlistTrack } from "@/lib/types";
import { ensureYTAPI } from "@/lib/youtube-api";
import type { YTEvent, YTPlayer } from "@/lib/youtube-api";

export interface YouTubePlayerHandle {
  toggle: () => void;
}

interface SCWidget {
  bind: (event: string, cb: (data?: Record<string, number>) => void) => void;
  unbind: (event: string) => void;
  play: () => void;
  pause: () => void;
  seekTo: (ms: number) => void;
  setVolume: (vol: number) => void;
  getDuration: (cb: (ms: number) => void) => void;
  getPosition: (cb: (ms: number) => void) => void;
  isPaused: (cb: (paused: boolean) => void) => void;
}

interface SCWidgetAPI {
  (iframe: HTMLIFrameElement): SCWidget;
  Events: {
    PLAY: string;
    PAUSE: string;
    FINISH: string;
    PLAY_PROGRESS: string;
    READY: string;
  };
}

declare global {
  interface Window {
    SC: { Widget: SCWidgetAPI };
  }
}

interface Props {
  track: Track | null;
  /** What will probably play next. A YouTube song here is buffered ahead in the second player. */
  nextTrack?: Track | null;
  /** Where the current song came from (a list, channel, setlist, "Radio"); shown as "From …". */
  playingFrom?: string;
  onClose: () => void;
  radioMode?: boolean;
  onToggleRadio?: () => void;
  onEnded?: () => void;
  onShuffle?: () => void;
  onPrev?: () => void;
  onAddToSetlist?: (track: Track) => void;
  onArtistClick?: (artistName: string) => void;
}

let scApiLoaded = false;
let scApiReady = false;
const scReadyCallbacks: (() => void)[] = [];

function ensureSCAPI(cb: () => void) {
  if (scApiReady) {
    cb();
    return;
  }
  scReadyCallbacks.push(cb);
  if (!scApiLoaded) {
    scApiLoaded = true;
    const tag = document.createElement("script");
    tag.src = "https://w.soundcloud.com/player/api.js";
    tag.onload = () => {
      scApiReady = true;
      for (const fn of scReadyCallbacks) fn();
      scReadyCallbacks.length = 0;
    };
    document.head.appendChild(tag);
  }
}

// "track artist" → videoId or soundcloudId. YouTube answers are also kept in localStorage,
// so a song without a stored Video ID is searched for once per browser, not once per play.
const ytSearchCache = new Map<string, string>();
const scSearchCache = new Map<string, string>();
const YT_CACHE_KEY = "pyaar-yt-search";
let ytCacheLoaded = false;

function loadYtCache() {
  if (ytCacheLoaded) return;
  ytCacheLoaded = true;
  try {
    const saved = JSON.parse(localStorage.getItem(YT_CACHE_KEY) || "{}") as Record<string, string>;
    for (const [k, v] of Object.entries(saved)) ytSearchCache.set(k, v);
  } catch {}
}

function saveYtCache() {
  try {
    // newest 2,000 only, so the entry stays far below the localStorage quota
    localStorage.setItem(YT_CACHE_KEY, JSON.stringify(Object.fromEntries([...ytSearchCache].slice(-2000))));
  } catch {}
}

async function searchVideoId(trackName: string, artistName: string): Promise<string | null> {
  const artist = artistName.split(";")[0].trim();
  const q = `${trackName} ${artist}`;
  const cacheKey = q.toLowerCase();

  loadYtCache();
  if (ytSearchCache.has(cacheKey)) {
    return ytSearchCache.get(cacheKey)!;
  }

  try {
    const res = await fetch(`/api/search-yt?q=${encodeURIComponent(q)}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.videoId) {
      ytSearchCache.set(cacheKey, data.videoId);
      saveYtCache();
      return data.videoId;
    }
    return null;
  } catch {
    return null;
  }
}

async function searchSoundCloudId(trackName: string, artistName: string): Promise<string | null> {
  const artist = artistName.split(";")[0].trim();
  const q = `${trackName} ${artist}`;
  const cacheKey = q.toLowerCase();

  if (scSearchCache.has(cacheKey)) {
    return scSearchCache.get(cacheKey)!;
  }

  try {
    const res = await fetch(`/api/search-sc?q=${encodeURIComponent(q)}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.soundcloudId) {
      scSearchCache.set(cacheKey, data.soundcloudId);
      return data.soundcloudId;
    }
    return null;
  } catch {
    return null;
  }
}

const VOLUME_KEY = "pyaar-volume";

function getStoredVolume(): number {
  try {
    const v = localStorage.getItem(VOLUME_KEY);
    if (v !== null) return Number(v);
  } catch {}
  return 80;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function openYouTubeSearch(trackName: string, artistName: string) {
  const artist = artistName.split(";")[0].trim();
  const q = encodeURIComponent(`${trackName} ${artist}`);
  // Try YouTube app deep link first, fall back to web
  const appUrl = `youtube://www.youtube.com/results?search_query=${q}`;
  const webUrl = `https://www.youtube.com/results?search_query=${q}`;
  const w = window.open(appUrl, "_self");
  // If app URL didn't work (desktop or no app), open web after short delay
  setTimeout(() => {
    if (!w || w.closed) window.open(webUrl, "_blank");
  }, 500);
}

export const YouTubePlayer = forwardRef<YouTubePlayerHandle, Props>(function YouTubePlayer({ track, nextTrack, playingFrom, onClose, radioMode, onToggleRadio, onEnded, onShuffle, onPrev, onAddToSetlist, onArtistClick }, ref) {
  // Two YouTube players, both created when the page loads (so the first song does not wait
  // for YouTube's player script). One is playing; the other silently buffers `nextTrack`, and
  // the two swap roles when that song starts. `playerRef` is always the one that is playing.
  const playerRef = useRef<YTPlayer | null>(null);
  const playersRef = useRef<(YTPlayer | null)[]>([null, null]);
  const readyRef = useRef([false, false]);
  const activeIdxRef = useRef(0);
  const pendingVidRef = useRef<string | null>(null);                  // asked to play before the player was ready
  const preloadRef = useRef<{ vid: string; ready: boolean } | null>(null);   // what the standby player holds
  const containerRef = useRef<HTMLDivElement>(null);
  const containerRef2 = useRef<HTMLDivElement>(null);
  const playSeqRef = useRef(0);        // goes up with every song asked for; a slow search for an older one is dropped
  const failStreakRef = useRef(0);     // songs in a row that could not be played
  const scIframeRef = useRef<HTMLIFrameElement>(null);
  const scWidgetRef = useRef<SCWidget | null>(null);
  const activeSource = useRef<"youtube" | "soundcloud" | "bandcamp" | "mixcloud" | null>(null);
  const bcIframeRef = useRef<HTMLIFrameElement>(null);
  const mcIframeRef = useRef<HTMLIFrameElement>(null);
  const bcEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentVideoId = useRef<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState(false);
  const [volume, setVolume] = useState(80);
  const [isSC, setIsSC] = useState(false);
  const [isBC, setIsBC] = useState(false);
  // Bandcamp's embed cannot be started or watched from outside: it is shown in the bar and
  // the listener presses its play button. `bcWaiting` = shown but not pressed yet.
  const [bcVisible, setBcVisible] = useState(false);
  const [bcWaiting, setBcWaiting] = useState(false);
  const [mcVisible, setMcVisible] = useState(false);   // Mixcloud's player, shown for the same reason
  const bcStartRef = useRef<(() => void) | null>(null);
  const volumeInitRef = useRef(false);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  // ---- keep playing when the phone locks (best effort) ----
  // A phone pauses an embedded YouTube player when the page goes to the background.
  // Two things help: a silent looping <audio> keeps this page's audio session (and its
  // timers and lock-screen controls) alive, and a pause we didn't ask for while the
  // page is hidden is answered with playVideo(). Turn off with localStorage
  // "pyaar-bg-audio" = "0".
  const intendPauseRef = useRef(false);
  const keepAliveRef = useRef<HTMLAudioElement | null>(null);
  const keepAlive = useCallback((on: boolean) => {
    try {
      if (localStorage.getItem("pyaar-bg-audio") === "0") return;
      if (!keepAliveRef.current) {
        const n = 8000, b = new Uint8Array(44 + n), v = new DataView(b.buffer);   // 1 s of 8-bit silence
        const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
        w(0, "RIFF"); v.setUint32(4, 36 + n, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true);
        v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true);
        v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, "data"); v.setUint32(40, n, true); b.fill(128, 44);
        let s = ""; b.forEach((x) => { s += String.fromCharCode(x); });
        const a = new Audio("data:audio/wav;base64," + btoa(s));
        a.loop = true; a.setAttribute("playsinline", "");
        keepAliveRef.current = a;
      }
      if (on) keepAliveRef.current.play().catch(() => {});
      else keepAliveRef.current.pause();
    } catch {}
  }, []);
  const pauseYT = useCallback(() => {
    intendPauseRef.current = true;
    keepAlive(false);
    try { playerRef.current?.pauseVideo(); } catch {}
  }, [keepAlive]);
  const resumeYT = useCallback(() => {
    intendPauseRef.current = false;
    keepAlive(true);
    try { playerRef.current?.playVideo(); } catch {}
  }, [keepAlive]);

  useImperativeHandle(ref, () => ({
    toggle: () => {
      if (activeSource.current === "bandcamp") return; // Bandcamp iframes don't support programmatic play/pause
      if (activeSource.current === "soundcloud") {
        const w = scWidgetRef.current;
        if (!w) return;
        if (playing) w.pause();
        else w.play();
      } else {
        const p = playerRef.current;
        if (!p) return;
        if (playing) pauseYT();
        else resumeYT();
      }
    },
  }), [playing, pauseYT, resumeYT]);

  // Load stored volume on mount
  useEffect(() => {
    if (!volumeInitRef.current) {
      volumeInitRef.current = true;
      setVolume(getStoredVolume());
    }
  }, []);

  const handleVolumeChange = useCallback((newVolume: number) => {
    setVolume(newVolume);
    try { localStorage.setItem(VOLUME_KEY, String(newVolume)); } catch {}
    if (activeSource.current === "soundcloud") {
      try { scWidgetRef.current?.setVolume(newVolume / 100); } catch {}
    } else {
      try { playerRef.current?.setVolume(newVolume); } catch {}
    }
  }, []);

  const startTracking = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    // SC tracks time via PLAY_PROGRESS events — no polling needed
    if (activeSource.current === "soundcloud") return;
    intervalRef.current = setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      try {
        const t = p.getCurrentTime();
        const d = p.getDuration();
        setCurrentTime(t);
        if (d > 0) setDuration(d);
      } catch {}
    }, 500);
  }, []);

  const stopTracking = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const failedIdsRef = useRef<Set<string>>(new Set());
  const currentTrackRef = useRef<Track | null>(null);
  const playVideoIdRef = useRef<(vid: string) => void>(() => {});

  // A song that cannot be played (removed, blocked from embedding, not found anywhere) shows
  // "Not found" briefly and then moves on, the same as if it had ended, so radio, a setlist
  // or a channel does not stall on it. After 5 in a row it stops, in case the network is down.
  const skipUnplayable = useCallback((t: Track) => {
    setError("Not found");
    setPlaying(false);
    setSearching(false);
    failStreakRef.current += 1;
    if (failStreakRef.current > 5) return;
    setTimeout(() => {
      if (currentTrackRef.current === t) onEndedRef.current?.();
    }, 1200);
  }, []);

  const onError = useCallback(async (e: YTEvent) => {
    // Mark this video as failed so we don't retry it
    const failedId = currentVideoId.current;
    if (failedId) failedIdsRef.current.add(failedId);

    const t = currentTrackRef.current;
    if (!t) {
      setError("Playback failed");
      setPlaying(false);
      return;
    }

    // Try searching for an alternative video
    const vid = await searchVideoId(t.trackName, t.artistNames);
    if (currentTrackRef.current !== t) return;   // another song was picked while searching
    if (vid && !failedIdsRef.current.has(vid)) {
      playVideoIdRef.current(vid);
    } else {
      skipUnplayable(t);
    }
  }, [skipUnplayable]);

  const onStateChange = useCallback((e: YTEvent) => {
    const state = e.data;
    if (state === window.YT.PlayerState.PLAYING) failStreakRef.current = 0;
    setPlaying(
      state === window.YT.PlayerState.PLAYING ||
      state === window.YT.PlayerState.BUFFERING
    );
    if (state === window.YT.PlayerState.PLAYING) {
      startTracking();
      try { e.target.setVolume(getStoredVolume()); } catch {}
    } else if (state === window.YT.PlayerState.ENDED) {
      stopTracking();
      onEndedRef.current?.();
    } else if (state === window.YT.PlayerState.PAUSED) {
      stopTracking();
      // paused by the phone (screen locked / tab hidden), not by us: ask it to carry on
      if (!intendPauseRef.current && document.visibilityState === "hidden") {
        const p = e.target;
        [0, 400, 1500].forEach((d) => setTimeout(() => {
          if (!intendPauseRef.current && document.visibilityState === "hidden") { try { p.playVideo(); } catch {} }
        }, d));
      }
    }
  }, [startTracking, stopTracking]);

  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const playVideoId = useCallback((vid: string) => {
    intendPauseRef.current = false;
    keepAlive(true);
    const idx = activeIdxRef.current;
    const active = readyRef.current[idx] ? playersRef.current[idx] : null;
    // Same video: just resume
    if (vid === currentVideoId.current && active) {
      active.playVideo();
      return;
    }

    currentVideoId.current = vid;
    setCurrentTime(0);
    setDuration(0);
    setPlaying(true);
    setError(null);
    setIsSC(false);
    setIsBC(false);

    // Already buffered in the standby player: swap the two and start it
    const pre = preloadRef.current;
    const standby = playersRef.current[1 - idx];
    if (pre && pre.vid === vid && standby) {
      preloadRef.current = null;
      activeIdxRef.current = 1 - idx;
      playerRef.current = standby;
      try { active?.stopVideo(); } catch {}
      try { standby.unMute(); standby.setVolume(getStoredVolume()); standby.playVideo(); } catch {}
      return;
    }

    if (active) {
      try { active.unMute(); } catch {}
      active.loadVideoById(vid);
    } else {
      pendingVidRef.current = vid;   // players still starting up: onReady plays it
    }
  }, [keepAlive]);

  // Create both players as soon as the page is up
  useEffect(() => {
    ensureYTAPI(() => {
      [containerRef.current, containerRef2.current].forEach((el, i) => {
        if (!el || playersRef.current[i]) return;
        const isActive = () => i === activeIdxRef.current;
        playersRef.current[i] = new window.YT.Player(el, {
          height: "36",
          width: "48",
          playerVars: {
            controls: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (e) => {
              readyRef.current[i] = true;
              if (!isActive()) return;
              playerRef.current = e.target;
              const vid = pendingVidRef.current;
              pendingVidRef.current = null;
              if (vid) e.target.loadVideoById(vid);
            },
            onStateChange: (e) => {
              if (isActive()) { onStateChangeRef.current(e); return; }
              // standby: once the buffered song starts (muted), hold it at the beginning
              const pre = preloadRef.current;
              if (pre && !pre.ready && e.data === window.YT.PlayerState.PLAYING) {
                pre.ready = true;
                try { e.target.pauseVideo(); e.target.seekTo(0, true); } catch {}
              }
            },
            onError: (e) => {
              if (isActive()) onErrorRef.current(e);
              else preloadRef.current = null;   // could not buffer it: it will load the normal way
            },
          },
        });
      });
    });
  }, []);

  // Buffer the next song in the standby player. Turn off with localStorage "pyaar-preload" = "0".
  const nextVid = nextTrack?.videoId || "";
  useEffect(() => {
    if (!nextVid || nextVid === currentVideoId.current || preloadRef.current?.vid === nextVid) return;
    try { if (localStorage.getItem("pyaar-preload") === "0") return; } catch {}
    const i = 1 - activeIdxRef.current;
    const standby = readyRef.current[i] ? playersRef.current[i] : null;
    if (!standby) return;
    preloadRef.current = { vid: nextVid, ready: false };
    try { standby.mute(); standby.loadVideoById(nextVid); } catch { preloadRef.current = null; }
  }, [nextVid]);

  playVideoIdRef.current = playVideoId;

  const stopSoundCloud = useCallback(() => {
    try { scWidgetRef.current?.pause(); } catch {}
    if (scIframeRef.current) scIframeRef.current.src = "";
    scWidgetRef.current = null;
  }, []);

  const stopBandcamp = useCallback(() => {
    if (bcEndTimerRef.current) {
      clearTimeout(bcEndTimerRef.current);
      bcEndTimerRef.current = null;
    }
    if (bcIframeRef.current) bcIframeRef.current.src = "";
    bcStartRef.current = null;
    setBcVisible(false);
    setBcWaiting(false);
  }, []);

  // A click inside the Bandcamp iframe is invisible to this page, but it moves focus into
  // the iframe, which fires a blur here. That is the "play was pressed" signal.
  useEffect(() => {
    const onBlur = () => setTimeout(() => {
      if (document.activeElement === bcIframeRef.current) bcStartRef.current?.();
    }, 0);
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  const stopMixcloud = useCallback(() => {
    if (mcIframeRef.current) mcIframeRef.current.src = "";
    setMcVisible(false);
  }, []);

  // NTS episodes hosted on Mixcloud. Mimics NTS itself, which embeds the
  // Mixcloud widget. Like Bandcamp, it's an embed iframe with no programmatic
  // play/pause/seek. `feedKey` is the Mixcloud path, e.g. /NTSRadio/vayda-.../.
  const playMixcloud = useCallback((feedKey: string) => {
    try { pauseYT(); } catch {}
    try { scWidgetRef.current?.pause(); } catch {}
    if (scIframeRef.current) scIframeRef.current.src = "";
    scWidgetRef.current = null;
    stopBandcamp();
    activeSource.current = "mixcloud";
    currentVideoId.current = null;
    setCurrentTime(0);
    setDuration(0);
    setPlaying(true);
    setError(null);
    setIsSC(false);
    setIsBC(true); // reuse BC's "external widget" UI treatment (no scrub/progress)
    if (mcIframeRef.current) {
      const feed = encodeURIComponent(feedKey);
      mcIframeRef.current.src = `https://www.mixcloud.com/widget/iframe/?feed=${feed}&hide_cover=1&mini=1&autoplay=1`;
      setMcVisible(true);
    }
  }, []);

  const playBandcamp = useCallback((bcId: string, durationStr?: string) => {
    // Pause YouTube + SoundCloud + Mixcloud if active
    try { pauseYT(); } catch {}
    try { scWidgetRef.current?.pause(); } catch {}
    if (scIframeRef.current) scIframeRef.current.src = "";
    scWidgetRef.current = null;
    stopMixcloud();

    activeSource.current = "bandcamp";
    currentVideoId.current = null;
    setCurrentTime(0);
    setPlaying(false);
    setError(null);
    setIsSC(false);
    setIsBC(true);
    setBcVisible(true);
    setBcWaiting(true);

    // Parse duration for ended detection
    let durationSec = 0;
    if (durationStr) {
      const parts = durationStr.split(":").map(Number);
      if (parts.length === 2) durationSec = parts[0] * 60 + parts[1];
      else if (parts.length === 3) durationSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    setDuration(durationSec);

    if (bcIframeRef.current) {
      bcIframeRef.current.src = `https://bandcamp.com/EmbeddedPlayer/track=${bcId}/size=small/bgcol=000000/linkcol=e32636/transparent=true/`;
    }
    // take focus back from a previous Bandcamp song, so the next press fires blur again
    try { window.focus(); } catch {}

    stopTracking();
    if (bcEndTimerRef.current) clearTimeout(bcEndTimerRef.current);
    const t = currentTrackRef.current;
    // Play not pressed within 30 s: move on, so radio / a channel does not sit silent
    bcEndTimerRef.current = setTimeout(() => {
      if (currentTrackRef.current === t) onEndedRef.current?.();
    }, 30000);

    // Runs when play is pressed inside the embed: from here the song is timed by its
    // known length (the embed reports nothing), for the progress bar and the auto-advance.
    bcStartRef.current = () => {
      bcStartRef.current = null;
      setBcWaiting(false);
      setPlaying(true);
      failStreakRef.current = 0;
      if (bcEndTimerRef.current) clearTimeout(bcEndTimerRef.current);
      bcEndTimerRef.current = null;
      if (durationSec <= 0) return;
      bcEndTimerRef.current = setTimeout(() => {
        if (currentTrackRef.current === t) onEndedRef.current?.();
      }, durationSec * 1000);
      const startTime = Date.now();
      intervalRef.current = setInterval(() => {
        const elapsed = (Date.now() - startTime) / 1000;
        setCurrentTime(Math.min(elapsed, durationSec));
      }, 500);
    };
  }, [stopTracking, pauseYT, stopMixcloud]);

  const playSoundCloud = useCallback((scIdOrUrl: string) => {
    // Pause YouTube + Bandcamp if active
    try { pauseYT(); } catch {}
    stopBandcamp();
    stopMixcloud();
    activeSource.current = "soundcloud";
    currentVideoId.current = null;
    setCurrentTime(0);
    setDuration(0);
    setPlaying(true);
    setError(null);
    setIsSC(true);
    setIsBC(false);

    ensureSCAPI(() => {
      if (!scIframeRef.current) return;
      // Accept either a numeric SC track id or a full soundcloud.com permalink
      // (NTS episodes give permalinks). The widget resolves either.
      const inner = /^https?:/.test(scIdOrUrl) ? scIdOrUrl : `https://api.soundcloud.com/tracks/${scIdOrUrl}`;
      const url = `https://w.soundcloud.com/player/?url=${encodeURIComponent(inner)}&auto_play=true&show_artwork=false&color=ff0000`;
      scIframeRef.current.src = url;

      const widget = window.SC.Widget(scIframeRef.current);
      scWidgetRef.current = widget;

      widget.bind(window.SC.Widget.Events.READY, () => {
        widget.setVolume(getStoredVolume() / 100);
        widget.getDuration((ms) => setDuration(ms / 1000));
      });
      widget.bind(window.SC.Widget.Events.PLAY, () => setPlaying(true));
      widget.bind(window.SC.Widget.Events.PAUSE, () => setPlaying(false));
      widget.bind(window.SC.Widget.Events.FINISH, () => {
        stopTracking();
        onEndedRef.current?.();
      });
      widget.bind(window.SC.Widget.Events.PLAY_PROGRESS, (data) => {
        if (data?.currentPosition != null) {
          setCurrentTime(data.currentPosition / 1000);
        }
      });
    });

    startTracking();
  }, [startTracking, stopTracking]);

  const playTrack = useCallback(async (t: Track) => {
    const seq = ++playSeqRef.current;
    setError(null);
    currentTrackRef.current = t;
    failedIdsRef.current.clear();

    // 1. Track has a videoId → YouTube
    if (t.videoId) {
      stopSoundCloud();
      stopBandcamp();
      stopMixcloud();
      activeSource.current = "youtube";
      playVideoId(t.videoId);
      return;
    }

    // 1b. NTS episode → play the exact source NTS uses (no YouTube search).
    if (t.mixcloudKey) {
      setSearching(false);
      stopSoundCloud();
      playMixcloud(t.mixcloudKey);
      return;
    }
    if (t.soundcloudUrl) {
      setSearching(false);
      playSoundCloud(t.soundcloudUrl);
      return;
    }

    // 1c. Known SoundCloud ID → play it directly, before any YouTube search: these
    // are songs matched to a specific SoundCloud upload because they aren't on
    // YouTube Music, so a search would only find a lookalike.
    if (t.soundcloudId) {
      setSearching(false);
      stopBandcamp();
      stopMixcloud();
      playSoundCloud(t.soundcloudId);
      return;
    }

    // 1d. Known Bandcamp ID → Bandcamp's own player, before any YouTube search, for the same
    // reason: these are Bandcamp releases with no matched YouTube Music upload.
    if (t.bandcampId) {
      setSearching(false);
      stopSoundCloud();
      playBandcamp(t.bandcampId, t.duration);
      return;
    }

    // 2. Search YouTube
    setSearching(true);
    const vid = await searchVideoId(t.trackName, t.artistNames);
    if (seq !== playSeqRef.current) return;   // a newer song was picked while this search ran

    if (vid) {
      setSearching(false);
      stopSoundCloud();
      stopBandcamp();
      activeSource.current = "youtube";
      playVideoId(vid);
      return;
    }

    // 4. Search SoundCloud as final fallback
    const scId = await searchSoundCloudId(t.trackName, t.artistNames);
    if (seq !== playSeqRef.current) return;
    setSearching(false);

    if (scId) {
      playSoundCloud(scId);
    } else {
      skipUnplayable(t);
    }
  }, [skipUnplayable, playVideoId, playSoundCloud, stopSoundCloud, playBandcamp, stopBandcamp, playMixcloud, stopMixcloud]);

  useEffect(() => {
    if (!track) return;
    playTrack(track);
  }, [track, playTrack]);

  useEffect(() => {
    return () => {
      stopTracking();
      for (const p of playersRef.current) { try { p?.destroy(); } catch {} }
      playersRef.current = [null, null];
      readyRef.current = [false, false];
      playerRef.current = null;
      stopSoundCloud();
      stopBandcamp();
      stopMixcloud();
    };
  }, [stopTracking, stopSoundCloud, stopBandcamp, stopMixcloud]);

  const handleClose = () => {
    stopTracking();
    pauseYT();
    stopSoundCloud();
    stopBandcamp();
    stopMixcloud();
    activeSource.current = null;
    currentVideoId.current = null;
    setError(null);
    setSearching(false);
    onClose();
  };

  const sources = (track as SetlistTrack | null)?.sources;
  const sourceLabel = sources && sources.length > 0 ? sources.map((s) => s.title).join(" · ") : null;

  const handlePlayPause = () => {
    if (activeSource.current === "bandcamp" || activeSource.current === "mixcloud") return; // external widget iframes: no programmatic play/pause
    if (activeSource.current === "soundcloud") {
      const w = scWidgetRef.current;
      if (!w) return;
      if (playing) w.pause();
      else w.play();
    } else {
      const p = playerRef.current;
      if (!p) return;
      if (playing) pauseYT();
      else resumeYT();
    }
  };

  const calcSeekTime = (clientX: number): number | null => {
    const d = durationRef.current;
    if (d <= 0 || !progressBarRef.current) return null;
    const rect = progressBarRef.current.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return fraction * d;
  };

  const commitSeek = (seekTime: number) => {
    if (activeSource.current === "soundcloud") {
      scWidgetRef.current?.seekTo(seekTime * 1000);
    } else {
      playerRef.current?.seekTo(seekTime, true);
    }
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (scrubbing) return; // handled by mouseup
    const t = calcSeekTime(e.clientX);
    if (t != null) { setCurrentTime(t); commitSeek(t); }
  };

  // Mouse drag scrubbing
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (durationRef.current <= 0) return;
    setScrubbing(true);
    const t = calcSeekTime(e.clientX);
    if (t != null) setCurrentTime(t);

    const onMove = (ev: MouseEvent) => {
      const t = calcSeekTime(ev.clientX);
      if (t != null) setCurrentTime(t);
    };
    const onUp = (ev: MouseEvent) => {
      setScrubbing(false);
      const t = calcSeekTime(ev.clientX);
      if (t != null) { setCurrentTime(t); commitSeek(t); }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Touch drag scrubbing
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (durationRef.current <= 0) return;
    setScrubbing(true);
    const t = calcSeekTime(e.touches[0].clientX);
    if (t != null) setCurrentTime(t);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = calcSeekTime(e.touches[0].clientX);
    if (t != null) setCurrentTime(t);
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    setScrubbing(false);
    const t = calcSeekTime(e.changedTouches[0].clientX);
    if (t != null) { setCurrentTime(t); commitSeek(t); }
  };

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  // ---- lock screen / headset controls: play, pause, seek, and the progress position ----
  // (title, cover, next and previous are set by the page, which knows the queue)
  const sessionRef = useRef({ handlePlayPause, commitSeek, playing });
  sessionRef.current = { handlePlayPause, commitSeek, playing };
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler) => { try { ms.setActionHandler(action, fn); } catch {} };
    set("play", () => { if (!sessionRef.current.playing) sessionRef.current.handlePlayPause(); });
    set("pause", () => { if (sessionRef.current.playing) sessionRef.current.handlePlayPause(); });
    set("seekto", (d) => {
      if (d.seekTime == null) return;
      setCurrentTime(d.seekTime);
      sessionRef.current.commitSeek(d.seekTime);
    });
  }, []);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !track) return;
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    if (duration > 0 && !isBC) {
      try {
        navigator.mediaSession.setPositionState({ duration, position: Math.min(Math.max(currentTime, 0), duration), playbackRate: 1 });
      } catch {}
    }
  }, [track, playing, duration, currentTime, isBC]);

  return (
    <>
      {/* Hidden players. Always mounted, with or without a song, so both YouTube players exist
          before the first click and survive the bar opening and closing. */}
      <div className="fixed bottom-0 left-0 w-12 h-10 overflow-hidden opacity-0 pointer-events-none" aria-hidden="true">
        {/* The two YouTube players (the API swaps each inner div for an iframe) */}
        <div className="absolute inset-0"><div ref={containerRef} className="w-full h-full" /></div>
        <div className="absolute inset-0"><div ref={containerRef2} className="w-full h-full" /></div>
        {/* SoundCloud widget */}
        <iframe ref={scIframeRef} id="sc-widget" src="" className="absolute inset-0 w-full h-full" allow="autoplay" />
      </div>

      {track && (
    <div className="fixed bottom-0 left-0 right-0 bg-surface border-t border-border-strong z-40 shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.5)]">
      {/* Progress bar — taller touch target on mobile, draggable */}
      <div
        ref={progressBarRef}
        className={`h-3 md:h-1.5 bg-surface cursor-pointer group ${scrubbing ? "h-4 md:h-2" : ""}`}
        onClick={handleSeek}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <div
          className={`h-full relative ${scrubbing ? "" : "transition-colors"} ${isBC ? "bg-teal-500 group-hover:bg-teal-400" : isSC ? "bg-orange-500 group-hover:bg-orange-400" : "bg-red-600 group-hover:bg-red-500"}`}
          style={{ width: `${progress}%` }}
        >
          <div className={`absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white transition-opacity ${scrubbing ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`} />
        </div>
      </div>

      {/* Bandcamp's own player, visible while a Bandcamp song is up: it has to be started
          by hand (the embed has no autoplay and cannot be controlled from this page). */}
      <div className={bcVisible ? "px-3 md:px-5 pt-1.5" : "hidden"}>
        {bcWaiting && (
          <div className="text-[10px] text-teal-400 uppercase tracking-wider pb-1">Bandcamp only: press play here</div>
        )}
        <iframe ref={bcIframeRef} src="" title="Bandcamp player" className="w-full h-[42px] border-0" allow="autoplay" />
      </div>

      {/* Mixcloud's own player (NTS episodes hosted there), visible for the same reason as
          Bandcamp's: this page cannot pause or seek it, so its controls must be reachable.
          It uses EME, so it needs encrypted-media delegated. */}
      <div className={mcVisible ? "px-3 md:px-5 pt-1.5" : "hidden"}>
        <iframe ref={mcIframeRef} src="" title="Mixcloud player" className="w-full h-[60px] border-0" allow="autoplay; encrypted-media" />
      </div>

      {/* === Desktop: single row === */}
      <div className="hidden md:flex items-center px-5 py-2 gap-3.5">
        {/* Album art — YT thumbnail works for both audio-only YT Music tracks
            (which use the cover as thumbnail) and music videos. */}
        <div className="w-11 h-11 shrink-0 overflow-hidden bg-surface-alt">
          {track.videoId && (
            <img
              src={`https://i.ytimg.com/vi/${track.videoId}/mqdefault.jpg`}
              alt=""
              className="w-full h-full object-cover"
              onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
            />
          )}
        </div>
        {onPrev && (
          <button onClick={onPrev} className="text-muted hover:text-white transition-colors text-[10px] shrink-0" title="Previous">
            &#9664;&#9664;
          </button>
        )}
        {searching ? (
          <div className="w-4 flex justify-center shrink-0">
            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
          </div>
        ) : error ? (
          <button
            onClick={() => openYouTubeSearch(track.trackName, track.artistNames)}
            className="text-[10px] text-red-500 hover:text-red-400 uppercase tracking-wider shrink-0 underline"
            title="Search in YouTube app"
          >
            Open YT
          </button>
        ) : (
          <button
            onClick={handlePlayPause}
            disabled={isBC}
            title={isBC ? "This song plays in the Bandcamp / Mixcloud player above: pause it there" : undefined}
            className="text-white hover:text-red-500 transition-colors text-sm w-5 text-center shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            {playing ? "\u275A\u275A" : "\u25B6"}
          </button>
        )}
        {onShuffle && (
          <button onClick={onShuffle} className="text-muted hover:text-white transition-colors text-[10px] shrink-0" title="Next">
            &#9654;&#9654;
          </button>
        )}
        <span className="text-[10px] text-muted tabular-nums font-mono w-[70px] shrink-0">
          {formatTime(currentTime)} / {duration > 0 ? formatTime(duration) : "—:——"}
        </span>
        <input
          type="range"
          min={0}
          max={100}
          value={volume}
          onChange={(e) => handleVolumeChange(Number(e.target.value))}
          className="w-16 h-1 accent-red-600 shrink-0 cursor-pointer"
          title={`Volume: ${volume}%`}
        />
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="text-sm font-medium text-foreground truncate">{track.trackName}</span>
          <span className="text-[10px] text-muted">&mdash;</span>
          {onArtistClick ? (
            <button onClick={() => onArtistClick(track.artistNames.split(";")[0].trim())} className="text-[10px] text-muted hover:text-white transition-colors truncate">
              {track.artistNames.split(";")[0]}
            </button>
          ) : (
            <span className="text-[10px] text-muted truncate">{track.artistNames.split(";")[0]}</span>
          )}
          {isSC && <span className="text-[10px] text-orange-500 uppercase tracking-wider shrink-0">SC</span>}
          {isBC && <span className="text-[10px] text-teal-500 uppercase tracking-wider shrink-0">BC</span>}
          {sourceLabel && <span className="text-[10px] text-red-400/70 truncate shrink min-w-0" title={sourceLabel}>{sourceLabel}</span>}
        </div>
        {/* Where this song came from, and what Next will play */}
        {(playingFrom || nextTrack) && (
          <div className="hidden lg:block max-w-[34%] min-w-0 text-right leading-tight shrink">
            {playingFrom && <div className="text-[10px] uppercase tracking-wider text-muted truncate">From <span className="text-foreground">{playingFrom}</span></div>}
            {nextTrack && <div className="text-[10px] text-muted truncate" title="Up next">Next: <span className="text-secondary">{nextTrack.trackName}</span> · {nextTrack.artistNames.split(";")[0]}</div>}
          </div>
        )}
        {onAddToSetlist && track && (
          <button
            onClick={() => { onAddToSetlist(track); setJustAdded(true); setTimeout(() => setJustAdded(false), 1000); }}
            className="text-muted hover:text-red-500 transition-colors text-sm font-bold shrink-0"
            title="Add to setlist"
          >
            {justAdded ? "\u2713" : "+"}
          </button>
        )}
        {onToggleRadio && (
          <button
            onClick={onToggleRadio}
            className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 transition-colors shrink-0 ${
              radioMode ? "bg-red-600 text-accent-foreground" : "text-muted hover:text-white"
            }`}
          >
            Radio
          </button>
        )}
        <button onClick={handleClose} className="text-muted hover:text-white transition-colors text-xs shrink-0">&times;</button>
      </div>

      {/* === Mobile: album art prominent at top, then info, then controls === */}
      <div className="md:hidden">
        {/* Row 1: prominent album art (centered square — large enough to be the focal
            point, small enough to leave 60%+ of the viewport for content) */}
        {track.videoId && (
          <div className="flex justify-center px-3 pt-2 pb-1">
            <div className="w-24 h-24 overflow-hidden rounded-md bg-surface shadow-lg">
              <img
                src={`https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`}
                alt=""
                className="w-full h-full object-cover"
                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
              />
            </div>
          </div>
        )}
        {/* Row 2: track info — centered under the art */}
        <div className="px-3 pt-1 pb-1 text-center">
          <div className="text-sm text-secondary truncate">{track.trackName}</div>
          <div className="text-xs text-muted truncate flex items-center justify-center gap-1">
            {onArtistClick ? (
              <button onClick={() => onArtistClick(track.artistNames.split(";")[0].trim())} className="hover:text-white transition-colors">
                {track.artistNames.split(";")[0]}
              </button>
            ) : (
              track.artistNames.split(";")[0]
            )}
            {isSC && <span className="text-[10px] text-orange-500 uppercase tracking-wider">SC</span>}
            {isBC && <span className="text-[10px] text-teal-500 uppercase tracking-wider">BC</span>}
          </div>
          {sourceLabel && <div className="text-[10px] text-red-400/70 truncate mt-0.5" title={sourceLabel}>{sourceLabel}</div>}
          {(playingFrom || nextTrack) && (
            <div className="text-[10px] text-muted truncate mt-0.5">
              {playingFrom && <>From <span className="text-foreground">{playingFrom}</span></>}
              {playingFrom && nextTrack && " · "}
              {nextTrack && <>Next: <span className="text-secondary">{nextTrack.trackName}</span></>}
            </div>
          )}
        </div>

        {/* Row 2: controls */}
        <div className="flex items-center justify-between px-3 pb-2 pt-1">
          {/* Left: prev + play/pause + next */}
          <div className="flex items-center gap-1">
            {onPrev && (
              <button
                onClick={onPrev}
                className="text-muted hover:text-white transition-colors text-sm w-11 h-11 flex items-center justify-center"
                title="Previous"
              >
                &#9664;&#9664;
              </button>
            )}
            {searching ? (
              <div className="w-11 h-11 flex items-center justify-center">
                <div className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse" />
              </div>
            ) : error ? (
              <button
                onClick={() => openYouTubeSearch(track.trackName, track.artistNames)}
                className="text-xs text-red-500 hover:text-red-400 uppercase tracking-wider underline h-11 flex items-center px-2"
              >
                Open YT
              </button>
            ) : (
              <button
                onClick={handlePlayPause}
                disabled={isBC}
                title={isBC ? "This song plays in the Bandcamp / Mixcloud player above: pause it there" : undefined}
                className="text-white hover:text-red-500 transition-colors text-lg w-11 h-11 flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed"
              >
                {playing ? "\u275A\u275A" : "\u25B6"}
              </button>
            )}
            {onShuffle && (
              <button
                onClick={onShuffle}
                className="text-muted hover:text-white transition-colors text-sm w-11 h-11 flex items-center justify-center"
                title="Next"
              >
                &#9654;&#9654;
              </button>
            )}
          </div>

          {/* Center: radio */}
          {onToggleRadio && (
            <button
              onClick={onToggleRadio}
              className={`text-xs uppercase tracking-wider px-4 py-2 transition-colors rounded-sm ${
                radioMode ? "bg-red-600 text-accent-foreground" : "bg-surface text-muted hover:text-white"
              }`}
            >
              Radio
            </button>
          )}

          {/* Right: add + close */}
          <div className="flex items-center gap-1">
            {onAddToSetlist && track && (
              <button
                onClick={() => { onAddToSetlist(track); setJustAdded(true); setTimeout(() => setJustAdded(false), 1000); }}
                className="text-muted hover:text-red-500 transition-colors text-xl font-bold w-11 h-11 flex items-center justify-center"
                title="Add to setlist"
              >
                {justAdded ? "\u2713" : "+"}
              </button>
            )}
            <button
              onClick={handleClose}
              className="text-muted hover:text-white transition-colors text-xl w-11 h-11 flex items-center justify-center"
            >
              &times;
            </button>
          </div>
        </div>
      </div>
    </div>
      )}
    </>
  );
});
