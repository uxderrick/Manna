import { beforeEach, expect, it, vi } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { checkStartupResources } from "./startup-resources"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
beforeEach(() => vi.clearAllMocks())

it("does not interrupt startup when the resources are ready", async () => {
  vi.mocked(invoke).mockResolvedValue({ issues: [] })
  await checkStartupResources()
  expect(toast.error).not.toHaveBeenCalled()
})

it("keeps missing-file errors visible with a stable notification id", async () => {
  vi.mocked(invoke).mockResolvedValue({ issues: ["Bible files could not be loaded."] })
  await checkStartupResources()
  expect(toast.error).toHaveBeenCalledWith("Manna files need attention", expect.objectContaining({
    id: "startup-resources", duration: Infinity, description: "Bible files could not be loaded.",
  }))
})

it("reports an unavailable health check without preventing app startup", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("unavailable"))
  await expect(checkStartupResources()).resolves.toBeUndefined()
  expect(toast.error).toHaveBeenCalled()
})
