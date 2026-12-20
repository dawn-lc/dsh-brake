/**
 * Explicit, structured tool-call stop requests.
 *
 * A plain End carries no reason and no follow-up intent beyond stopping the
 * current call. Optional intent and a quoted user note are accepted only when
 * the user explicitly supplies them. Rendering code reads this structure
 * instead of inferring motives from booleans.
 */

import { randomUUID } from 'node:crypto'

/** Allowed explicit follow-up intents for a stop request. */
export const STOP_INTENTS = Object.freeze(['stop', 'stop-and-retry', 'do-not-retry'])

/** The default intent of an ordinary End: stop only, no follow-up requested. */
export const DEFAULT_STOP_INTENT = 'stop'

/** Largest accepted user-supplied note, counted in UTF-16 code units. */
export const MAX_USER_NOTE_LENGTH = 280

/**
 * Validate optional `/stop` intent and note fields.
 * @param {{ intent?: unknown, note?: unknown } | null | undefined} input - raw optional fields.
 * @returns {{ ok: true, intent: string, note?: string } | { ok: false, error: string, message: string }} normalized options.
 */
export function normalizeStopOptions(input) {
  const value = input !== null && typeof input === 'object' ? input : {}
  let intent = DEFAULT_STOP_INTENT
  if (value.intent !== undefined) {
    if (typeof value.intent !== 'string' || !STOP_INTENTS.includes(value.intent)) {
      return {
        ok: false,
        error: 'invalid_intent',
        message: `intent must be one of: ${STOP_INTENTS.join(', ')}.`,
      }
    }
    intent = value.intent
  }
  let note
  if (value.note !== undefined) {
    if (typeof value.note !== 'string') {
      return { ok: false, error: 'invalid_note', message: 'note must be a string.' }
    }
    const trimmed = value.note.trim()
    if (trimmed.length > MAX_USER_NOTE_LENGTH) {
      return {
        ok: false,
        error: 'note_too_long',
        message: `note must be at most ${MAX_USER_NOTE_LENGTH} characters.`,
      }
    }
    if (trimmed !== '') note = trimmed
  }
  return { ok: true, intent, ...(note !== undefined ? { note } : {}) }
}

/**
 * Build the structured stop request attached to the per-call AbortError.
 * @param {{ intent?: string, note?: string, requestedAt?: number, requestId?: string }} [input] - validated request data.
 * @returns {{ version: 1, requestId: string, origin: 'manual-brake', actor: 'user', intent: string, userNote?: string, requestedAt: number }} structured request.
 */
export function createStopRequest(input = {}) {
  const intent = STOP_INTENTS.includes(input.intent) ? input.intent : DEFAULT_STOP_INTENT
  const note = typeof input.note === 'string' && input.note.trim() !== ''
    ? input.note.trim()
    : undefined
  return {
    version: 1,
    requestId: typeof input.requestId === 'string' && input.requestId !== '' ? input.requestId : randomUUID(),
    origin: 'manual-brake',
    actor: 'user',
    intent,
    ...(note !== undefined ? { userNote: note } : {}),
    requestedAt: typeof input.requestedAt === 'number' && Number.isFinite(input.requestedAt)
      ? input.requestedAt
      : Date.now(),
  }
}
