import { scriptureReference, chapterSelection, verseLabel } from "@/lib/passage"
import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { invoke } from "@tauri-apps/api/core"
// Using native overflow-y-auto instead of Radix ScrollArea for reliable scrolling in flex layouts
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { cn } from "@/lib/utils"
import {
  BookOpenIcon,
  SparklesIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  SearchIcon,
  PlusIcon,
  PlayIcon,
} from "lucide-react"
import { useBible, bibleActions } from "@/hooks/use-bible"
import { queueVerseToRenderData, toVerseRenderData } from "@/hooks/use-broadcast"
import { switchTranslation } from "@/lib/switch-translation"
import { useBibleStore, useBroadcastStore, useQueueStore } from "@/stores"
import type { Book, Verse } from "@/types"
import { Input } from "@/components/ui/input"
import { searchContextWithFuse } from "@/lib/context-search"
import { chaptersIn } from "@/lib/bible-chapters"
import { addOrFindQueuedVerse, presentQueuedVerseLive } from "@/lib/queue-verse"

type SearchTab = "book" | "context"

/** Highlights words from the query that appear in the text (like Logos AI). */
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query || query.length < 2) return <>{text}</>

  const queryWords = new Set(
    query.toLowerCase().split(/\s+/).filter((w) => w.length >= 2)
  )
  if (queryWords.size === 0) return <>{text}</>

  // Split text into words while preserving whitespace/punctuation
  const parts = text.split(/(\s+)/)
  return (
    <>
      {parts.map((part, i) => {
        const cleaned = part.toLowerCase().replace(/[^a-z']/g, "")
        if (cleaned.length >= 2 && queryWords.has(cleaned)) {
          return (
            <mark key={i} className="rounded-[2px] bg-emerald-800/90 px-0.5 text-foreground">
              {part}
            </mark>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

function BooksGrid({ books, onPick }: { books: Book[]; onPick: (b: Book) => void }) {
  const ot = books.filter((b) => b.testament === "OT")
  const nt = books.filter((b) => b.testament === "NT")

  const renderGroup = (label: string, items: Book[]) => (
    <div className="flex flex-col gap-1.5">
      <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {items.map((book) => (
          <button
            key={book.id}
            onClick={() => onPick(book)}
            className="flex h-12 flex-col items-start justify-center rounded-md border border-border bg-background px-2 text-left text-xs font-medium transition-colors hover:border-primary/40 hover:bg-primary/5"
          >
            <span className="truncate w-full">{book.name}</span>
            <span className="text-[10px] font-normal text-muted-foreground">
              {book.abbreviation}
            </span>
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div className="flex flex-col gap-4">
      {ot.length > 0 && renderGroup("Old Testament", ot)}
      {nt.length > 0 && renderGroup("New Testament", nt)}
    </div>
  )
}

function ChaptersGrid({ count, onPick }: { count: number; onPick: (n: number) => void }) {
  return (
    <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-8">
      {Array.from({ length: count }, (_, i) => i + 1).map((n) => (
        <button
          key={n}
          onClick={() => onPick(n)}
          className="flex aspect-square items-center justify-center rounded-md border border-border bg-background text-sm font-medium tabular-nums transition-colors hover:border-primary/40 hover:bg-primary/5"
        >
          {n}
        </button>
      ))}
    </div>
  )
}

export function SearchPanel() {
  const [activeTab, setActiveTab] = useState<SearchTab>("book")
  const [bookOpen, setBookOpen] = useState(false)
  const [selectedBook, setSelectedBook] = useState<Book | null>(null)
  const [chapter, setChapter] = useState(1)
  const [chapterPicked, setChapterPicked] = useState(false)
  const [selectedVerseId, setSelectedVerseId] = useState<number | null>(null)
  const [chapterInput, setChapterInput] = useState("")
  const [contextQuery, setContextQuery] = useState("")
  const chapterInputRef = useRef<HTMLInputElement>(null)
  const pendingTypedVerse = useRef<number | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const liveVerse = useBroadcastStore((s) => s.liveVerse)
  const isBroadcastLive = useBroadcastStore((s) => s.isLive)

  const {
    translations,
    books,
    currentChapter,
    semanticResults,
    activeTranslationId,
    selectedVerse,
  } = useBible()

  const selectedBookNumber = selectedBook?.book_number

  // Load initial data
  useEffect(() => {
    bibleActions.loadTranslations().catch(console.error)
    bibleActions.loadBooks().catch(console.error)
  }, [])

  // Load chapter when book + chapter are set
  useEffect(() => {
    if (selectedBookNumber && chapter >= 1) {
      bibleActions.loadChapter(selectedBookNumber, chapter).then(rows => {
        if (useBibleStore.getState().currentChapter !== rows) return
        const requested = pendingTypedVerse.current
        pendingTypedVerse.current = null
        if (!requested || chapterInputRef.current?.value !== `${chapter}:${requested}`) return
        const target = chapterSelection(rows, requested)
        if (target) bibleActions.selectVerse(target)
      }).catch(console.error)
    }
  }, [selectedBookNumber, chapter, activeTranslationId])

  const effectiveSelectedVerseId = useMemo(() => {
    if (currentChapter.length === 0) return null
    // Prefer the store's selectedVerse (updated by broadcast monitor Prev/Next)
    if (selectedVerse) {
      const storeMatch = currentChapter.find((v) => v.verse === (selectedVerse.passage?.verse_start ?? selectedVerse.verse) && v.book_number === selectedVerse.book_number && v.chapter === selectedVerse.chapter)
      if (storeMatch) return storeMatch.id
    }
    // Fall back to local click state
    if (selectedVerseId && currentChapter.some((v) => v.id === selectedVerseId)) return selectedVerseId
    return null
  }, [currentChapter, selectedVerseId, selectedVerse])

  // After chapter reloads (e.g., translation change), re-select by verse number
  useEffect(() => {
    if (!selectedVerseId || !selectedVerse || currentChapter.length === 0) return
    const stillExists = currentChapter.some((v) => v.id === selectedVerseId)
    if (!stillExists) {
      const match = chapterSelection(currentChapter, selectedVerse.verse)
      if (match && match.id !== selectedVerse.id) {
        bibleActions.selectVerse(match)
      }
    }
  }, [currentChapter, selectedVerseId, selectedVerse])

  // Scroll the selected verse into view when it changes.
  useEffect(() => {
    if (!effectiveSelectedVerseId) return
    document
      .getElementById(`verse-${effectiveSelectedVerseId}`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [effectiveSelectedVerseId])

  const applyNavigationSelection = useCallback(
    (book: Book, navChapter: number) => {
      setActiveTab("book")
      setSelectedBook(book)
      setChapter(navChapter)
      setChapterPicked(true)
      setChapterInput("")
    },
    []
  )

  // Auto-navigate when a detection or "Present" click sets pendingNavigation
  useEffect(() => {
    let lastHandledNavigation: object | null = null
    let disposed = false

    const unsubscribe = useBibleStore.subscribe((state) => {
      const pendingNavigation = state.pendingNavigation
      if (!pendingNavigation) {
        lastHandledNavigation = null
        return
      }

      const { bookNumber, chapter: navChapter, verse: navVerse } = pendingNavigation
      if (pendingNavigation === lastHandledNavigation) return

      const book = state.books.find((b) => b.book_number === bookNumber)
      if (!book) return

      lastHandledNavigation = pendingNavigation
      applyNavigationSelection(book, navChapter)

      // A slower, earlier queue click must not replace the newest selection.
      const isCurrent = () => !disposed &&
        useBibleStore.getState().pendingNavigation === pendingNavigation
      // Load chapter explicitly, then select + scroll to the verse.
      bibleActions.loadChapter(bookNumber, navChapter).then((verses) => {
        if (!isCurrent()) return
        const selected = useBibleStore.getState().selectedVerse
        const target = selected?.passage && selected.verse === navVerse &&
          selected.chapter === navChapter && selected.book_number === bookNumber &&
          selected.translation_id === verses[0]?.translation_id && selected.passage.start_part
          ? selected : chapterSelection(verses, navVerse)
        if (target) {
          setSelectedVerseId(target.id)
          bibleActions.selectVerse(target)
          document
            .getElementById(`verse-${target.id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "center" })
        }
        panelRef.current?.focus()
      }).catch(console.error).finally(() => {
        if (isCurrent()) useBibleStore.getState().setPendingNavigation(null)
      })
    })

    return () => {
      disposed = true
      unsubscribe()
    }
  }, [applyNavigationSelection])

  // When a book is selected, show the chapters grid (no auto chapter pick).
  const handleBookSelect = useCallback((book: Book) => {
    setSelectedBook(book)
    setChapter(1)
    setChapterPicked(false)
    setChapterInput("")
    setSelectedVerseId(null)
    setBookOpen(false)
  }, [])

  const handleChapterPick = useCallback((ch: number) => {
    setChapter(ch)
    setChapterPicked(true)
    setChapterInput("")
    setSelectedVerseId(null)
  }, [])

  const handleVerseClick = useCallback((verse: Verse) => {
    setSelectedVerseId(verse.id)
    bibleActions.selectVerse(verse)
    // Send to broadcast preview
    const translation = useBibleStore.getState().translations
      .find(t => t.id === useBibleStore.getState().activeTranslationId)?.abbreviation ?? "KJV"
    useBroadcastStore.getState().setPreviewVerse(toVerseRenderData(verse, translation))
  }, [])

  // Parse chapter:verse from the input field
  const handleChapterInput = useCallback(
    (value: string) => {
      pendingTypedVerse.current = null
      setChapterInput(value)
      const match = value.match(/^(\d+)(?::(\d+))?$/)
      if (match) {
        const ch = parseInt(match[1])
        if (ch >= 1) {
          setChapter(ch)
          setChapterPicked(true)
          setSelectedVerseId(null)
          // If verse specified, auto-select it after chapter loads
          if (match[2]) {
            const verseNum = parseInt(match[2])
            const loaded = currentChapter[0]
            if (loaded?.book_number !== selectedBookNumber || loaded?.chapter !== ch || loaded?.translation_id !== activeTranslationId) {
              pendingTypedVerse.current = verseNum
              return
            }
            const target = chapterSelection(currentChapter, verseNum)
            if (target) {
              setSelectedVerseId(target.id)
              bibleActions.selectVerse(target)
            }
          }
        }
      }
    },
    [selectedBookNumber, currentChapter, activeTranslationId]
  )

  // Arrow key navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault()
        if (chapter > 1) {
          setChapter((c) => c - 1)
          setChapterInput("")
          setSelectedVerseId(null)
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        setChapter((c) => c + 1)
        setChapterInput("")
        setSelectedVerseId(null)
      } else if (e.key === "ArrowDown") {
        e.preventDefault()
        if (currentChapter.length === 0) return
        const currentIdx = effectiveSelectedVerseId
          ? currentChapter.findIndex((v) => v.id === effectiveSelectedVerseId)
          : -1
        const nextIdx = Math.min(currentIdx + 1, currentChapter.length - 1)
        const next = currentChapter[nextIdx]
        if (next) {
          setSelectedVerseId(next.id)
          bibleActions.selectVerse(next)
          document
            .getElementById(`verse-${next.id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        if (currentChapter.length === 0) return
        const currentIdx = effectiveSelectedVerseId
          ? currentChapter.findIndex((v) => v.id === effectiveSelectedVerseId)
          : currentChapter.length
        const prevIdx = Math.max(currentIdx - 1, 0)
        const prev = currentChapter[prevIdx]
        if (prev) {
          setSelectedVerseId(prev.id)
          bibleActions.selectVerse(prev)
          document
            .getElementById(`verse-${prev.id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
        }
      }
    },
    [chapter, currentChapter, effectiveSelectedVerseId]
  )

  // Context search — Fuse.js first, then FTS, then semantic fallback.
  const contextDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const contextSearchRequestIdRef = useRef(0)

  const runContextSearch = useCallback(async (query: string, translationId: number) => {
    const requestId = ++contextSearchRequestIdRef.current

    try {
      const fuseResults = await searchContextWithFuse(query, translationId, 15)
      if (requestId !== contextSearchRequestIdRef.current) return

      if (fuseResults.length > 0) {
        useBibleStore.getState().setSemanticResults(fuseResults)
        return
      }

      const ftsResults = await bibleActions.searchVerses(query, 20, translationId)
      if (requestId !== contextSearchRequestIdRef.current) return
      if (ftsResults.length > 0) {
        const mapped = ftsResults.slice(0, 15).map((v, idx) => ({
          verse_ref: scriptureReference(v),
          passage: v.passage,
          verse_text: v.text,
          book_name: v.book_name,
          book_number: v.book_number,
          chapter: v.chapter,
          verse: v.verse,
          similarity: Math.max(0.5, 0.72 - idx * 0.015),
        }))
        useBibleStore.getState().setSemanticResults(mapped)
        return
      }

      const semanticResults = await invoke<Array<{
        verse_ref: string
        verse_text: string
        book_name: string
        book_number: number
        chapter: number
        verse: number
        similarity: number
      }>>("semantic_search", { query, limit: 10 })
      if (requestId !== contextSearchRequestIdRef.current) return
      useBibleStore.getState().setSemanticResults(semanticResults)
    } catch (err) {
      console.warn("Context search failed:", err)
      if (requestId !== contextSearchRequestIdRef.current) return
      useBibleStore.getState().setSemanticResults([])
    }
  }, [])

  const handleContextSearch = useCallback((query: string) => {
    setContextQuery(query)
    if (contextDebounceRef.current) clearTimeout(contextDebounceRef.current)
    if (query.length >= 5) {
      const translationId = useBibleStore.getState().activeTranslationId
      contextDebounceRef.current = setTimeout(() => {
        runContextSearch(query, translationId).catch(console.error)
      }, 280)
    } else {
      contextSearchRequestIdRef.current += 1
      useBibleStore.getState().setSemanticResults([])
    }
  }, [runContextSearch])

  useEffect(() => {
    if (activeTab !== "context" || contextQuery.length < 5) return
    if (contextDebounceRef.current) clearTimeout(contextDebounceRef.current)
    contextDebounceRef.current = setTimeout(() => {
      runContextSearch(contextQuery, activeTranslationId).catch(console.error)
    }, 120)
  }, [activeTranslationId, activeTab, contextQuery, runContextSearch])

  useEffect(() => {
    return () => {
      if (contextDebounceRef.current) clearTimeout(contextDebounceRef.current)
    }
  }, [])

  return (
    <div
      ref={panelRef}
      data-slot="search-panel"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card"
      onKeyDown={activeTab === "book" ? handleKeyDown : undefined}
      tabIndex={-1}
    >
      {/* STICKY: Tab row + search input */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-1.5">
        <div className="flex items-center gap-1">
          <button
            data-tour="book-search"
            onClick={() => setActiveTab("book")}
            className={cn(
              "flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors",
              activeTab === "book"
                ? "border-lime-500/50 bg-lime-500/15 "
                : "border-border text-muted-foreground hover:text-foreground"
            )}
          >
            <BookOpenIcon className={cn("size-3.5", activeTab === "book" ? "text-lime-400" : "text-muted-foreground")} />
            Book search
          </button>
          <button
            data-tour="context-search"
            onClick={() => {
              setActiveTab("context")
              setContextQuery("")
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors",
              activeTab === "context"
                ? "border-lime-500/50 bg-lime-500/15"
                : "border-border bg-background  text-muted-foreground hover:text-foreground"
            )}
          >
            <SparklesIcon className={cn("size-3.5", activeTab === "context" ? "text-lime-400" : "text-muted-foreground")} />
            Context search
          </button>
        </div>

        {activeTab === "book" ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {/* Book combobox */}
            <Popover open={bookOpen} onOpenChange={setBookOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 min-w-0 flex-1 justify-start gap-1.5 text-xs font-normal"
                >
                  <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
                  {selectedBook ? selectedBook.name : "Select book..."}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[240px] p-0" align="start">
                <Command>
                  <CommandInput placeholder="Search books..." className="h-8 text-xs" />
                  <CommandList>
                    <CommandEmpty>No book found.</CommandEmpty>
                    <CommandGroup>
                      {books.map((book) => (
                        <CommandItem
                          key={book.id}
                          value={`${book.name} ${book.abbreviation}`}
                          onSelect={() => handleBookSelect(book)}
                          className="text-xs"
                        >
                          <span className="w-5 shrink-0 text-right text-muted-foreground">
                            {book.book_number}
                          </span>
                          <span className="flex-1">{book.name}</span>
                          <Badge variant="outline" className="text-[0.5rem] opacity-50">
                            {book.testament}
                          </Badge>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>

            {/* Chapter:Verse input */}
            <Input
              ref={chapterInputRef}
              placeholder={selectedBook ? "ch:verse" : ""}
              value={chapterInput}
              onChange={(e) => handleChapterInput(e.target.value)}
              disabled={!selectedBook}
              className="h-7 w-20 text-xs"
            />

            <Select
              value={String(activeTranslationId)}
              onValueChange={(v) => switchTranslation(Number(v))}
            >
              <SelectTrigger size="sm" className="h-7 w-[72px] shrink-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {translations.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>
                    {t.abbreviation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Input
              placeholder="Search verse text..."
              value={contextQuery}
              onChange={(e) => handleContextSearch(e.target.value)}
              className="h-7 flex-1 text-xs"
            />
              <Select
                value={String(activeTranslationId)}
                onValueChange={(v) => switchTranslation(Number(v))}
              >
                <SelectTrigger size="sm" className="h-7 w-[72px] shrink-0 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {translations.map((t) => (
                    <SelectItem key={t.id} value={String(t.id)}>
                      {t.abbreviation}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
          </div>
        )}
      </div>

      {/* Book search tab */}
      {activeTab === "book" && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* STICKY: Breadcrumb (only when book picked) */}
          {selectedBook && (
            <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2 min-h-9">
              <div className="flex items-center gap-1.5 text-sm">
                <button
                  onClick={() => {
                    setSelectedBook(null)
                    setChapterPicked(false)
                    setSelectedVerseId(null)
                  }}
                  className={cn(
                    "font-medium transition-colors hover:text-primary",
                    chapterPicked ? "text-muted-foreground" : "text-foreground"
                  )}
                >
                  {selectedBook.name}
                </button>
                {chapterPicked && (
                  <>
                    <span className="text-muted-foreground/60">›</span>
                    <button
                      onClick={() => {
                        setChapterPicked(false)
                        setSelectedVerseId(null)
                      }}
                      className="font-semibold text-foreground transition-colors hover:text-primary"
                    >
                      {chapter}
                    </button>
                  </>
                )}
              </div>
              {chapterPicked && (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => {
                      if (chapter > 1) {
                        setChapter((c) => c - 1)
                        setChapterInput("")
                        setSelectedVerseId(null)
                      }
                    }}
                    disabled={chapter <= 1}
                  >
                    <ArrowLeftIcon className="size-3" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => {
                      const max = chaptersIn(selectedBook.book_number)
                      if (chapter < max) {
                        setChapter((c) => c + 1)
                        setChapterInput("")
                        setSelectedVerseId(null)
                      }
                    }}
                    disabled={chapter >= chaptersIn(selectedBook.book_number)}
                  >
                    <ArrowRightIcon className="size-3" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Books grid — pre-selection */}
          {!selectedBook && (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              <BooksGrid books={books} onPick={handleBookSelect} />
            </div>
          )}

          {/* Chapters grid — after book pick, before chapter pick */}
          {selectedBook && !chapterPicked && (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              <ChaptersGrid
                count={chaptersIn(selectedBook.book_number)}
                onPick={handleChapterPick}
              />
            </div>
          )}

          {/* SCROLLABLE: Verse list — after chapter pick */}
          {selectedBook && chapterPicked && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-1 p-2">
              {currentChapter.map((verse) => {
                const target = selectedVerse?.passage && verse.id === effectiveSelectedVerseId &&
                  verse.translation_id === selectedVerse.translation_id ? selectedVerse : verse
                const isVerseLive = isBroadcastLive &&
                  liveVerse?.reference?.includes(scriptureReference(verse))
                return (
                <div
                  key={verse.id}
                  id={`verse-${verse.id}`}
                  onClick={() => handleVerseClick(verse)}
                  className={cn(
                    "group cursor-pointer rounded-lg p-3 transition-colors",
                    verse.id === effectiveSelectedVerseId
                      ? "border border-primary/30 bg-primary/8"
                      : "hover:bg-muted/50"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <span className="min-w-5 shrink-0 pt-0.5 text-right font-serif text-xs font-semibold text-primary">
                      {verseLabel(verse)}
                    </span>
                    <p className="flex-1 font-serif text-sm leading-relaxed text-foreground/80">
                      {verse.text}
                    </p>
                  </div>
                  {verse.id === effectiveSelectedVerseId && (
                    <div className="mt-2 flex gap-1.5 pl-7">
                      {isVerseLive ? (
                        <Button
                          size="xs"
                          variant="outline"
                          className="gap-1 rounded-full border-destructive/30 bg-destructive/10 px-2.5 text-[10px] text-destructive"
                          disabled
                        >
                          <div className="size-1.5 rounded-full bg-destructive" />
                          Live
                        </Button>
                      ) : (
                        <Button
                          size="xs"
                          className="gap-1 rounded-full px-2.5 text-[10px]"
                          onClick={(e) => {
                            e.stopPropagation()
                            presentQueuedVerseLive(target)
                          }}
                        >
                          <PlayIcon className="size-2.5" />
                          Go Live
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="xs"
                        className="gap-1 rounded-full px-2.5 text-[10px]"
                        onClick={(e) => {
                          e.stopPropagation()
                          const wasEmpty = useQueueStore.getState().items.length === 0
                          const { item, index } = addOrFindQueuedVerse(target)
                          useQueueStore.getState().setActive(index)
                          if (wasEmpty) {
                            useBroadcastStore.getState().setPreviewVerse(
                              item?.kind === "verse"
                                ? queueVerseToRenderData(item)
                                : null,
                            )
                          }
                        }}
                      >
                        <PlusIcon className="size-2.5" />
                        Add to Queue
                      </Button>
                    </div>
                  )}
                </div>
              )})}
            </div>
          </div>
          )}
        </div>
      )}

      {/* Context search tab — semantic AI search */}
      {activeTab === "context" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-0 p-2">
            {contextQuery.length < 5 && (
              <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
                <div className="flex size-10 items-center justify-center rounded-full bg-muted/50">
                  <SparklesIcon className="size-5 text-muted-foreground/60" />
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-medium text-muted-foreground">Search by meaning</p>
                  <p className="text-[0.625rem] leading-relaxed text-muted-foreground/60">
                    Type a phrase, paraphrase, or topic to find matching verses across all translations.
                  </p>
                </div>
              </div>
            )}
            {contextQuery.length >= 5 && semanticResults.length === 0 && (
              <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
                <div className="flex size-10 items-center justify-center rounded-full bg-muted/50">
                  <SearchIcon className="size-5 text-muted-foreground/60" />
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-medium text-muted-foreground">No results found</p>
                  <p className="text-[0.625rem] leading-relaxed text-muted-foreground/60">
                    Try a different phrase or keyword.
                  </p>
                </div>
              </div>
            )}
            {semanticResults.map((result, idx) => {
              const resultVerse = {
                id: 0,
                translation_id: activeTranslationId,
                book_number: result.book_number,
                book_name: result.book_name,
                book_abbreviation: "",
                chapter: result.chapter,
                verse: result.verse,
                passage: result.passage,
                text: result.verse_text,
              }
              const isSelected = selectedVerse &&
                selectedVerse.book_number === result.book_number &&
                selectedVerse.chapter === result.chapter &&
                selectedVerse.verse === result.verse
              const isVerseLive = isBroadcastLive &&
                liveVerse?.reference?.includes(scriptureReference(resultVerse))
              return (
                <div
                  key={`${result.book_number}-${result.chapter}-${result.verse}-${idx}`}
                  onClick={() => {
                    bibleActions.selectVerse(resultVerse)
                    const trans = useBibleStore.getState().translations
                      .find(t => t.id === useBibleStore.getState().activeTranslationId)?.abbreviation ?? "KJV"
                    useBroadcastStore.getState().setPreviewVerse(toVerseRenderData(resultVerse, trans))
                  }}
                  className={cn(
                    "group cursor-pointer rounded-lg p-3 transition-colors",
                    isSelected
                      ? "border border-primary/30 bg-primary/8"
                      : "hover:bg-muted/50"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-primary">
                          {scriptureReference(resultVerse)}
                        </span>
                        <span className="text-[0.625rem] text-muted-foreground">
                          {Math.round(result.similarity * 100)}%
                        </span>
                      </div>
                      <p className="mt-0.5 font-serif text-sm leading-relaxed text-foreground/80">
                        <HighlightedText text={result.verse_text} query={contextQuery} />
                      </p>
                    </div>
                  </div>
                  {isSelected && (
                    <div className="mt-2 flex gap-1.5">
                      {isVerseLive ? (
                        <Button
                          size="xs"
                          variant="outline"
                          className="gap-1 rounded-full border-destructive/30 bg-destructive/10 px-2.5 text-[10px] text-destructive"
                          disabled
                        >
                          <div className="size-1.5 rounded-full bg-destructive" />
                          Live
                        </Button>
                      ) : (
                        <Button
                          size="xs"
                          className="gap-1 rounded-full px-2.5 text-[10px]"
                          onClick={(e) => {
                            e.stopPropagation()
                            presentQueuedVerseLive(resultVerse, result.similarity)
                          }}
                        >
                          <PlayIcon className="size-2.5" />
                          Go Live
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="xs"
                        className="gap-1 rounded-full px-2.5 text-[10px]"
                        onClick={(e) => {
                          e.stopPropagation()
                          const wasEmpty = useQueueStore.getState().items.length === 0
                          const { item, index } = addOrFindQueuedVerse(resultVerse, result.similarity)
                          useQueueStore.getState().setActive(index)
                          if (wasEmpty) {
                            useBroadcastStore.getState().setPreviewVerse(
                              item?.kind === "verse"
                                ? queueVerseToRenderData(item)
                                : null,
                            )
                          }
                        }}
                      >
                        <PlusIcon className="size-2.5" />
                        Add to Queue
                      </Button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
