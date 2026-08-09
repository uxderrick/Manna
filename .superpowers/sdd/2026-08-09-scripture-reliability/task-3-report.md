# Task 3 report: translation-switch orchestration

## Status

Implemented the approved global invariant: an obsolete translation generation cannot commit scripture content to the selected verse, preview, live output, or queue. Operator queue/cursor and broadcast actions made during native fetches are preserved.

## RED evidence

- `pnpm test --run src/lib/retranslate-queue-live.test.ts`
  - Failed as expected because `./retranslate-queue-live` did not exist.
- `pnpm test --run src/lib/switch-translation.test.ts`
  - Failed because the existing coordinator did not update `selectedVerse`, allowed unguarded broadcast commits, and returned no awaitable drain promise.

## GREEN evidence

- Focused orchestration/broadcast/pure-engine run: 4 files, 13 tests passed.
- Full `pnpm test --run`: 24 files, 129 tests passed.
- `pnpm typecheck`: passed.
- Targeted ESLint over all six changed source/test files: passed.
- `git diff --check`: passed.
- Full `pnpm lint`: remains red on 62 errors and 8 warnings in unrelated pre-existing files; no reported issue is in a Task 3 changed file.

## API

```ts
retranslateQueuedScriptures(
  translationId: number,
  options?: { isCurrent?: () => boolean },
): Promise<void>
```

`switchTranslation(id)` now returns `Promise<void>` while remaining safe for existing fire-and-forget callers. It updates the active Zustand selection immediately and returns the serialized drain worker for deterministic callers/tests.

`retranslateBroadcastVerses` accepts the same optional `isCurrent` commit guard.

## Race handling

- The switch coordinator assigns a monotonically increasing generation and maintains one serialized, coalescing worker.
- After every native persistence/fetch boundary, UI commits require the captured request to remain current.
- Queue translation snapshots items, active index, and split settings; unique canonical scripture locations are fetched once per attempt.
- Queue conflict detection compares active index, ordered IDs, and item object identity. This covers cursor-only changes and same-ID item replacements in addition to add/remove/reorder.
- A first queue conflict retries from the latest queue/settings snapshot; a second conflict exits without replacing operator state.
- Null/rejected verse fetches are isolated per canonical location. The pure engine leaves those groups unchanged and preserves songs/images by identity.
- Broadcast live/preview commits require both the current generation and the exact snapshotted surface object still being current. Clears, navigation, images, or other operator changes therefore win.
- Selected-verse commits require the current generation and the selected canonical location to remain unchanged.
- The independent `PreviewPanel` translation effect was removed; selected-verse translation now belongs to the switch transaction.
- Queue, broadcast, and selected-verse branches use `Promise.allSettled`, so one failed surface cannot prevent the latest generation or the other surfaces from completing.

## Files

- Created `src/lib/retranslate-queue-live.ts`
- Created `src/lib/retranslate-queue-live.test.ts`
- Created `src/lib/switch-translation.test.ts`
- Modified `src/lib/switch-translation.ts`
- Modified `src/hooks/use-broadcast.ts`
- Modified `src/components/panels/preview-panel.tsx`

## Tests added

- One request per unique logical scripture location, including chunked groups.
- Atomic queue replacement, cursor remapping, and song/image identity preservation.
- Partial fetch rejection isolation.
- Retry after an operator queue edit.
- Abort after a second conflict, including cursor-only conflicts.
- Stale generation queue suppression.
- Deferred NIV-to-ESV rapid-switch integration across active translation, queue, selected verse, preview, and live output.
- Preservation of operator preview and live changes during an outstanding fetch.

## Commit

Task implementation commit containing this report; exact hash is returned to the orchestration agent after commit creation.

## Concerns

- Full repository lint is not currently a usable clean gate because unrelated baseline files contain 62 errors and 8 warnings. Changed-file lint is clean.
- Queue same-ID in-place mutation cannot be observed by Zustand or any snapshot scheme; supported store actions replace arrays/items and are covered by the guard.

## Fix round 1/5

Addressed every finding in `task-3-review.md`:

- A deferred empty-books rapid-switch test now proves obsolete NIV metadata never enters the Bible store and the current ESV books are committed.
- `list_books` checks the shared generation guard before `setBooks`; stale broadcast work exits without using or publishing obsolete metadata.
- A deferred same-location reselection test now proves an operator replacement wins. Selected-verse commit validation uses exact snapshot object identity.
- Live and preview fetches use `Promise.allSettled`, so one rejected sibling no longer discards the other successful translation.
- Added a direct test proving a rejected live fetch leaves live unchanged while a successful preview fetch commits.

RED evidence:

- `pnpm test --run src/lib/switch-translation.test.ts src/hooks/use-broadcast.test.ts`
- Result before the fix: 3 failures covering stale NIV book metadata, same-location selected-verse overwrite, and rejected-live/successful-preview all-or-nothing behavior.

GREEN evidence:

- Focused: `pnpm test --run src/lib/switch-translation.test.ts src/hooks/use-broadcast.test.ts src/lib/retranslate-queue-live.test.ts` — 3 files, 12 tests passed.
- Full: `pnpm test --run` — 24 files, 132 tests passed.
- `pnpm typecheck` — passed.
- ESLint over the four fix-round changed source/test files — passed.
- `git diff --check` — passed.

Fix-round commit: the commit containing this report section; exact hash returned to the orchestration agent after creation.
