import { PREVIEW_SAMPLES } from "@/components/broadcast/theme-designer/(lib)/preview-samples"
import { expect, it } from "vitest"
import { BACKGROUND_MEDIA } from "./live-backgrounds"
import { resolveBlankBackground } from "./brand"

it("offers only available backgrounds and uses the matching blank slide", () => {
  const limited = __LIMITED_MAC__
  expect(BACKGROUND_MEDIA.filter(item => item.kind === "image")).toHaveLength(5)
  expect(BACKGROUND_MEDIA.some(item => item.kind === "video")).toBe(!limited)
  expect(PREVIEW_SAMPLES.long.verse.reference).toBe(limited ? "John 3:16 (WEB)" : "John 3:16 (KJV)")
  const blank = resolveBlankBackground({ blankImagePath: null })
  expect(blank.videoUrl).toBe(limited ? null : "/backgrounds/light-refractions.mp4")
})
