// A cancel that arrives while a write waits for rate-limit capacity: the write client checks the signal again right
// before the request goes out, so nothing is sent after the cancel.
import { expect, test } from 'vitest'
import { executePlan } from '../../src/engine/apply.js'
import { guardPortal } from '../../src/lib/guard.js'
import {
  type Bucket,
  createBucket,
  createWriteHttp,
  MILESTONE_3_WRITES,
  type WriteHttpClient,
  type WriteRequest,
} from '../../src/lib/http.js'
import type { PortalSim } from '../support/portal-sim.js'
import { harness, key, loadProject, planOn, portalId, request, simPortal } from './apply-harness.js'

/**
 * A write client whose bucket, when a write of `type` asks for capacity, waits a moment and gets the cancel during
 * that wait, as SIGINT would arrive while apply waits out HubSpot's window.
 */
async function pacedClient(
  sim: PortalSim,
  type: WriteRequest['type'],
  controller: AbortController,
): Promise<WriteHttpClient> {
  const real = createBucket()
  let writing: string | undefined
  const bucket: Bucket = {
    get dailyRemaining() {
      return real.dailyRemaining
    },
    set dailyRemaining(value) {
      real.dailyRemaining = value
    },
    observe: (headers, warn) => real.observe(headers, warn),
    saturate: () => real.saturate(),
    take: async () => {
      await real.take()
      if (writing === type) {
        await new Promise((resolve) => setTimeout(resolve, 1))
        controller.abort()
      }
    },
  }
  const http = createWriteHttp({
    key,
    fetch: sim.fetch,
    allow: MILESTONE_3_WRITES,
    warn: () => undefined,
    timeoutMs: 50,
    bucket,
  })
  await guardPortal(http, { name: 'sandbox', portalId, variable: 'HUBSPOT_SANDBOX_KEY' })
  const { send } = http
  http.send = async (req, guard) => {
    writing = req.type
    try {
      return await send(req, guard)
    } finally {
      writing = undefined
    }
  }
  return http
}

test('a cancel while a property create waits for capacity sends nothing more', async () => {
  const sim = simPortal()
  const controller = new AbortController()
  const plan = await planOn(sim, loadProject())
  const http = await pacedClient(sim, 'property', controller)
  const h = await harness(sim, { http, signal: controller.signal })
  const before = sim.writes().length
  const applied = await executePlan(request(plan), h.deps)
  expect(controller.signal.aborted).toBe(true)
  const writes = sim.writes().slice(before)
  expect(writes.filter((w) => w.path.includes('/groups'))).toHaveLength(1)
  expect(writes.filter((w) => !w.path.includes('/groups'))).toEqual([])
  expect(applied.data.steps.find((s) => s.address === 'property:companies/soil_ph')).toMatchObject({
    outcome: 'not-run',
    issue: 'E_CANCELLED',
  })
  expect(applied.issues.map((i) => i.code)).toContain('E_CANCELLED')
})
