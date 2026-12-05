import { create } from "zustand"
import type { PreparationState } from "@/lib/preview-preparation"

export const usePreparationStore = create<
  PreparationState & { retry: () => void }
>(() => ({
  requestId: "",
  phase: "idle",
  waiting: false,
  retry: () => {},
}))
