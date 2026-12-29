// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { WelcomeDialog } from "./welcome-dialog"

vi.mock("@/stores", () => ({ useSettingsStore: () => false }))
vi.mock("@/stores/settings-store", () => ({
  persistEnabledHymnals: vi.fn(), persistOnboardingComplete: vi.fn(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }))
vi.mock("@/components/onboarding/hymnal-picker-step", () => ({ HymnalPickerStep: () => null }))
vi.mock("@/components/onboarding/api-key-step", () => ({ ApiKeyStep: () => null }))

it("offers hymnals after monitor setup only in editions that ship them", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const root = createRoot(document.createElement("div"))
  try {
    await act(async () => root.render(<WelcomeDialog />))
    await act(async () => vi.advanceTimersByTimeAsync(500))
    const skip = Array.from(document.querySelectorAll("button"))
      .find(button => button.textContent?.includes("Skip for Now"))
    expect(skip).toBeDefined()
    await act(async () => skip!.click())
    expect(document.body.textContent).toContain(
      __LIMITED_MAC__ ? "Speech recognition" : "Pick your hymnals"
    )
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
