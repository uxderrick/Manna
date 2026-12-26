// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores/bible-store"
import { switchTranslation } from "@/lib/switch-translation"
import { SearchPanel } from "./search-panel"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: String }))
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn().mockResolvedValue(undefined) }))

it("does not replay an old typed range after selecting a new row and switching", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { translationId, verse } = (args ?? {}) as { translationId: number; verse: number }
    const row = (n: number) => ({
      id: translationId * 100 + n, translation_id: translationId,
      book_number: 13, book_name: "I Chronicles", chapter: 1, verse: n, text: "Sample",
    })
    if (cmd === "list_books") return [{ id: 13, book_number: 13, name: "I Chronicles", testament: "OT" }]
    if (cmd === "list_translations") return [{ id: 1, abbreviation: "CEV" }, { id: 2, abbreviation: "KJV" }]
    if (cmd === "get_chapter") return translationId === 1
      ? [{ ...row(1), passage: { verse_start: 1, verse_end: 4 } }, row(5)]
      : [1, 2, 3, 4, 5].map(row)
    if (cmd === "get_verse") return row(verse)
  })
  try {
    await act(async () => root.render(<SearchPanel />))
    const book = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("I Chronicles"))
    await act(async () => book!.click())
    const input = host.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1:2")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(2)
    expect(host.querySelector("#verse-101")?.textContent).toContain("1–4")
    await act(async () => host.querySelector<HTMLElement>("#verse-105")!.click())
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(5)
    await act(async () => { await switchTranslation(2) })
    expect(useBibleStore.getState().selectedVerse).toMatchObject({ verse: 5, translation_id: 2 })
  } finally {
    await act(async () => root.unmount())
    host.remove()
    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  }
})
