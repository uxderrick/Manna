import type { QueueItem, Translation } from "@/types"

export function queueItemTranslation(
  item: QueueItem,
  translations: Translation[]
): string | null {
  if (item.kind !== "verse") return null

  return (
    translations.find(
      (translation) => translation.id === item.verse.translation_id
    )?.abbreviation ?? null
  )
}
