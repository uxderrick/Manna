import type { VerseRenderData } from "@/types"
const limited = __LIMITED_MAC__
const translation = limited ? "WEB" : "KJV"
const john316 = limited
  ? "For God so loved the world, that he gave his only born Son, that whoever believes in him should not perish, but have eternal life."
  : "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life."
export const PREVIEW_SAMPLES: Record<
  string,
  { label: string; verse: VerseRenderData }
> = {
  short: {
    label: "Short scripture",
    verse: {
      reference: `Genesis 1:1 (${translation})`,
      segments: [
        {
          verseNumber: 1,
          text: limited ? "In the beginning, God created the heavens and the earth." : "In the beginning God created the heaven and the earth.",
        },
      ],
    },
  },
  long: {
    label: "Long scripture",
    verse: {
      reference: `John 3:16 (${translation})`,
      segments: [
        {
          verseNumber: 16,
          text: john316,
        },
      ],
    },
  },
  passage: {
    label: "Multiple verses",
    verse: {
      reference: `John 3:16–17 (${translation})`,
      segments: [
        {
          verseNumber: 16,
          text: john316,
        },
        {
          verseNumber: 17,
          text: limited
            ? "For God didn’t send his Son into the world to judge the world, but that the world should be saved through him."
            : "For God sent not his Son into the world to condemn the world; but that the world through him might be saved.",
        },
      ],
    },
  },
  song: {
    label: "Song lyrics",
    verse: {
      reference: "Amazing Grace",
      hideReference: true,
      segments: [
        {
          text: "Amazing grace, how sweet the sound\nThat saved a wretch like me\nI once was lost, but now am found\nWas blind, but now I see",
        },
      ],
    },
  },
}
