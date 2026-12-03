// The one approval contract, row by row: a person at a terminal, --yes, --approve, and the refusals.

import { expect, test } from 'vitest'
import { type ApprovalRequest, decideApproval } from '../../src/engine/approval.js'
import { YES_LIMIT } from '../../src/engine/policy.js'
import type { PlanStep, Risk } from '../../src/plan/types.js'

const hash = `sha256:${'a'.repeat(64)}`
/** The fix of a refusal only a person can clear: the command they run at a terminal. */
const person = expect.stringContaining('run kalup apply plan.json in a terminal')

function step(id: string, action: PlanStep['action'], risk: Risk = 'safe', changes = action !== 'update'): PlanStep {
  return {
    id,
    address: `property:companies/p_${id}`,
    action,
    risk,
    transport: 'public-api',
    title: id,
    expect: { exists: action !== 'create' },
    ...(action === 'update' && changes
      ? { changes: [{ unit: 'label', class: 'config-change', op: 'set', before: 'A', after: 'B' }] }
      : {}),
    ...(action === 'update' && !changes ? { baseUnits: ['label'] } : {}),
  } as PlanStep
}

function request(steps: PlanStep[], extra: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    command: 'kalup apply plan.json',
    credential: { envOnly: false, separate: false },
    derived: Object.fromEntries(steps.map((s) => [s.id, s.risk])),
    interactive: false,
    plan: { steps, writesHash: hash },
    policy: { protected: false, yesLimit: YES_LIMIT },
    target: 'sandbox',
    yes: false,
    ...extra,
  }
}

const deletes = [step('s1', 'create'), step('s2', 'delete', 'destructive')]

test.each([
  ['--yes', { yes: true }, '--yes never covers a delete'],
  ['--approve', { approve: hash, credential: { envOnly: true, separate: true } }, '--approve never covers a delete'],
  ['no terminal', {}, 'there is none here'],
])('a delete needs a person at a terminal: %s is refused, exit 4', (_name, extra, text) => {
  const decided = decideApproval(request(deletes, extra))
  expect(decided).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', humanRequired: true } })
  const { refuse } = decided as { refuse: { fix: string; message: string } }
  expect(refuse.message).toContain('Deleting needs a person at a terminal')
  expect(refuse.message).toContain(text)
  expect(refuse.fix).toContain('the number of destructive steps')
})

test('a delete at a terminal is the terminal mode', () => {
  expect(decideApproval(request(deletes, { interactive: true }))).toEqual({ mode: 'terminal' })
})

test('--approve with another digest is E_APPROVE_MISMATCH, exit 1, and names no flag in the fix', () => {
  const decided = decideApproval(
    request([step('s1', 'create')], {
      approve: `sha256:${'b'.repeat(64)}`,
      credential: { envOnly: true, separate: true },
    }),
  )
  expect(decided).toMatchObject({ refuse: { code: 'E_APPROVE_MISMATCH' } })
  expect((decided as { refuse: { humanRequired?: boolean } }).refuse.humanRequired).toBeUndefined()
})

test.each([[{ envOnly: false, separate: true }], [{ envOnly: true, separate: false }]])(
  '--approve with a write key not held apart is E_APPROVE_CREDENTIAL: %j',
  (credential) => {
    const decided = decideApproval(request([step('s1', 'create')], { approve: hash, credential }))
    expect(decided).toMatchObject({ refuse: { code: 'E_APPROVE_CREDENTIAL', humanRequired: true } })
  },
)

test('--approve with the digest and a separate environment key covers a protected target and a risky step', () => {
  const steps = [step('s1', 'update', 'risky')]
  const decided = decideApproval(
    request(steps, {
      approve: hash,
      credential: { envOnly: true, separate: true },
      policy: { protected: true, yesLimit: YES_LIMIT },
    }),
  )
  expect(decided).toEqual({ mode: 'approve' })
})

test('--yes covers an unprotected target with nothing risky, at a terminal or without one', () => {
  const steps = [step('s1', 'create'), step('s2', 'update'), step('s3', 'release')]
  expect(decideApproval(request(steps, { yes: true }))).toEqual({ mode: 'yes' })
  expect(decideApproval(request(steps, { yes: true, interactive: true }))).toEqual({ mode: 'yes' })
})

test('--yes on a protected target is refused, exit 4, naming why', () => {
  const decided = decideApproval(
    request([step('s1', 'create')], { yes: true, policy: { protected: true, yesLimit: YES_LIMIT } }),
  )
  expect(decided).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', humanRequired: true, fix: person } })
  expect((decided as { refuse: { message: string } }).refuse.message).toContain('target sandbox is protected')
})

test('--yes with a step derived risky is refused, even when the plan states it safe', () => {
  const steps = [step('s1', 'update'), step('s2', 'update', 'risky')]
  const stated = decideApproval(request(steps, { yes: true }))
  expect((stated as { refuse: { message: string } }).refuse.message).toContain('s2 (risky) is not safe')
  const derived = decideApproval(request([step('s1', 'update')], { yes: true, derived: { s1: 'risky' } }))
  expect(derived).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED' } })
})

test(`--yes covers at most ${YES_LIMIT} writes, adoptions and releases; base-only updates do not count`, () => {
  const writes = (n: number) => Array.from({ length: n }, (_, i) => step(`s${i + 1}`, i % 2 ? 'adopt' : 'create'))
  expect(decideApproval(request(writes(YES_LIMIT), { yes: true }))).toEqual({ mode: 'yes' })
  const based = [...writes(YES_LIMIT), ...Array.from({ length: 5 }, (_, i) => step(`b${i}`, 'update', 'safe', false))]
  expect(decideApproval(request(based, { yes: true }))).toEqual({ mode: 'yes' })
  const over = decideApproval(request(writes(YES_LIMIT + 1), { yes: true }))
  expect((over as { refuse: { message: string } }).refuse.message).toContain('it has 26 writes')
})

test("a target's yesLimit replaces the default, and yesLimit: 0 turns --yes off", () => {
  const writes = (n: number) => Array.from({ length: n }, (_, i) => step(`s${i + 1}`, 'create'))
  const policy = { protected: false, yesLimit: 200 }
  expect(decideApproval(request(writes(200), { yes: true, policy }))).toEqual({ mode: 'yes' })
  const over = decideApproval(request(writes(201), { yes: true, policy }))
  expect((over as { refuse: { message: string } }).refuse.message).toMatchInlineSnapshot(
    `"--yes does not cover this plan: it has 201 writes, adoptions and releases, and --yes covers at most 200 on target sandbox (yesLimit)."`,
  )
  const off = decideApproval(request(writes(1), { yes: true, policy: { protected: false, yesLimit: 0 } }))
  expect(off).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', humanRequired: true, fix: person } })
  expect((off as { refuse: { message: string } }).refuse.message).toContain('sets yesLimit: 0, which turns --yes off')
})

test('an update takeover removes options from needs a person at a terminal, like a delete', () => {
  const removal = {
    ...step('s1', 'update', 'destructive'),
    labels: ['takeover' as const],
    changes: [{ unit: 'options[gold]', class: 'remove' as const, op: 'remove' as const, before: {}, after: null }],
  }
  for (const extra of [{ yes: true }, { approve: hash, credential: { envOnly: true, separate: true } }, {}]) {
    const decided = decideApproval(request([removal], extra))
    expect(decided).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', humanRequired: true } })
    expect((decided as { refuse: { message: string } }).refuse.message).toContain(
      'this plan removes options from 1 property',
    )
  }
  // The label alone is enough, whatever risk a forged plan states.
  const stated = decideApproval(request([{ ...removal, risk: 'risky' }], { yes: true }))
  expect(stated).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED' } })
  expect(decideApproval(request([removal], { interactive: true }))).toEqual({ mode: 'terminal' })
})

test('a person at a terminal covers any plan; with no terminal and no flag the command for a person is the fix', () => {
  const steps = [step('s1', 'update', 'risky')]
  expect(
    decideApproval(request(steps, { interactive: true, policy: { protected: true, yesLimit: YES_LIMIT } })),
  ).toEqual({
    mode: 'terminal',
  })
  const refused = decideApproval(request(steps))
  expect(refused).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', fix: person, humanRequired: true } })
  expect(refused).toMatchInlineSnapshot(`
    {
      "refuse": {
        "code": "E_APPROVAL_REQUIRED",
        "fix": "ask the user to run kalup apply plan.json in a terminal, where they confirm it",
        "humanRequired": true,
        "message": "Applying needs approval from a person at a terminal, and there is none here (no terminal, --json, or CI set): this plan has 1 step to apply.",
      },
    }
  `)
})

test('no fix ever suggests --approve', () => {
  const cases: Partial<ApprovalRequest>[] = [
    {},
    { yes: true, policy: { protected: true, yesLimit: YES_LIMIT } },
    { approve: `sha256:${'c'.repeat(64)}`, credential: { envOnly: true, separate: true } },
    { approve: hash },
  ]
  for (const extra of cases) {
    const decided = decideApproval(request([step('s1', 'update', 'risky')], extra))
    expect(JSON.stringify(decided)).not.toContain('--approve <')
    expect(decided).not.toMatchObject({ refuse: { fix: expect.stringContaining('--approve') } })
  }
})

test('with no terminal, a plan --yes would cover also gets the reviewed route: a saved plan applied with --yes', () => {
  const steps = [step('s1', 'create')]
  const file = decideApproval(request(steps))
  expect((file as { refuse: { fix: string } }).refuse.fix).toBe(
    'ask the user to run kalup apply plan.json in a terminal, where they confirm it, or to review the plan and run kalup apply plan.json --yes',
  )
  const now = decideApproval(
    request(steps, { command: 'kalup apply --target sandbox', save: 'kalup plan --target sandbox --out' }),
  )
  expect(now).toMatchObject({ refuse: { code: 'E_APPROVAL_REQUIRED', humanRequired: true } })
  expect((now as { refuse: { fix: string } }).refuse.fix).toBe(
    'ask the user to run kalup apply --target sandbox in a terminal, where they confirm it; or run kalup plan --target sandbox --out and show the user the plan, then ask them to review it and run kalup apply <plan-file> --yes',
  )
})

test.each([
  ['a risky step', [step('s1', 'update', 'risky')], YES_LIMIT, false],
  ['a protected target', [step('s1', 'create')], YES_LIMIT, true],
  ['more writes than yesLimit', [step('s1', 'create'), step('s2', 'create')], 1, false],
])(
  'with no terminal, a plan --yes would not cover gets only the terminal route: %s',
  (_name, steps, yesLimit, guarded) => {
    const decided = decideApproval(
      request(steps, { save: 'kalup plan --target sandbox --out', policy: { protected: guarded, yesLimit } }),
    )
    expect((decided as { refuse: { fix: string } }).refuse.fix).toBe(
      'ask the user to run kalup apply plan.json in a terminal, where they confirm it',
    )
  },
)
