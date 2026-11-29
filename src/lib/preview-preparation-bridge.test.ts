// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest"
const { handlers, emit, invoke, visible } = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  emit: vi.fn().mockResolvedValue(undefined),
  invoke: vi.fn(),
  visible: vi.fn().mockResolvedValue(true),
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit,
  listen: vi.fn(async (name, callback) => {
    handlers.set(name, callback)
    return () => handlers.delete(name)
  }),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: { getByLabel: async () => ({ isVisible: visible }) },
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
import { startPreviewPreparation } from "./preview-preparation-bridge"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePreparationStore } from "@/stores/preparation-store"
import { BUILTIN_THEMES } from "./builtin-themes"
const old = { reference: "Psalm 1:1", segments: [{ text: "Old live" }] }
const next = { reference: "Psalm 1:2", segments: [{ text: "Next preview" }] }
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
let cleanup = () => {}
let alt = false
beforeEach(() => {
  vi.useFakeTimers()
  emit.mockClear()
  invoke.mockReset()
  visible.mockResolvedValue(true)
  alt = false
  invoke.mockImplementation(async (name, args) => {
    if (name === "is_broadcast_open") return args.outputId === "main" || alt
    return null
  })
  useBroadcastStore.setState({
    previewVerse: next,
    liveVerse: old,
    isLive: true,
    outputHidden: false,
    themes: [...BUILTIN_THEMES],
    activeThemeId: BUILTIN_THEMES[0].id,
    altActiveThemeId: BUILTIN_THEMES[0].id,
    backgrounds: {
      scripture: { id: null, dimming: 0.25 },
      song: { id: null, dimming: 0.25 },
    },
    blankLogo: false,
    liveNotes: null,
    fullscreenImage: null,
    announcement: null,
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  handlers.clear()
})
function ack(
  outputId = "main",
  status = "ready",
  requestId = usePreparationStore.getState().requestId
) {
  handlers.get("broadcast:prepared")!({
    payload: { outputId, requestId, status, error: "Missing image" },
  })
}
it("prepares in a hidden output and takes an early click only after confirmation", async () => {
  cleanup = startPreviewPreparation()
  await flush()
  expect(invoke).toHaveBeenCalledWith("ensure_broadcast_window", {
    outputId: "main",
  })
  expect(
    invoke.mock.calls.some(([name]) => name === "open_broadcast_window")
  ).toBe(false)
  useBroadcastStore.getState().goLive()
  await flush()
  expect(usePreparationStore.getState().waiting).toBe(true)
  expect(useBroadcastStore.getState().liveVerse).toBe(old)
  ack()
  await flush()
  expect(useBroadcastStore.getState().liveVerse).toBe(next)
  expect(useBroadcastStore.getState().previewVerse).toBeNull()
})
it("waits for alternate output discovery even if main acknowledges during window creation", async () => {
  let discovered!: (value: boolean) => void
  const discovery = new Promise<boolean>((resolve) => {
    discovered = resolve
  })
  invoke.mockImplementation(async (name, args) =>
    name === "is_broadcast_open" && args.outputId === "alt" ? discovery : true
  )
  cleanup = startPreviewPreparation()
  await flush()
  ack()
  expect(usePreparationStore.getState().phase).toBe("preparing")
  discovered(true)
  await flush()
  expect(emit).toHaveBeenCalledWith("broadcast:prepare:alt", expect.anything())
  ack("main")
  expect(usePreparationStore.getState().phase).toBe("preparing")
  ack("alt")
  expect(usePreparationStore.getState().phase).toBe("ready")
})
it("invalidates Ready for theme, background, and translation changes; ignores old acknowledgements", async () => {
  cleanup = startPreviewPreparation()
  await flush()
  ack()
  const previous = usePreparationStore.getState().requestId
  useBroadcastStore.getState().setBackground("scripture", "aurora-cool")
  await flush()
  expect(usePreparationStore.getState().phase).toBe("preparing")
  ack("main", "ready", previous)
  expect(usePreparationStore.getState().phase).toBe("preparing")
  const request = emit.mock.calls
    .filter(([name]) => name === "broadcast:prepare:main")
    .at(-1)![1]
  expect(request.data.theme.background.video.url).toContain("aurora-cool")
  ack()
  useBroadcastStore.getState().setActiveTheme(BUILTIN_THEMES[1].id)
  await flush()
  expect(usePreparationStore.getState().phase).toBe("preparing")
  ack()
  useBroadcastStore
    .getState()
    .setPreviewVerse({
      ...next,
      reference: "Psalm 1:2 (NIV)",
      segments: [{ text: "Changed translation" }],
    })
  await flush()
  expect(usePreparationStore.getState().phase).toBe("preparing")
})
it("cancels an early take when Blank is pressed, including while Go Live checks windows", async () => {
  cleanup = startPreviewPreparation()
  await flush()
  useBroadcastStore.getState().goLive()
  useBroadcastStore.getState().setBlankLogo(true)
  await flush()
  ack()
  await flush()
  expect(useBroadcastStore.getState().blankLogo).toBe(true)
  expect(useBroadcastStore.getState().liveVerse).toBeNull()
})
it("resends after output load and preserves a queued take through reload", async () => {
  cleanup = startPreviewPreparation()
  await flush()
  useBroadcastStore.getState().goLive()
  await flush()
  handlers.get("broadcast:output-ready")!({ payload: { outputId: "main" } })
  expect(usePreparationStore.getState().waiting).toBe(true)
  ack()
  await flush()
  expect(useBroadcastStore.getState().liveVerse).toBe(next)
})
it("keeps live content on failure, times out missing outputs, and retries", async () => {
  cleanup = startPreviewPreparation()
  await flush()
  ack("main", "error")
  expect(usePreparationStore.getState().phase).toBe("error")
  useBroadcastStore.getState().goLive()
  await flush()
  expect(useBroadcastStore.getState().liveVerse).toBe(old)
  usePreparationStore.getState().retry()
  await flush()
  vi.advanceTimersByTime(15_000)
  expect(usePreparationStore.getState().phase).toBe("error")
  usePreparationStore.getState().retry()
  await flush()
  ack()
  expect(usePreparationStore.getState().phase).toBe("ready")
  expect(usePreparationStore.getState().error).toBeUndefined()
})
it("shows a hidden prepared HDMI window on take but leaves NDI-only windows hidden", async () => {
  visible.mockResolvedValue(false)
  cleanup = startPreviewPreparation()
  await flush()
  ack()
  useBroadcastStore.getState().goLive()
  await flush()
  expect(invoke).toHaveBeenCalledWith("open_broadcast_window", {
    outputId: "main",
    monitorIndex: 0,
  })
  cleanup()
  useBroadcastStore.setState({ previewVerse: next })
  invoke.mockClear()
  invoke.mockImplementation(async (name, args) =>
    name === "get_ndi_status"
      ? { active: true }
      : name === "is_broadcast_open"
        ? args.outputId === "main"
        : null
  )
  cleanup = startPreviewPreparation()
  await flush()
  ack()
  useBroadcastStore.getState().goLive()
  await flush()
  expect(
    invoke.mock.calls.some(([name]) => name === "open_broadcast_window")
  ).toBe(false)
})
