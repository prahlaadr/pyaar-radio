import { useCallback, useEffect, useRef, useState } from "react";
import type { TvPlayerHandle } from "@/components/tv-player";
import { getNowPlaying } from "./tv-schedule";
import type { TVChannel, TVChannelData } from "./tv-types";

// Pyaar.TV: the channel list, what is on, and moving on. `active` = the TV is on screen.
// `initial` comes from the address (/tv?ch=…&v=…&t=…) and is used once.
export function useTv(active: boolean, initial: { channel: string | null; video: string | null; time: number }) {
  const [channels, setChannels] = useState<TVChannel[]>([]);
  const [channel, setChannel] = useState<TVChannel | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [offsetSeconds, setOffsetSeconds] = useState(0);
  const [videoTitle, setVideoTitle] = useState("");
  const pending = useRef<typeof initial | null>(initial);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const indexRef = useRef(0);
  const playerRef = useRef<TvPlayerHandle | null>(null);

  const show = useCallback((video: TVChannel["videos"][number], index: number, offset: number) => {
    indexRef.current = index;
    setVideoId(video.videoId);
    setOffsetSeconds(offset);
    setVideoTitle(video.title);
    // Directly tell the player to load and seek — no prop/effect dependency
    playerRef.current?.playVideo(video.videoId, offset);
  }, []);

  // What the live schedule says is on now, and again when that video ends
  const tuneIn = useCallback(function tune(ch: TVChannel) {
    const np = getNowPlaying(ch);
    if (!np) return;
    setChannel(ch);
    show(np.video, np.videoIndex, np.offsetSeconds);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => tune(ch), np.secondsUntilNext * 1000);
  }, [show]);

  useEffect(() => {
    if (!active) {
      setChannels([]);
      setChannel(null);
      setVideoId(null);
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    fetch("/data/tv/channels.json")
      .then((r) => r.json())
      .then((data: TVChannelData) => {
        setChannels(data.channels);
        const link = pending.current;
        pending.current = null;
        const ch = link?.channel ? data.channels.find((c) => c.id === link.channel) : undefined;
        if (!link || !ch) return;
        const i = link.video ? ch.videos.findIndex((v) => v.videoId === link.video) : -1;
        if (i < 0) return tuneIn(ch);   // just the channel: live schedule
        // Deep link to a video + timestamp. Wait for the player to be ready, then play
        setChannel(ch);
        show(ch.videos[i], i, link.time);
        setTimeout(() => playerRef.current?.playVideo(ch.videos[i].videoId, link.time), 500);
      })
      .catch(() => setChannels([]));
  }, [active, show, tuneIn]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const skip = useCallback(() => {
    if (!channel?.videos.length) return;
    const i = (indexRef.current + 1) % channel.videos.length;
    const maxOffset = Math.max(0, channel.videos[i].durationSeconds - 30);
    show(channel.videos[i], i, Math.floor(Math.random() * maxOffset));
    if (timerRef.current) clearTimeout(timerRef.current);
  }, [channel, show]);

  const onEnded = useCallback(() => {
    if (!channel) return;
    const i = (indexRef.current + 1) % channel.videos.length;
    show(channel.videos[i], i, 0);
  }, [channel, show]);

  return { channels, channel, videoId, offsetSeconds, videoTitle, playerRef, tuneIn, skip, onEnded };
}
