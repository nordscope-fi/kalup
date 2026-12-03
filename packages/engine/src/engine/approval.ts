// The one approval contract: a person at a terminal, --yes for an unprotected target with nothing risky, or
// --approve with the digest of a plan a reviewer saw and a write key only a reviewed CI environment holds. A delete
// needs the person, always. Pure: the command asks the person and passes what it learned.

import { bin } from '../brand.js'
import type { Issue } from '../lib/errors.js'
import { plural } from '../lib/plural.js'
import { sanitize } from '../lib/sanitize.js'
import type { Plan, Risk } from '../plan/types.js'
import { hasEffect } from './digest.js'
import type { Policy } from './policy.js'

export type ApprovalMode = 'terminal' | 'yes' | 'approve'

export interface ApprovalRequest {
  /** `--approve <writesHash>`. */
  approve?: string
  /** The command a person runs at a terminal: `kalup apply <plan-file>`, or the direct form for a plan made now. */
  command: string
  /** How the write key was resolved: from the process environment only, and from a variable of its own. */
  credential: { envOnly: boolean; separate: boolean }
  /**
   * The risk of each effect step, by step id. Before the lock it is the plan's stated risk; apply then derives it with
   * trusted code and refuses a plan that states less (E_PLAN_RISK), so a stated risk never lets --yes pass more.
   */
  derived: Record<string, Risk>
  /** A person is at a terminal: stdin and stderr are terminals, no --json, CI unset. */
  interactive: boolean
  plan: Pick<Plan, 'steps' | 'writesHash'>
  policy: Pick<Policy, 'protected' | 'yesLimit'>
  /**
   * For a plan made now, the command that saves it for review instead: `kalup plan --target <name> --out`. Without a
   * terminal, when --yes would cover the plan, the fix offers that route.
   */
  save?: string
  target: string
  /** `--yes`. */
  yes: boolean
}

export type Approval = { mode: ApprovalMode } | { refuse: Issue }

// How many steps a refusal names before it counts the rest.
const NAMED = 5

/**
 * The effect steps only a person at a terminal approves: every delete, and every step that is destructive or that
 * takeover labels, such as an update that removes options only the portal holds.
 */
export function destructiveSteps(steps: Plan['steps'], derived: Record<string, Risk> = {}): Plan['steps'] {
  return steps
    .filter(hasEffect)
    .filter(
      (s) => s.action === 'delete' || (derived[s.id] ?? s.risk) === 'destructive' || s.labels?.includes('takeover'),
    )
}

/**
 * Which approval covers the plan's effects, or why none does. E_APPROVE_MISMATCH is exit 1; every other refusal is
 * exit 4 with humanRequired, and its fix names the command for a person at a terminal, never --approve.
 */
export function decideApproval(request: ApprovalRequest): Approval {
  const { approve, command, interactive, plan, yes } = request
  const effects = plan.steps.filter(hasEffect)
  const destructive = destructiveSteps(plan.steps, request.derived)
  const person = `ask the user to run ${command} in a terminal, where they confirm it`
  if (destructive.length > 0) {
    const what = destructiveText(destructive)
    if (yes || approve !== undefined) {
      const flag = yes ? '--yes' : '--approve'
      return refuse(
        `Deleting needs a person at a terminal: this plan ${what}, and ${flag} never covers a delete.`,
        `${person} and type the target name and the number of destructive steps`,
      )
    }
    if (interactive) {
      return { mode: 'terminal' }
    }
    return refuse(
      `Deleting needs a person at a terminal, and there is none here (no terminal, --json, or CI set): this plan ${what}.`,
      `${person} and type the target name and the number of destructive steps`,
    )
  }
  if (approve !== undefined) {
    if (approve !== plan.writesHash) {
      return {
        refuse: {
          code: 'E_APPROVE_MISMATCH',
          message:
            'The digest given to --approve is not the writesHash of this plan: the plan changed after the review, or the digest belongs to another plan. Nothing was written.',
          fix: `review this plan again; a person can apply it with ${command} in a terminal`,
        },
      }
    }
    if (!(request.credential.envOnly && request.credential.separate)) {
      return refuse(
        '--approve needs a write key that only the reviewed CI environment holds: a credentials.write of its own, read from the process environment only.',
        `give the target credentials.write with a variable only the reviewed CI environment holds, or ${person}`,
        'E_APPROVE_CREDENTIAL',
      )
    }
    return { mode: 'approve' }
  }
  if (yes) {
    const why = yesRefusal(request, effects)
    return why === undefined ? { mode: 'yes' } : refuse(`--yes does not cover this plan: ${why}.`, person)
  }
  if (interactive) {
    return { mode: 'terminal' }
  }
  return refuse(
    `Applying needs approval from a person at a terminal, and there is none here (no terminal, --json, or CI set): this plan has ${plural(effects.length, 'step')} to apply.`,
    `${person}${yesRefusal(request, effects) === undefined ? reviewedRoute(request) : ''}`,
  )
}

// When --yes would cover the plan, the route that applies exactly the plan a person reviewed: a saved plan file with
// --yes, which apply checks against its digest. Never `apply --target <name> --yes`, which approves a plan made then.
function reviewedRoute(request: ApprovalRequest): string {
  if (request.save === undefined) {
    return `, or to review the plan and run ${request.command} --yes`
  }
  return `; or run ${request.save} and show the user the plan, then ask them to review it and run ${bin} apply <plan-file> --yes`
}

// What a plan's destructive steps do, in a few words: the deletes, then the steps that remove options.
function destructiveText(steps: Plan['steps']): string {
  const deletes = steps.filter((s) => s.action === 'delete').length
  const removals = steps.length - deletes
  return [
    ...(deletes > 0 ? [`deletes ${plural(deletes, 'resource')}`] : []),
    ...(removals > 0 ? [`removes options from ${plural(removals, 'property', 'properties')}`] : []),
  ].join(' and ')
}

// The first condition of --yes that fails: the target is protected or sets yesLimit: 0, a step is risky or
// destructive, or there are more than yesLimit writes, adoptions and releases. A base-only update writes nothing and
// does not count.
function yesRefusal(request: ApprovalRequest, effects: Plan['steps']): string | undefined {
  const limit = request.policy.yesLimit
  if (request.policy.protected) {
    return `target ${sanitize(request.target)} is protected, and a protected target needs a person at a terminal`
  }
  if (limit === 0) {
    return `target ${sanitize(request.target)} sets yesLimit: 0, which turns --yes off`
  }
  const risky = effects.filter((s) => {
    const risk = request.derived[s.id] ?? s.risk
    return risk === 'risky' || risk === 'destructive'
  })
  if (risky.length > 0) {
    const named = risky.slice(0, NAMED).map((s) => `${s.id} (${request.derived[s.id] ?? s.risk})`)
    const more = risky.length > NAMED ? ` and ${risky.length - NAMED} more` : ''
    return `${named.join(', ')}${more} ${risky.length === 1 ? 'is' : 'are'} not safe`
  }
  const counted = effects.filter((s) => s.action !== 'update' || (s.changes ?? []).length > 0)
  if (counted.length > limit) {
    return `it has ${counted.length} writes, adoptions and releases, and --yes covers at most ${limit} on target ${sanitize(request.target)} (yesLimit)`
  }
  return undefined
}

function refuse(message: string, fix: string, code: Issue['code'] = 'E_APPROVAL_REQUIRED'): Approval {
  return { refuse: { code, message, fix, humanRequired: true } }
}
