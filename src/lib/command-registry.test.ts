import { expect, it } from "vitest"
import { createCommands } from "./command-registry"

it("defers layout ref access until a command is executed", () => {
  let reads = 0
  const layoutRef = {
    get current() {
      reads += 1
      return "layout"
    },
  }
  const accessLayout = () => {
    void layoutRef.current
  }
  const commands = createCommands({
    newSession: accessLayout,
    endSession: accessLayout,
    viewAllSessions: accessLayout,
    importPlan: accessLayout,
    exportNotes: accessLayout,
    distributeSummary: accessLayout,
    goLive: accessLayout,
    goOffAir: accessLayout,
    newAnnouncement: accessLayout,
    openThemeDesigner: accessLayout,
    toggleTranscript: accessLayout,
    resetLayout: accessLayout,
    toggleTheme: accessLayout,
    reloadWindow: accessLayout,
    openDevtools: accessLayout,
    openAbout: accessLayout,
    openPreferences: accessLayout,
    quitApp: accessLayout,
    openTutorial: accessLayout,
    showKeyboardShortcuts: accessLayout,
    openDocumentation: accessLayout,
    reportIssue: accessLayout,
    navigateTo: accessLayout,
  })
  expect(reads).toBe(0)
  commands.find((command) => command.id === "session:new")!.execute()
  expect(reads).toBe(1)
  commands.find((command) => command.id === "navigate:queue")!.execute()
  expect(reads).toBe(2)
})
