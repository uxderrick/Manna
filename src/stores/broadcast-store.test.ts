import { beforeEach, describe, expect, it, vi } from "vitest"

const emitMock = vi.fn()
const invokeMock = vi.fn()

vi.mock("@tauri-apps/api/event", () => ({
  emit: emitMock,
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}))

describe("broadcast store sync", () => {
  beforeEach(async () => {
    emitMock.mockReset()
    emitMock.mockResolvedValue(undefined)
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("syncBroadcastOutput emits current theme and verse for each output", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const theme = useBroadcastStore.getState().themes[0]
    useBroadcastStore.setState({
      activeThemeId: theme.id,
      liveVerse: {
        reference: "John 3:16",
        segments: [{ text: "For God so loved the world", verseNumber: 16 }],
      },
    })

    emitMock.mockClear()
    useBroadcastStore.getState().syncBroadcastOutput()

    expect(emitMock).toHaveBeenCalledTimes(3)
    expect(emitMock).toHaveBeenCalledWith(
      "projector:calibration",
      expect.objectContaining({ editing: false })
    )
    expect(emitMock).toHaveBeenCalledWith(
      "broadcast:verse-update:main",
      expect.objectContaining({
        theme: expect.objectContaining({ id: theme.id }),
        verse: expect.objectContaining({ reference: "John 3:16" }),
      })
    )
    expect(emitMock).toHaveBeenCalledWith(
      "broadcast:verse-update:alt",
      expect.objectContaining({
        theme: expect.objectContaining({ id: theme.id }),
        verse: expect.objectContaining({ reference: "John 3:16" }),
      })
    )
  })

  it("updates nested draft fields used by designer sliders", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const builtin = useBroadcastStore.getState().themes[0]

    useBroadcastStore.getState().startEditing(builtin.id)
    useBroadcastStore.getState().updateDraftNested("verseText.fontSize", 88)

    expect(useBroadcastStore.getState().draftTheme?.verseText.fontSize).toBe(88)
  })

  it("saving a draft based on a built-in persists the new custom theme", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const builtin = useBroadcastStore.getState().themes[0]

    useBroadcastStore.getState().startEditing(builtin.id)
    useBroadcastStore.getState().saveDraft()

    const custom = useBroadcastStore.getState().draftTheme
    expect(custom).toEqual(
      expect.objectContaining({
        builtin: false,
        name: `${builtin.name} (Custom)`,
      })
    )
    expect(invokeMock).toHaveBeenCalledWith(
      "save_custom_theme",
      expect.objectContaining({
        id: custom?.id,
        name: custom?.name,
        themeJson: expect.stringContaining(`"id":"${custom?.id}"`),
      })
    )
  })

  it("duplicating a theme selects and edits the new custom copy", async () => {
    const { useBroadcastStore } = await import("./broadcast-store")
    const builtin = useBroadcastStore.getState().themes[0]

    useBroadcastStore.getState().duplicateTheme(builtin.id)

    const state = useBroadcastStore.getState()
    const copy = state.themes.find(
      (theme) => theme.name === `${builtin.name} Copy`
    )
    expect(copy).toEqual(expect.objectContaining({ builtin: false }))
    expect(state.editingThemeId).toBe(copy?.id)
    expect(state.draftTheme?.id).toBe(copy?.id)
  })

  it("does not mirror a second queue item for the same canonical verse in another translation", async () => {
    const [{ useBroadcastStore }, { useBibleStore }, { useQueueStore }] =
      await Promise.all([
        import("./broadcast-store"),
        import("./bible-store"),
        import("./queue-store"),
      ])
    const kjv = {
      id: 1,
      translation_id: 1,
      book_number: 43,
      book_name: "John",
      book_abbreviation: "Jn",
      chapter: 3,
      verse: 16,
      text: "KJV",
    }
    useQueueStore.setState({
      items: [
        {
          kind: "verse",
          id: "existing",
          source: "manual",
          confidence: 1,
    added_at: 1,
          verse: kjv,
          reference: "John 3:16",
        },
      ],
      activeIndex: 0,
    })
    useBibleStore.setState({
      selectedVerse: { ...kjv, id: 2, translation_id: 2, text: "NIV" },
    })

    useBroadcastStore.getState().setLiveVerse({
      reference: "John 3:16 (NIV)",
      segments: [{ text: "NIV", verseNumber: 16 }],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useQueueStore.getState().items).toHaveLength(1)
    expect(useQueueStore.getState().items[0].id).toBe("existing")
  })
})
