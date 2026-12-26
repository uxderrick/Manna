export interface DetectionResult {
  timing?: import("@/lib/detection-timing").DetectionTiming
  passage?: import("./bible").Passage
  verse_ref: string
  /** Translation verified for this display text; absent on older native payloads. */
  translation_id?: number
  verse_text: string
  book_name: string
  book_number: number
  chapter: number
  verse: number
  confidence: number
  source: "direct" | "semantic_local" | "semantic_cloud"
  auto_queued: boolean
  transcript_snippet: string
}

export interface DetectionStatus {
  has_direct: boolean
  has_semantic: boolean
  has_cloud: boolean
}

export interface SemanticSearchResult {
  passage?: import("./bible").Passage
  verse_ref: string
  verse_text: string
  book_name: string
  book_number: number
  chapter: number
  verse: number
  similarity: number
}
