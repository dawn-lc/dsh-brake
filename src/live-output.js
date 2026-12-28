/** Optional live output reader backed by DSH's job registry for shell tools. */

/** Maximum output characters returned per detail snapshot (the most recent tail is kept). */
export const MAX_LIVE_OUTPUT_CHARS = 32768

/**
 * Whether one Job belongs to an active shell call. Kept pure so both the
 * on-demand reader and the Job event bridge use the exact same identity rule.
 * @param {{ toolName: string, arguments: unknown, startedAt: number }} record - active call.
 * @param {any} job - Job view from the registry or one of its events.
 * @returns {boolean} true when the job is this call's foreground process.
 */
export function matchesLiveJob(record, job) {
  if (record === null || typeof record !== 'object' || job === null || typeof job !== 'object') return false
  if (record.toolName !== 'bash' && record.toolName !== 'pwsh') return false
  if (record.arguments === null || typeof record.arguments !== 'object') return false
  const command = record.arguments.command
  if (typeof command !== 'string' || command === '') return false
  if (job.kind !== record.toolName || job.label !== command) return false
  // job.startedAt is recorded just after tools/execute begins. Allow a tiny
  // rounding tolerance but never match a job left over from an earlier call
  // with the same command.
  return typeof job.startedAt === 'number' && job.startedAt + 50 >= record.startedAt
}

/**
 * Find the Job currently backing one active shell call.
 * @param {any} jobs - DSH jobs registry.
 * @param {{ toolName: string, arguments: unknown, startedAt: number, sessionId: string }} record - active call.
 * @returns {any | undefined} matching job view.
 */
export function findLiveJob(jobs, record) {
  if (record.toolName !== 'bash' && record.toolName !== 'pwsh') return undefined
  if (record.arguments === null || typeof record.arguments !== 'object') return undefined
  const command = record.arguments.command
  if (typeof command !== 'string' || command === '') return undefined
  if (jobs === undefined || jobs === null || typeof jobs.list !== 'function') return undefined
  let listed
  try {
    listed = jobs.list(record.sessionId)
  } catch {
    return undefined
  }
  if (!Array.isArray(listed)) return undefined
  let match
  for (const job of listed) {
    if (!matchesLiveJob(record, job)) continue
    if (match === undefined || job.startedAt < match.startedAt) match = job
  }
  return match
}

/**
 * Read one Job's retained output tail without consuming it.
 * @param {any} jobs - DSH jobs registry.
 * @param {string} jobId - matched Job id.
 * @param {string} sessionId - owning Session, used as the registry read fence.
 * @param {number} [maxChars] - live tail cap; defaults to MAX_LIVE_OUTPUT_CHARS.
 * @returns {{ text: string, truncated: boolean } | undefined} bounded output when readable.
 */
export function readJobOutput(jobs, jobId, sessionId, maxChars = MAX_LIVE_OUTPUT_CHARS) {
  const limit = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : MAX_LIVE_OUTPUT_CHARS
  if (jobs === undefined || jobs === null || typeof jobs.readAt !== 'function') return undefined
  let read
  try {
    read = jobs.readAt(jobId, 0, sessionId)
  } catch {
    return undefined
  }
  const text = Array.isArray(read?.chunks) ? read.chunks.map(chunk => chunk?.text ?? '').join('') : ''
  if (text.length > limit) {
    return { text: text.slice(text.length - limit), truncated: true }
  }
  return { text, truncated: read?.lossy === true }
}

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
  const jobs = typeof ctx?.get === 'function' ? ctx.get('jobs') : undefined
  if (jobs === undefined || jobs === null) return undefined
  const match = findLiveJob(jobs, record)
  if (match === undefined) return undefined
  return readJobOutput(jobs, match.id, record.sessionId, maxChars)
}
