// Recorded mixes, newest first. Each entry gets its own page at /sets/<slug> and a row on
// /sets. To add one: upload it to Mixcloud, then add an entry here. Nothing else to change.

export interface RecordedSet {
  slug: string;           // the address: /sets/<slug>. Never change it once shared
  code: string;           // e.g. "pyr001"
  title: string;
  by: string;
  description: string;
  duration: string;       // as shown, e.g. "47:39"
  mixcloudPath: string;   // the path of the mix's Mixcloud address, with both slashes
  cover?: string;         // square image, also used in link previews
  tags: string[];
  featuring: string[];    // artists in the mix; not a running order
  tracklist?: { artist: string; title: string }[];  // shown when present, in playing order
}

export const RECORDED_SETS: RecordedSet[] = [
  {
    slug: "pyr001",
    code: "pyr001",
    title: "Ambient at Irving Square Park",
    by: "pyaar.records",
    description: "This is a mix of songs I like to listen to at a museum or on a slow Sunday stroll.",
    duration: "47:39",
    mixcloudPath: "/pyaarrecords/pyr001-minimix-ambient-at-irving-square-park/",
    cover: "https://thumbnailer.mixcloud.com/unsafe/600x600/extaudio/3/f/a/5/1d15-544b-4cac-84b6-7cd5b5230bc2",
    tags: ["ambient", "chillout", "jazz fusion", "electronica"],
    featuring: ["Green-House", "Floating Points", "Miriam Adefris", "Four Tet", "Bobby Hutcherson", "Hiatus Kaiyote"],
  },
];

export const getSet = (slug: string) => RECORDED_SETS.find((s) => s.slug === slug);
export const mixcloudUrl = (s: RecordedSet) => `https://www.mixcloud.com${s.mixcloudPath}`;
export const mixcloudEmbedUrl = (s: RecordedSet) =>
  `https://www.mixcloud.com/widget/iframe/?feed=${encodeURIComponent(s.mixcloudPath)}&hide_cover=1`;
