// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { useBroadcastStore, useDetectionStore } from "@/stores"
import { DetectionsPanel } from "./detections-panel"

vi.mock("@/lib/retranslate-detections", () => ({ retranslateDetections: vi.fn() }))

it.each([undefined, { verse_start: 15, verse_end: 16 }])(
  "highlights direct verses until previewed and reserves Live for broadcast (%j)", (passage) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const host = document.createElement("div")
  const root = createRoot(host)
  const verse = {
    book_name: "John", book_number: 43, chapter: 3, verse: 16, verse_ref: "John 3:16",
    translation_id: 1, verse_text: "For God so loved", confidence: 1,
    auto_queued: false, transcript_snippet: "",
  }
  useDetectionStore.getState().setDetections([
    { ...verse, passage, source: "direct" },
    { ...verse, verse: 17, verse_ref: "John 3:17", source: "semantic_local" },
  ])
  try {
    act(() => root.render(<DetectionsPanel />))
    const [direct, semantic] = host.querySelectorAll<HTMLElement>('[role="button"][title*="preview"]')
    expect(direct.className).toContain("border-green-500")
    expect(semantic.className).toContain("border-border")
    act(() => direct.click())
    expect(direct.className).toContain("border-red-500")
    expect(useBroadcastStore.getState().liveVerse).toBeNull()
    expect(direct.textContent).toContain("Go Live")
    act(() => semantic.click())
    expect(direct.className).toContain("border-green-500")
  } finally {
    act(() => root.unmount())
    useDetectionStore.getState().clearDetections()
    useBroadcastStore.getState().setPreviewVerse(null)
    vi.unstubAllGlobals()
  }
})
