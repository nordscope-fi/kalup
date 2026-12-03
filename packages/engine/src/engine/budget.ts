// What apply weighs against the daily API limit before its first write (E_BUDGET): the reads it made, and per step
// that writes the read before it, the write and every read-back poll the read-back window allows; per stage order
// write a move and a read per stage; then a margin for the waits and retries no estimate sees.
import type { Plan } from '../plan/types.js'
import { runOrder } from './apply-check.js'

/** The share added on top of the counted calls, and the fewest calls it adds. */
const MARGIN = 0.1
const MARGIN_MIN = 5

/** The read-back's poll delays: 250 ms, doubling, at most 8 s. Apply's settle sleeps these between polls. */
export function pollDelay(attempt: number): number {
  return Math.min(250 * 2 ** attempt, 8000)
}

/** The most read-back polls one step makes within `readBackMs`: the first read, and one after each delay that fits. */
export function pollsWithin(readBackMs: number): number {
  let polls = 1
  let waited = 0
  for (let attempt = 0; waited < readBackMs; attempt += 1) {
    waited += pollDelay(attempt)
    polls += 1
  }
  return polls
}

/**
 * The most calls apply may make for `plan`, `reads` already made included. Every step runOrder gives counts, a custom
 * object create's display step too. A step whose changes reorder stages may move each stage the order names, reading
 * the pipeline after each move.
 */
export function applyEstimate(plan: Pick<Plan, 'steps'>, reads: number, readBackMs: number): number {
  const writing = runOrder(plan).filter(
    (s) => s.action === 'create' || s.action === 'delete' || (s.changes ?? []).length > 0,
  )
  const perWrite = 2 + pollsWithin(readBackMs)
  const moves = writing
    .flatMap((s) => s.changes ?? [])
    .filter((c) => c.unit === 'stages')
    .reduce((sum, c) => sum + 2 * ((c.after as string[] | undefined)?.length ?? 0), 0)
  const counted = reads + perWrite * writing.length + moves
  return counted + Math.max(MARGIN_MIN, Math.ceil(counted * MARGIN))
}
