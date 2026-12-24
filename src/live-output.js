/** Optional live output reader backed by DSH's job registry for shell tools. */

/** Maximum output characters returned per detail poll (the most recent tail is kept). */
export const MAX_LIVE_OUTPUT_CHARS = 32768

/**
 * Read live output for an active shell tool call from the job registry.
 *
 * DSH's generic tool contract has no streaming-output channel: ordinary tools
 * produce output only in their final result. The built-in foreground bash and
 * pwsh tools, however, register each command as a Job while they wait. That job
 * carries the command label and creation time and exposes a non-consuming
 * output ring (`jobs.readAt`). We match it to the active call by owner,
 * producer kind (tool name), exact command label and creation time.
 *
 * DSH 0.4 registers these foreground jobs with `attached: true`. Its raw
 * JobRegistry list still returns attached jobs; only the UI roster and the
 * model job_list tool filter them out. Reading the raw list therefore keeps
 * live output working without detaching (and thus exposing or changing) the
 * foreground job.
 *
 * @param {any} ctx - Host plugin context (reads the optional `jobs` service).
 * @param {{ toolName: string, sessionId: string, startedAt: number, arguments: unknown }} record - active call.
 * @param {number} [maxChars] - live tail cap; defaults to MAX_LIVE_OUTPUT_CHARS.
 * @returns {{ text: string, truncated: boolean } | undefined} live output when available.
 */
export function readLiveToolOutput(ctx, record, maxChars = MAX_LIVE_OUTPUT_CHARS) {
  const limit = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : MAX_LIVE_OUTPUT_CHARS
  if (record.toolName !== 'bash' && record.toolName !== 'pwsh') return undefined
  if (record.arguments === null || typeof record.arguments !== 'object') return undefined
  const command = record.arguments.command
  if (typeof command !== 'string' || command === '') return undefined
  const jobs = typeof ctx?.get === 'function' ? ctx.get('jobs') : undefined
  if (jobs === undefined || jobs === null) return undefined
  let listed
  try {
    listed = jobs.list(record.sessionId)
  } catch {
    return undefined
  }
  if (!Array.isArray(listed)) return undefined

  let match
  for (const job of listed) {
    if (job === null || typeof job !== 'object') continue
    if (job.kind !== record.toolName || job.label !== command) continue
    // job.startedAt is recorded just after tools/execute begins. Allow a tiny
    // rounding tolerance but never match a job left over from an earlier call
    // with the same command.
    if (typeof job.startedAt !== 'number' || job.startedAt + 50 < record.startedAt) continue
    if (match === undefined || job.startedAt < match.startedAt) match = job
  }
  if (match === undefined) return undefined

  let read
  try {
    read = jobs.readAt(match.id, 0, record.sessionId)
  } catch {
    return undefined
  }
  const text = Array.isArray(read?.chunks) ? read.chunks.map(chunk => chunk?.text ?? '').join('') : ''
  if (text.length > limit) {
    return { text: text.slice(text.length - limit), truncated: true }
  }
  return { text, truncated: read?.lossy === true }
}
