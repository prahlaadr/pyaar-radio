import { useEffect, useRef } from "react";
import type { Track } from "./types";

// Lock screen and headset controls: title, artist and cover, next and previous. Play, pause,
// seek and the progress position are set by the player itself (src/components/youtube-player.tsx).
export function useMediaSession(nowPlaying: Track | null, onNext: () => void, onPrev: () => void) {
  const handlers = useRef({ onNext, onPrev });
  useEffect(() => { handlers.current = { onNext, onPrev }; });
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
    navigator.mediaSession.setActionHandler("nexttrack", () => handlers.current.onNext());
    navigator.mediaSession.setActionHandler("previoustrack", () => handlers.current.onPrev());
  }, [nowPlaying]);
}
