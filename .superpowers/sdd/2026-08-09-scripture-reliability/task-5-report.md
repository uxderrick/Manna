# Task 5 Report: Queue Translation Labels

## Status

Complete.

## TDD evidence

### RED

Command:

```text
pnpm test --run src/lib/queue-translation.test.ts
```

Observed expected failure: Vitest could not resolve `./queue-translation` because the production helper did not exist yet. The suite reported 1 failed test file and 0 collected tests.

### GREEN

Command:

```text
pnpm test --run src/lib/queue-translation.test.ts
```

Observed result: 1 test file passed, 4 tests passed.

The cases cover scripture translation lookup from `item.verse.translation_id`, unknown translation fallback to `null`, and `null` labels for song and image items.

## Implementation

- Added the pure `queueItemTranslation(item, translations)` resolver.
- Rendered subdued translation abbreviations beside scripture references.
- Rendered the same abbreviation in scripture chunk-group headers.
- Derived a chunk group's abbreviation once from its first item and passed it to every child, keeping grouped parts consistent.
- Song and image rows receive no translation label.

## Files

- `src/lib/queue-translation.ts`
- `src/lib/queue-translation.test.ts`
- `src/components/panels/queue-panel.tsx`

## Verification

```text
pnpm test --run src/lib/queue-translation.test.ts
# 1 file passed, 4 tests passed

pnpm typecheck
# passed (tsc --noEmit, exit 0)

git diff --check
# passed (exit 0)
```

## Commit

Implementation commit: `a3f8318` (`feat: show queue translation labels`)

## Concerns

None. Unknown or unloaded translation IDs intentionally render no abbreviation rather than falling back to the active/global translation.
