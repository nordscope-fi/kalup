import { expect, test } from 'vitest'
import { readRecords, recordCheck, recordIssues } from '../../src/engine/records.js'
import { createHttp } from '../../src/lib/http.js'
import { fakeFetch, jsonResponse } from '../support/testing.js'

const rate = {
  'x-hubspot-ratelimit-max': '100',
  'x-hubspot-ratelimit-remaining': '99',
  'x-hubspot-ratelimit-interval-milliseconds': '10000',
}

function http(...responses: Response[]) {
  const fake = fakeFetch(...responses)
  return {
    calls: fake.calls,
    http: createHttp({ key: 'kalup-test-secret-9f2c', fetch: fake.fetch, warn: () => undefined }),
  }
}

const body = {
  hubspotDefinedObjectTypes: [
    { objectTypeId: '0-2', pluralLabel: 'Companies', limit: 15_000_000, usage: 94 },
    { objectTypeId: '0-1', pluralLabel: 'Contacts', limit: 0, usage: 133 },
  ],
  customObjectTypes: {
    overallLimit: 1_500_000,
    overallUsage: 8,
    byObjectType: [
      { objectTypeId: '2-4242001', pluralLabel: 'Orchards', usage: 1 },
      { objectTypeId: '2-4242002', pluralLabel: 'Harvests', usage: 7 },
    ],
  },
}

test('readRecords adds up the standard objects and the custom overall usage, by type ID', async () => {
  const { http: client, calls } = http(jsonResponse(200, body, rate))
  const reading = await readRecords(client)
  expect(calls.map((c) => c.url)).toEqual(['https://api.hubapi.com/crm/limits/2026-09/records'])
  expect(reading).toEqual({
    status: 'read',
    usage: 235,
    byObjectType: [
      { objectTypeId: '0-1', label: 'Contacts', usage: 133 },
      { objectTypeId: '0-2', label: 'Companies', usage: 94 },
      { objectTypeId: '2-4242001', label: 'Orchards', usage: 1, custom: true },
      { objectTypeId: '2-4242002', label: 'Harvests', usage: 7, custom: true },
    ],
  })
})

test('a portal without custom objects counts the standard objects alone', async () => {
  const { http: client } = http(jsonResponse(200, { hubspotDefinedObjectTypes: body.hubspotDefinedObjectTypes }, rate))
  expect(await readRecords(client)).toMatchObject({ status: 'read', usage: 227 })
})

test('a refused reading, or one without the standard object list, is unreadable', async () => {
  const refused = http(jsonResponse(403, { status: 'error', category: 'MISSING_SCOPES', message: 'no' }, rate))
  expect(await readRecords(refused.http)).toEqual({ status: 'unreadable', issue: 'E_SCOPE' })
  const shapeless = http(jsonResponse(200, { customObjectTypes: { overallUsage: 'many' } }, rate))
  expect(await readRecords(shapeless.http)).toEqual({ status: 'unreadable', issue: 'E_HTTP' })
})

test.each([
  ['a standard entry without integer usage', { hubspotDefinedObjectTypes: [{ objectTypeId: '0-1', usage: '133' }] }],
  ['a standard entry without a type ID', { hubspotDefinedObjectTypes: [{ objectTypeId: 7, usage: 3 }] }],
  ['a null standard entry', { hubspotDefinedObjectTypes: [null] }],
  [
    'a malformed custom entry',
    { hubspotDefinedObjectTypes: [], customObjectTypes: { overallUsage: 1, byObjectType: [{ usage: 1 }] } },
  ],
  [
    'custom entries without overallUsage',
    {
      hubspotDefinedObjectTypes: [],
      customObjectTypes: { overallUsage: null, byObjectType: [{ objectTypeId: '2-1', usage: 1 }] },
    },
  ],
])('%s makes the reading unreadable, never a short count', async (_, answer) => {
  const { http: client } = http(jsonResponse(200, answer, rate))
  expect(await readRecords(client)).toEqual({ status: 'unreadable', issue: 'E_HTTP' })
})

test('no overallUsage with no custom object listed counts 0, and the per-object limit is never used', async () => {
  const answer = {
    hubspotDefinedObjectTypes: [{ objectTypeId: '0-1', limit: 0, usage: 5 }],
    customObjectTypes: { overallLimit: 0, overallUsage: null, byObjectType: [] },
  }
  const { http: client } = http(jsonResponse(200, answer, rate))
  expect(await readRecords(client)).toEqual({
    status: 'read',
    usage: 5,
    byObjectType: [{ objectTypeId: '0-1', usage: 5 }],
  })
})

test('a cap of 0 or less from another host warns nothing rather than a NaN share', () => {
  const read = { status: 'read' as const, usage: 0, byObjectType: [] }
  expect(recordIssues({ ...read, cap: 0, warnAt: 0.8 }, 'production')).toEqual([])
  expect(recordIssues({ ...read, usage: 5, cap: -1, warnAt: 0.8 }, 'production')).toEqual([])
})

test('recordIssues warns from warnAt, says when the count is over the cap, and is quiet below', () => {
  const settings = (cap: number, warnAt = 0.8) => ({ headroom: 'warn' as const, waits: 10, records: { cap, warnAt } })
  const read = { status: 'read' as const, usage: 30_000, byObjectType: [] }
  expect(recordIssues(recordCheck(read, settings(25_000)), 'production')).toEqual([
    {
      code: 'W_RECORD_CAP',
      message:
        'HubSpot counts 30000 records, 120% of the record cap of 25000 set under targets.production.limits.records: over the cap',
      fix: 'remove or archive records before you import more, or raise cap there if the subscription holds more',
    },
  ])
  expect(recordIssues(recordCheck(read, settings(250_000)), 'production')).toEqual([])
  expect(recordIssues(recordCheck(read, settings(32_000, 0.9)), 'production')).toMatchObject([{ code: 'W_RECORD_CAP' }])
  // Without a cap nothing is checked.
  expect(recordCheck(read, { headroom: 'warn', waits: 10 })).toBeUndefined()
  expect(recordIssues(undefined, 'production')).toEqual([])
  const refused = recordCheck({ status: 'unreadable', issue: 'E_SCOPE' }, settings(25_000))
  expect(recordIssues(refused, 'production')).toEqual([
    {
      code: 'W_LIMIT_UNREADABLE',
      message:
        "HubSpot's record count reading answered 403, so the record cap of 25000 set under targets.production.limits.records could not be checked",
      fix: 'add a crm.objects.<object>.read scope, such as crm.objects.companies.read, to the key',
    },
  ])
})
