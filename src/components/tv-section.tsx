import { TvGuide } from "@/components/tv-guide";
import { TvPlayer } from "@/components/tv-player";
import type { useTv } from "@/lib/use-tv";

// Pyaar.TV: the player beside the channel guide
export function TvSection({ tv }: { tv: ReturnType<typeof useTv> }) {
  const { playerRef, channel, channels, videoTitle, onEnded, skip, tuneIn } = tv;
  return (
    <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
      <div className="md:flex-1 md:min-w-0">
        <TvPlayer ref={playerRef} onEnded={onEnded} onSkip={skip} channelName={channel?.name} videoTitle={videoTitle} />
      </div>
      <div className="flex-1 md:flex-none md:w-[340px] md:border-l border-border overflow-y-auto">
        <TvGuide channels={channels} activeChannelId={channel?.id ?? null} onSelectChannel={tuneIn} />
      </div>
    </div>
  );
}
