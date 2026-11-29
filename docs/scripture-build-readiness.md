# Scripture reliability branch build checks

The branch was reviewed and repaired without merging it into the active latency
branch or restarting the running development application.

## Type and build repair

The original typed build reported 68 errors: 59 from the branch's original base
and nine from its added tests. The repair completes Book, Translation, QueueItem,
and Song fixtures; narrows queue unions and nullable values; includes native
monitor and image-provider fields; and uses the installed tutorial, storage, and
sortable APIs. New songs now include their creation timestamp.

Unused imports, seven unregistered legacy theme objects, and unreachable editor
fields were removed. The registered theme list is unchanged. Announcements still
use the shared announcement dialog. The normal build now runs TypeScript checks;
`typecheck` uses build mode so it checks the referenced application projects.

Tutorial options follow the installed Joyride 3 API and its
[options documentation](https://react-joyride.com/docs/props/options).

## Lint repair

A separate cleanup resolves the older lint errors without disabling the global
rules. Meter peak-hold calculation runs in the meter event callback. Timers update
clock state on interval callbacks. Guarded form/selection updates avoid committing
stale prop-derived fields, and subscription refs update after commit. Generated
build output is excluded from source linting.

The command-registry construction has one narrowly documented refs-rule exception:
it stores event callbacks and does not execute them during render. A regression
test verifies that layout ref reads happen only when a command is executed.

## Verification

- `bun run test --run`: 144 tests pass.
- `bun run typecheck`: passes.
- `bun run build`: passes; Vite retains its bundle-size warning.
- `bun run lint`: exits successfully with zero errors and six existing dependency
  warnings in broadcast-output, crossref-panel, detections-panel, sessions-panel,
  distribute-summary-drawer, and export-notes-drawer.

This validates the older scripture branch on its own. It does not merge it into
newer releases or claim a new live projector test. No native code was changed.
