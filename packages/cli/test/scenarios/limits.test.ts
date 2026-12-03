// Scenario: the limits settings and HubSpot's limits. `limits: { headroom: 'block' }` blocks the creates past a limit's
// room in address order where the default only warns; `limits: { records: { cap } }` has plan and status count the
// portal's records against the cap and warn near it, never blocking a configuration write; `limits: { waits }` caps the
// rate-limit waits of one apply step. A list HubSpot pages stops the command with E_INCOMPLETE, a read-back that meets
// a missing scope stops at once, and the daily budget counts the read-back polls.
import type { Plan } from '@kalup/engine'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fault } from '../../../engine/test/support/portal-sim.js'
import type { StatusData } from '../../src/commands/status.js'
import { cli, parseEnvelope } from '../../src/commands/testing.js'
import {
  apply,
  companies,
  configFile,
  edit,
  environment,
  HIVE_COUNT,
  HONEY_GRADE,
  honeyGrade,
  onFakeTime,
  portal,
  project,
  savePlan,
} from './harness.js'

beforeEach(() => {
  environment()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const nearlyFull = { customProperties: { overallLimit: 1000, overallUsage: 999, byObjectType: [] } }

function limitsOn(dir: string, limits: string): void {
  edit(dir, configFile, '      credentials:', `      limits: ${limits},\n      credentials:`)
}

test('a limit with room for fewer creates warns by default, and under headroom block blocks the later address', async () => {
  portal({ limits: nearlyFull })
  const dir = project({ properties: `${HIVE_COUNT}${HONEY_GRADE}` })
  const warned = parseEnvelope<Plan>((await cli(dir, 'plan', '--json')).stdout)
  expect(warned.data?.steps.filter((s) => s.risk === 'blocked')).toEqual([])
  expect(warned.issues.map((i) => i.code)).toContain('W_LIMIT_HEADROOM')

  limitsOn(dir, "{ headroom: 'block' }")
  const out = await cli(dir, 'plan', '--json')
  expect(out.exitCode, out.stderr).toBe(0)
  const blocked = parseEnvelope<Plan>(out.stdout)
  // hive_count comes first in address order and takes the one place left.
  const steps = blocked.data?.steps.map((s) => [s.address, s.risk, s.blocked?.reason])
  expect(steps).toContainEqual([honeyGrade, 'blocked', 'limit'])
  expect(steps).toContainEqual(['property:companies/hive_count', 'safe', undefined])
  expect(blocked.issues.map((i) => i.code)).not.toContain('W_LIMIT_HEADROOM')
  const text = await cli(dir, 'plan')
  expect(text.stdout).toContain('room for 1 more, which the creates before it in address order take')
})

test('the top-level limits apply to every target, and a target states its own over them', async () => {
  portal({ limits: nearlyFull })
  const dir = project({ properties: `${HIVE_COUNT}${HONEY_GRADE}` })
  edit(dir, configFile, '  objects: {', "  limits: { headroom: 'block' },\n  objects: {")
  const top = parseEnvelope<Plan>((await cli(dir, 'plan', '--json')).stdout)
  expect(top.data?.counts.blocked).toBe(1)
  limitsOn(dir, "{ headroom: 'warn' }")
  const own = parseEnvelope<Plan>((await cli(dir, 'plan', '--json')).stdout)
  expect(own.data?.counts.blocked).toBe(0)
})

test('a record cap in the top-level limits is E_SETTING_LEVEL, and a bad headroom value E_SETTING_VALUE', async () => {
  portal()
  const dir = project()
  edit(dir, configFile, '  objects: {', '  limits: { records: { cap: 25000 } },\n  objects: {')
  const level = await cli(dir, 'validate', '--json')
  expect(level.exitCode).toBe(3)
  expect(parseEnvelope(level.stdout).issues.map((i) => i.code)).toEqual(['E_SETTING_LEVEL'])
  edit(dir, configFile, '  limits: { records: { cap: 25000 } },\n', "  limits: { headroom: 'blocks' },\n")
  const value = await cli(dir, 'validate', '--json')
  expect(parseEnvelope(value.stdout).issues).toMatchObject([
    { code: 'E_SETTING_VALUE', fix: "did you mean 'block'? write 'warn' or 'block'" },
  ])
})

const records = {
  hubspotDefinedObjectTypes: [
    { objectTypeId: '0-1', singularLabel: 'Contact', pluralLabel: 'Contacts', limit: 15_000_000, usage: 15_000 },
    { objectTypeId: '0-2', singularLabel: 'Company', pluralLabel: 'Companies', limit: 15_000_000, usage: 5000 },
    { objectTypeId: '0-3', singularLabel: 'Deal', pluralLabel: 'Deals', limit: 15_000_000, usage: 900 },
  ],
  customObjectTypes: {
    overallLimit: 1_500_000,
    overallUsage: 100,
    overallPercentage: 0,
    byObjectType: [{ objectTypeId: '2-7700100', singularLabel: 'Hive', pluralLabel: 'Hives', usage: 100 }],
  },
}

test('a record cap has plan and status count the records and warn W_RECORD_CAP from warnAt, writing nothing', async () => {
  const sim = portal({ limits: { records } })
  const dir = project()
  // Without a cap the record count is never read.
  await cli(dir, 'plan', '--json')
  expect(sim.log.some((r) => r.path === '/crm/limits/2026-09/records')).toBe(false)

  limitsOn(dir, '{ records: { cap: 25000 } }')
  const out = await cli(dir, 'plan', '--json')
  expect(out.exitCode, out.stderr).toBe(0)
  const planned = parseEnvelope<Plan>(out.stdout)
  expect(planned.data?.preflight.records).toEqual({
    status: 'read',
    cap: 25_000,
    warnAt: 0.8,
    usage: 21_000,
    byObjectType: [
      { objectTypeId: '0-1', label: 'Contacts', usage: 15_000 },
      { objectTypeId: '0-2', label: 'Companies', usage: 5000 },
      { objectTypeId: '0-3', label: 'Deals', usage: 900 },
      { objectTypeId: '2-7700100', label: 'Hives', usage: 100, custom: true },
    ],
  })
  expect(planned.issues.find((i) => i.code === 'W_RECORD_CAP')?.message).toBe(
    'HubSpot counts 21000 records, 84% of the record cap of 25000 set under targets.sandbox.limits.records',
  )
  // The plan still creates what config holds: the cap never blocks a configuration write.
  expect(planned.data?.counts.blocked).toBe(0)

  const status = await cli(dir, 'status', '--json')
  const checked = parseEnvelope<StatusData>(status.stdout)
  expect(checked.data?.targets[0]?.records).toMatchObject({ status: 'read', usage: 21_000, cap: 25_000 })
  expect(checked.issues.map((i) => i.code)).toContain('W_RECORD_CAP')
  const text = await cli(dir, 'status')
  expect(text.stdout).toContain('  Records: 21000 of 25000 (84%): Contacts 15000, Companies 5000, Deals 900, Hives 100')
  expect(sim.writes()).toEqual([])

  // Below warnAt nothing warns.
  edit(dir, configFile, '{ records: { cap: 25000 } }', '{ records: { cap: 250000, warnAt: 0.9 } }')
  const quiet = parseEnvelope<Plan>((await cli(dir, 'plan', '--json')).stdout)
  expect(quiet.issues.map((i) => i.code)).not.toContain('W_RECORD_CAP')
})

const secondly = {
  status: 'error',
  policyName: 'TEN_SECONDLY_ROLLING',
  message: 'You have reached your ten secondly limit.',
}

test('limits.waits caps how often one apply step waits out a 429 before the run stops with E_RATE_LIMIT', async () => {
  const sim = portal()
  const dir = project()
  limitsOn(dir, '{ waits: 1 }')
  await savePlan(dir)
  sim.fault({ method: 'POST', path: companies, action: fault.status(429, secondly) })
  const out = await onFakeTime(() => apply(dir, 'plan.json', '--yes', '--json'))
  // The group create before it landed, so the run exits partial.
  expect(out.exitCode).toBe(5)
  expect(out.data?.steps.map((s) => s.outcome)).toEqual(['done', 'not-run'])
  expect(out.issues.find((i) => i.code === 'E_RATE_LIMIT')).toMatchObject({
    message: expect.stringContaining('asked to wait 2 times'),
    fix: expect.stringContaining('limits: { waits }'),
  })
  // The property create's first attempt, then one more after its one wait.
  expect(sim.log.filter((r) => r.method === 'POST' && r.status === 429)).toHaveLength(2)
})

test('a properties list that answers with a next page stops plan and pull with E_INCOMPLETE, writing nothing', async () => {
  const sim = portal()
  const dir = project()
  const paged = { results: [], paging: { next: { after: 'MTAw', link: '?after=MTAw' } } }
  sim.fault({ method: 'GET', path: companies, action: fault.status(200, paged) })
  for (const command of ['plan', 'pull']) {
    // biome-ignore lint/performance/noAwaitInLoops: one command after the other against one simulator
    const out = await cli(dir, command, '--json')
    expect(out.exitCode).toBe(1)
    expect(parseEnvelope(out.stdout).issues.map((i) => i.code)).toContain('E_INCOMPLETE')
  }
  expect(sim.writes()).toEqual([])
})

test('a read-back that meets a missing scope stops at once, and the step is reported unverified', async () => {
  const sim = portal()
  const dir = project()
  await savePlan(dir)
  const scope = { status: 'error', category: 'MISSING_SCOPES', message: 'This app lacks crm.schemas.companies.read.' }
  // The first read of hive_count is the one before the create; the second is the read-back.
  sim.fault({ method: 'GET', path: `${companies}/hive_count`, occurrence: 2, action: fault.status(403, scope) })
  const out = await onFakeTime(() => apply(dir, 'plan.json', '--yes', '--json'))
  expect(out.exitCode).toBe(5)
  expect(out.codes).toEqual(expect.arrayContaining(['W_UNVERIFIED', 'E_SCOPE']))
  expect(sim.log.filter((r) => r.path === `${companies}/hive_count`)).toHaveLength(2)
})

test('the daily budget counts every read-back poll, so a plan that fit three calls a write now stops with E_BUDGET', async () => {
  const sim = portal({ dailyRemaining: 60 })
  const dir = project()
  await savePlan(dir)
  const out = await apply(dir, 'plan.json', '--yes', '--json')
  expect(out.exitCode).toBe(1)
  expect(out.codes).toEqual(['E_BUDGET'])
  expect(sim.writes()).toEqual([])
})
