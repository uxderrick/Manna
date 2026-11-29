export type PreparationPhase = "idle" | "preparing" | "ready" | "error"
export interface PreparationState {
  requestId: string
  phase: PreparationPhase
  waiting: boolean
  error?: string
}

/** A take belongs to one selection, never to whichever frame finishes last. */
export class PreviewPreparation {
  state: PreparationState = { requestId: "", phase: "idle", waiting: false }
  private pending = new Set<string>()
  private commit: (() => void) | null = null
  private changed: (state: PreparationState) => void
  constructor(changed: (state: PreparationState) => void = () => {}) {
    this.changed = changed
  }
  private update(state: PreparationState) {
    this.state = state
    this.changed(state)
  }
  stage(requestId: string, outputs: string[]) {
    this.commit = null
    this.pending = new Set(outputs)
    this.update({
      requestId,
      phase: outputs.length ? "preparing" : "idle",
      waiting: false,
    })
  }
  complete(requestId: string, output: string) {
    if (
      requestId !== this.state.requestId ||
      this.state.phase !== "preparing" ||
      !this.pending.has(output)
    )
      return
    this.pending.delete(output)
    if (this.pending.size) return
    const commit = this.commit
    this.commit = null
    this.update({ requestId, phase: "ready", waiting: false })
    commit?.()
  }
  requireOutput(output: string) {
    if (
      !this.state.requestId ||
      this.state.phase === "idle" ||
      this.state.phase === "error"
    )
      return
    this.pending.add(output)
    this.update({ ...this.state, phase: "preparing" })
  }
  fail(requestId: string, error: string) {
    if (requestId !== this.state.requestId) return
    this.commit = null
    this.update({ requestId, phase: "error", waiting: false, error })
  }
  take(commit: () => void) {
    if (this.state.phase === "ready") {
      commit()
      return
    }
    if (this.state.phase === "preparing") {
      this.commit = commit
      this.update({ ...this.state, waiting: true })
    }
  }
  cancelTake() {
    this.commit = null
    this.update({ ...this.state, waiting: false })
  }
}

// Installed by the app's preparation bridge; projector windows never install it.
let takeHandler: ((commit: () => void) => void) | null = null
export function installPreparedTake(handler: typeof takeHandler) {
  takeHandler = handler
}
export function takePreparedPreview(commit: () => void) {
  takeHandler?.(commit)
}
