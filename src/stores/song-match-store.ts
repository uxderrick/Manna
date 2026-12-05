import { create } from "zustand"
import type { FollowMode, SongPosition } from "@/lib/song-follow"

const FOLLOW_KEY = "manna:song-follow"

function savedFollowMode(): FollowMode {
  try {
    const v = localStorage.getItem(FOLLOW_KEY)
    if (v === "auto" || v === "suggest" || v === "off") return v
  } catch {
    // storage unavailable: use the default
  }
  return "suggest"
}

/** One candidate from the backend's `song_matches` event. */
export interface SongMatchItem {
  songId: string
  /** 0 to 1 */
  score: number
  /** Lyrics only: stanza being sung (stanzas in order, chorus last). */
  stanza: number | null
  /** Lyrics only: the line most like what was heard. */
  line: string | null
}

export type SongMatchSource = "lyrics" | "sound"

export interface SongMatchesPayload {
  source: SongMatchSource
  matches: SongMatchItem[]
  confident: boolean
  /** Current transcript words; unchanged interim repeats cannot renew confidence. */
  evidence?: string
  /** Ends the current recognition turn, even when the final line is uncertain. */
  finalized?: boolean
  turnId?: number
  timing?: { eventId: number; emittedAtMs: number; lookupMs: number; stage: string }
}

export interface SongModeStatus {
  enabled: boolean
  lyricsSongs: number
  sound: boolean
  soundNote: string | null
  soundSongs: number
  /** Music activity classification is available. */
  gate: boolean
  gateNote: string | null
}

/** A song as shown in the panel: both sources merged. */
export interface MergedSongMatch {
  songId: string
  score: number
  sources: SongMatchSource[]
  confident: boolean
  stanza: number | null
  line: string | null
  updatedAt: number
  confirmedAt: number
  confirmedBy: SongMatchSource[]
}

interface SourceState {
  candidate?: { match: SongMatchItem; at: number; evidence?: string }
  confirmation?: { match: SongMatchItem; at: number; evidence?: string }
  timing?: SongMatchesPayload["timing"]
  /** Start of continuing lyric results that do not support the held song. */
  unsupportedSince?: number
  matches: SongMatchItem[]
  confident: boolean
  updatedAt: number
}

export type DetectionMode = "verses" | "songs"

interface SongMatchState {
  mode: DetectionMode
  status: SongModeStatus | null
  bySource: Partial<Record<SongMatchSource, SourceState>>
  /** Session history; never used to rank or renew current matches. */
  earlier: MergedSongMatch[]
  /** Bounded evidence from the current recognition turn; survives result expiry. */
  lyricEvidence: string[]
  lyricTurnId?: number
  /** How the song on screen follows the singing. */
  follow: FollowMode
  /** Latest sung position in the song on screen. */
  position: SongPosition | null
  /** Suggest mode: the queue slide the singing has reached. */
  suggestion: number | null
  setFollow: (mode: FollowMode) => void
  setPosition: (position: SongPosition | null) => void
  setSuggestion: (index: number | null) => void
  setMode: (mode: DetectionMode) => void
  setStatus: (status: SongModeStatus | null) => void
  receive: (payload: SongMatchesPayload, now?: number) => void
  expire: (now?: number) => void
  /** Singing stopped: current matches become "earlier", except the song on screen. */
  putAside: (keepSongId?: string | null) => void
  clear: () => void
}


// Three sound checks fit within this hold; silence must not pin a result forever.
const MATCH_TTL_MS = 8_000
const CANDIDATE_TTL_MS = 5_000
// Bridge unclear words briefly; continuing new results can retire a stale hold.
const UNSUPPORTED_LYRICS_MS = 4_000
// Allow three two-second sound checks before retiring an unsupported confirmation.
const MIN_CONFIRMATION_HOLD_MS = 6_000
const MIN_VISIBLE_SCORE = 0.35
const MAX_TURN_EVIDENCE = 128

function expireSources(bySource: SongMatchState["bySource"], now: number) {
  let next = bySource
  for (const source of ["lyrics", "sound"] as const) {
    const current = next[source]
    if (!current) continue
    const confirmation = current.confirmation && now - current.confirmation.at < MATCH_TTL_MS
      ? current.confirmation : undefined
    const candidate = current.candidate && now - current.candidate.at < CANDIDATE_TTL_MS
      ? current.candidate : undefined
    const ttl = current.confident ? MATCH_TTL_MS : CANDIDATE_TTL_MS
    const matches = now - current.updatedAt < ttl ? current.matches : []
    if (!matches.length && !confirmation && !candidate) {
      next = { ...next }
      delete next[source]
    } else if (confirmation !== current.confirmation || candidate !== current.candidate || matches !== current.matches) {
      next = { ...next, [source]: { ...current, matches, confirmation, candidate } }
    }
  }
  return next
}

/** Preserve the strongest snapshot and all observed sources, once per song. */
function rememberSongs(history: MergedSongMatch[], incoming: MergedSongMatch[]) {
  if (!incoming.length) return history
  const updated = incoming.map((match) => {
    const old = history.find((m) => m.songId === match.songId)
    if (!old) return match
    const best = match.score >= old.score ? match : old
    return {
      ...best,
      line: best.line ?? match.line ?? old.line,
      stanza: best.stanza ?? match.stanza ?? old.stanza,
      sources: [...new Set([...old.sources, ...match.sources])],
      confirmedBy: [...new Set([...old.confirmedBy, ...match.confirmedBy])],
      confident: old.confident || match.confident,
      confirmedAt: Math.max(old.confirmedAt, match.confirmedAt),
      updatedAt: match.updatedAt,
    }
  })
  const ids = new Set(updated.map((m) => m.songId))
  return [...updated, ...history.filter((m) => !ids.has(m.songId))]
}

export const useSongMatchStore = create<SongMatchState>((set) => ({
  mode: "verses",
  status: null,
  bySource: {},
  earlier: [],
  lyricEvidence: [],
  follow: savedFollowMode(),
  position: null,
  suggestion: null,
  setFollow: (follow) => {
    try {
      localStorage.setItem(FOLLOW_KEY, follow)
    } catch {
      // storage unavailable: the choice lasts until restart
    }
    set({ follow, suggestion: null })
  },
  setPosition: (position) => set({ position }),
  setSuggestion: (suggestion) => set({ suggestion }),
  setMode: (mode) => set({ mode }),
  setStatus: (status) => set({ status }),
  receive: (payload, now = Date.now()) =>
    set((state) => {
      const bySource = expireSources(state.bySource, now)
      const finalLine = payload.source === "lyrics" && (payload.finalized ?? payload.confident)
      const evidence = payload.source === "lyrics" ? payload.evidence?.trim() : undefined
      const newTurn = payload.source === "lyrics" && payload.turnId !== undefined && payload.turnId !== state.lyricTurnId
      const seen = newTurn ? [] : state.lyricEvidence
      const lyricTurnId = payload.source === "lyrics" ? payload.turnId ?? state.lyricTurnId : state.lyricTurnId
      if (!finalLine && evidence && (seen.includes(evidence) || seen.length >= MAX_TURN_EVIDENCE)) {
        return bySource === state.bySource ? state : { bySource }
      }
      const lyricEvidence = finalLine ? [] : evidence ? [...seen, evidence] : seen
      const first = payload.matches[0]
      const earlier = rememberSongs(state.earlier, mergeSongMatches({
        [payload.source]: {
          matches: payload.matches, confident: payload.confident, updatedAt: now,
          confirmation: payload.confident && first ? { match: first, at: now } : undefined,
        },
      }))
      const previous = bySource[payload.source]
      const incoming = payload.matches[0]
      let confirmation = payload.confident && incoming
        ? { match: incoming, at: now, evidence: payload.evidence }
        : previous?.confirmation
      if (!payload.confident && confirmation && incoming?.songId === confirmation.match.songId &&
        incoming.score >= 0.5 && payload.evidence?.trim() && payload.evidence !== confirmation.evidence) {
        confirmation = {
          match: { ...incoming, score: Math.max(incoming.score, confirmation.match.score) },
          at: now, evidence: payload.evidence,
        }
      }
      const supported = incoming?.songId === confirmation?.match.songId && (incoming?.score ?? 0) >= 0.5
      const unsupportedSince = payload.source === "lyrics" && confirmation && !supported
        ? previous?.unsupportedSince ?? now : undefined
      const retiredSong = unsupportedSince !== undefined && now - unsupportedSince >= UNSUPPORTED_LYRICS_MS &&
        confirmation && now - confirmation.at >= MIN_CONFIRMATION_HOLD_MS
        ? confirmation?.match.songId : undefined
      // Retiring confidence must remove an unsupported old candidate too.
      // A candidate with newer supporting words may remain as an unconfirmed hint.
      let candidate = previous?.candidate
      if (retiredSong && candidate?.match.songId === retiredSong && candidate.at <= confirmation!.at) candidate = undefined
      if (retiredSong) confirmation = undefined
      if (payload.source === "lyrics" && candidate && incoming?.songId === candidate.match.songId &&
        incoming.score >= 0.25 && payload.evidence?.trim() && payload.evidence !== candidate.evidence) {
        candidate = { ...candidate, at: now, evidence: payload.evidence }
      }
      if (incoming && incoming.score >= MIN_VISIBLE_SCORE && (
        !candidate || candidate.match.songId === incoming.songId ||
        incoming.score >= candidate.match.score + 0.1
      )) candidate = { match: incoming, at: now, evidence: payload.evidence }
      if (payload.matches.length === 0 && !confirmation && !candidate) {
        const next = { ...bySource }
        delete next[payload.source]
        return { bySource: next, earlier, lyricEvidence, lyricTurnId }
      }
      return {
        earlier,
        lyricEvidence,
        lyricTurnId,
        bySource: {
          ...bySource,
          [payload.source]: {
            matches: payload.matches, confident: payload.confident,
            updatedAt: payload.matches.length ? now : previous?.updatedAt ?? now,
            timing: payload.timing, confirmation, candidate, unsupportedSince,
          },
        },
      }
    }),
  expire: (now = Date.now()) => set((state) => {
    const bySource = expireSources(state.bySource, now)
    return bySource === state.bySource ? state : { bySource }
  }),
  putAside: (keepSongId = null) =>
    set((state) => {
      // The song on screen stays a current match.
      const bySource: SongMatchState["bySource"] = {}
      for (const source of ["lyrics", "sound"] as const) {
        const previous = state.bySource[source]
        if (!previous) continue
        const kept = previous.matches.filter((m) => m.songId === keepSongId)
        const confirmation = previous.confirmation?.match.songId === keepSongId ? previous.confirmation : undefined
        const candidate = previous.candidate?.match.songId === keepSongId ? previous.candidate : undefined
        if (kept.length || confirmation || candidate) bySource[source] = { ...previous, matches: kept, confirmation, candidate }
      }
      return { bySource, lyricEvidence: [] }
    }),
  clear: () => set({ bySource: {}, earlier: [], lyricEvidence: [], lyricTurnId: undefined }),
}))

/** Lyrics and sound results per song, confident and best first. */
export function mergeSongMatches(bySource: SongMatchState["bySource"]): MergedSongMatch[] {
  const merged = new Map<string, MergedSongMatch>()
  for (const source of ["lyrics", "sound"] as const) {
    const state = bySource[source]
    if (!state) continue
    const confirmation = state.confirmation
    const candidates = [...state.matches]
    if (confirmation) candidates.push(confirmation.match)
    if (state.candidate) candidates.push(state.candidate.match)
    candidates.forEach((m) => {
      const confident = confirmation?.match.songId === m.songId
      const confirmedAt = confident ? confirmation.at : 0
      const prev = merged.get(m.songId)
      if (!prev) {
        merged.set(m.songId, {
          songId: m.songId,
          score: m.score,
          sources: [source],
          confident,
          stanza: m.stanza,
          line: m.line,
          updatedAt: state.updatedAt,
          confirmedAt,
          confirmedBy: confident ? [source] : [],
        })
        return
      }
      if (!prev.sources.includes(source)) prev.sources.push(source)
      prev.score = Math.max(prev.score, m.score)
      prev.confident ||= confident
      prev.confirmedAt = Math.max(prev.confirmedAt, confirmedAt)
      if (confident && !prev.confirmedBy.includes(source)) prev.confirmedBy.push(source)
      prev.stanza ??= m.stanza
      prev.line ??= m.line
      prev.updatedAt = Math.max(prev.updatedAt, state.updatedAt)
    })
  }
  return [...merged.values()].filter((m) => m.confident || m.score >= MIN_VISIBLE_SCORE).sort(
    (a, b) =>
      Number(b.confident) - Number(a.confident) ||
      Number(b.confirmedBy.includes("lyrics")) - Number(a.confirmedBy.includes("lyrics")) ||
      b.confirmedAt - a.confirmedAt ||
      b.sources.length - a.sources.length ||
      b.score - a.score ||
      b.updatedAt - a.updatedAt,
  )
}
