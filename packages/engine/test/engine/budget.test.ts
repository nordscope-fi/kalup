import { expect, test } from 'vitest'
import { applyEstimate, pollsWithin } from '../../src/engine/budget.js'
import type { PlanStep } from '../../src/plan/types.js'

const step = (id: string, address: string, extra: Partial<PlanStep>): PlanStep =>
  ({ id, address, action: 'update', risk: 'safe', expect: {}, ...extra }) as PlanStep

test('pollsWithin counts the first read-back and one after each delay that fits the window', () => {
  // 250, 500, 1000, 2000, 4000, then 8000 at most: 60 s holds 12 delays.
  expect(pollsWithin(60_000)).toBe(13)
  expect(pollsWithin(0)).toBe(1)
  expect(pollsWithin(250)).toBe(2)
})

test('the estimate counts the read, the write and every poll per write, stage moves with their reads, and a margin', () => {
  const label = { unit: 'label', op: 'set', class: 'config-change', before: 'A', after: 'B' } as const
  const plan = {
    steps: [
      step('s1', 'property:companies/plot_rows', { changes: [label] }),
      step('s2', 'property:companies/soil', { action: 'create', desired: {} }),
      step('s3', 'pipeline:deals/wholesale', {
        changes: [
          { unit: 'stages', op: 'set', class: 'config-change', before: ['a', 'b', 'c'], after: ['c', 'b', 'a'] },
        ],
      }),
      step('s4', 'property:companies/quiet', { changes: [] }),
    ],
  }
  // 10 reads + 3 writes x (2 + 13 polls) + 3 stages x 2 = 61, plus 10% (at least 5) = 68.
  expect(applyEstimate(plan, 10, 60_000)).toBe(68)
  // A small plan still gets the fewest margin calls.
  expect(applyEstimate({ steps: [step('s1', 'property:companies/plot_rows', { changes: [label] })] }, 2, 0)).toBe(10)
})
