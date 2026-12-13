import { beforeEach, expect, it, vi } from "vitest"
import { importContent } from "./content-import"
import { clearContextSearchCache, searchContextWithFuse } from "./context-search"

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), setTranslations: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }))
vi.mock("@/stores", () => ({ useBibleStore: { getState: () => ({ setTranslations: mocks.setTranslations }) } }))
const row = (text: string) => ({ book_number: 1, book_name: "Genesis", chapter: 1, verse: 1, text })
const oldText = "Bright stars shine above the quiet evening valley"
const newText = "Gentle rivers flow through the green mountain forest"
const result = { report: { imported: 0, updated: 0 }, bibles: [{ status: "updated", translationId: 1000000 }] }

beforeEach(() => {
  vi.clearAllMocks()
  clearContextSearchCache()
})

it("replacing a Bible refreshes an already-used context search", async () => {
  let text = oldText
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_translation_verses_for_search") return [row(text)]
    if (command === "import_content") { text = newText; return result }
    return []
  })
  expect((await searchContextWithFuse(oldText, 1000000))[0].verse_text).toBe(oldText)
  await importContent(["bible.xml"], true)
  expect((await searchContextWithFuse(newText, 1000000))[0].verse_text).toBe(newText)
  expect(await searchContextWithFuse(oldText, 1000000)).toEqual([])
  expect(mocks.setTranslations).toHaveBeenCalledWith([])
})

it("a search started before import cannot restore stale cached verses", async () => {
  let resolveOld!: (value: ReturnType<typeof row>[]) => void
  let reads = 0
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_translation_verses_for_search") {
      reads += 1
      if (reads === 1) return new Promise(resolve => { resolveOld = resolve })
      return [row(newText)]
    }
    if (command === "import_content") return result
    return []
  })
  const pending = searchContextWithFuse(oldText, 1000000)
  await importContent(["bible.xml"], true)
  resolveOld([row(oldText)])
  expect(await pending).toEqual([])
  expect((await searchContextWithFuse(newText, 1000000))[0].verse_text).toBe(newText)
})
