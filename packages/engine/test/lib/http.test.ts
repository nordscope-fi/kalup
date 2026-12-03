import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { KalupError } from '../../src/lib/errors.js'
import { baseUrl, createHttp, type HttpRequest, HubSpotApiError, portalMidnight } from '../../src/lib/http.js'
import { registry } from '../../src/lib/registry.js'
import { fakeFetch, fixture, jsonResponse } from '../support/testing.js'

const key = 'kalup-test-secret-9f2c'
const fetchWord = /\bfetch\b/
const list: HttpRequest = { type: 'property', path: 'list', params: { objectType: 'companies' } }
const rateHeaders = {
  'x-hubspot-ratelimit-max': '10',
  'x-hubspot-ratelimit-remaining': '0',
  'x-hubspot-ratelimit-interval-milliseconds': '10000',
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-09-22T10:00:00Z'))
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function client(fetch: ReturnType<typeof fakeFetch>['fetch'], warn = vi.fn()) {
  return createHttp({ key, fetch, warn })
}

test('sends a read request with the key as a bearer token and returns JSON', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(200, { results: [{ name: 'billing_status' }] }))
  const http = client(fetch)
  const body = await http.request({ ...list, query: { archived: 'false' } })
  expect(body).toEqual({ results: [{ name: 'billing_status' }] })
  expect(calls).toHaveLength(1)
  expect(calls[0]?.url).toBe('https://api.hubapi.com/crm/properties/2026-09/companies?archived=false')
  expect(calls[0]?.init.method).toBe('GET')
  expect(calls[0]?.init.headers).toEqual({ authorization: `Bearer ${key}`, accept: 'application/json' })
  expect(calls[0]?.init.body).toBeUndefined()
})

test('a 204 resolves to undefined', async () => {
  const { fetch } = fakeFetch(jsonResponse(204))
  await expect(client(fetch).request(list)).resolves.toBeUndefined()
})

// The CLI checks its own sources: only its blueprint source reader fetches, from an https URL, with no key.
test('http.ts is the only engine source that references fetch', () => {
  const src = fileURLToPath(new URL('../../src/', import.meta.url))
  // issues.ts only describes the blueprint source reader's fetch in prose.
  const allowed = new Set(['lib/http.ts', 'issues.ts'])
  const offenders = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !allowed.has(file))
    .filter((file) => fetchWord.test(readFileSync(join(src, file), 'utf8')))
  expect(offenders).toEqual([])
})

test('fakeFetch refuses a request that matches no read-tagged registry path', async () => {
  const { fetch, calls } = fakeFetch()
  const companies = `${baseUrl}/crm/properties/2026-09/companies`
  await expect(fetch(companies, { method: 'POST' })).rejects.toThrow('matches no read-tagged registry path')
  await expect(fetch(`${baseUrl}/crm/objects/2026-09/companies`, { method: 'GET' })).rejects.toThrow('matches no')
  await expect(fetch(companies, { method: 'GET' })).resolves.toHaveProperty('status', 200)
  expect(calls).toHaveLength(1)
})

test('read mode refuses every write-tagged path before sending', async () => {
  const { fetch, calls } = fakeFetch()
  const http = client(fetch)
  const params = { objectType: 'companies', name: 'billing_status' }
  const writes = Object.entries(registry).flatMap(([type, row]) =>
    Object.entries(row.paths)
      .filter(([, endpoint]) => endpoint.tag === 'write')
      .map(([path]) => ({ type, path, params, body: {} }) as HttpRequest),
  )
  await Promise.all(
    writes.map(async (req) => {
      const error = await http.request(req).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(KalupError)
      expect((error as KalupError).issues[0]?.code).toBe('E_WRITE_IN_READ_MODE')
    }),
  )
  expect(writes.length).toBeGreaterThan(0)
  expect(calls).toHaveLength(0)
})

test('429 waits for Retry-After seconds, then retries', async () => {
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { 'retry-after': '2' }),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(1999)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('429 without Retry-After backs off exponentially', async () => {
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json')),
    jsonResponse(429, fixture('errors/rate-limit-secondly.json')),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(249)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(499)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(3)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('a 429 without Retry-After waits out the rolling window HubSpot names instead of backing off', async () => {
  const window = { 'x-hubspot-ratelimit-interval-milliseconds': '3000' }
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), window),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(2999)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('a 429 fills the window the headers named, so no request goes before it moves on', async () => {
  const headers = { ...rateHeaders, 'x-hubspot-ratelimit-remaining': '8' }
  const { fetch, calls } = fakeFetch(
    jsonResponse(200, {}, headers),
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { ...headers, 'retry-after': '1' }),
    jsonResponse(200, {}, headers),
  )
  const http = client(fetch)
  await http.request(list)
  // HubSpot counts 2 of 10, yet after its 429 the next request waits the whole window, not the 1 s Retry-After.
  const pending = http.request(list)
  await vi.advanceTimersByTimeAsync(9999)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(3)
  await pending
})

test('the jitter keeps attempt 0 under 500 ms, so it never overlaps the minimum of attempt 1', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.999)
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json')),
    jsonResponse(429, fixture('errors/rate-limit-secondly.json')),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(498)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(748)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(3)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('a Retry-After that is an HTTP-date falls back to backoff', async () => {
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { 'retry-after': 'Wed, 23 Sep 2026 10:00:00 GMT' }),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(249)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('a 429 with rate headers waits until the rolling window frees a slot, however short the Retry-After', async () => {
  const limited = (headers: Record<string, string>) =>
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { ...rateHeaders, ...headers })
  // Retry-After 2 s, but the 429 fills the 10 s window, so the retry goes out when the window has moved on.
  const fast = fakeFetch(limited({ 'retry-after': '2' }), jsonResponse(200, { results: [] }))
  const first = client(fast.fetch).request(list)
  await vi.advanceTimersByTimeAsync(9999)
  expect(fast.calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(fast.calls).toHaveLength(2)
  await expect(first).resolves.toEqual({ results: [] })
  // Retry-After 1 s, but the window of one request per 4 s frees its slot at 4 s.
  const slow = fakeFetch(
    limited({
      'retry-after': '1',
      'x-hubspot-ratelimit-max': '1',
      'x-hubspot-ratelimit-interval-milliseconds': '4000',
    }),
    jsonResponse(200, { results: [] }),
  )
  const second = client(slow.fetch).request(list)
  await vi.advanceTimersByTimeAsync(3999)
  expect(slow.calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(slow.calls).toHaveLength(2)
  await expect(second).resolves.toEqual({ results: [] })
})

test('429 gives up after three retries with E_RATE_LIMIT', async () => {
  const limited = () => jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { 'retry-after': '1' })
  const { fetch, calls } = fakeFetch(limited(), limited(), limited(), limited())
  const pending = client(fetch)
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(10_000)
  const error = await pending
  expect(error).toBeInstanceOf(HubSpotApiError)
  expect((error as HubSpotApiError).issues[0]?.code).toBe('E_RATE_LIMIT')
  expect((error as HubSpotApiError).status).toBe(429)
  expect(calls).toHaveLength(4)
})

test('a DAILY 429 is not retried and names the portal midnight', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(429, fixture('errors/rate-limit-daily.json')))
  const http = client(fetch)
  http.timeZone = 'Europe/Ljubljana'
  const error = await http.request(list).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(HubSpotApiError)
  const api = error as HubSpotApiError
  expect(api.issues[0]?.code).toBe('E_DAILY_LIMIT')
  expect(api.retryAfter).toBe('2026-09-22T22:00:00.000Z')
  expect(api.category).toBe('RATE_LIMITS')
  expect(api.correlationId).toBe('5e2f1c0a-7b3d-4e8a-9f61-2c4d8b0a1e77')
  expect(calls).toHaveLength(1)
})

test('portalMidnight is the next local midnight as UTC', () => {
  const now = new Date('2026-09-22T10:00:00Z')
  expect(portalMidnight(now, 'UTC')).toBe('2026-09-23T00:00:00.000Z')
  expect(portalMidnight(now, 'Europe/Ljubljana')).toBe('2026-09-22T22:00:00.000Z')
  expect(portalMidnight(now, 'America/New_York')).toBe('2026-09-23T04:00:00.000Z')
})

test('5xx is retried up to three times', async () => {
  const { fetch, calls } = fakeFetch(
    jsonResponse(500),
    jsonResponse(502),
    jsonResponse(503),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(5000)
  await expect(pending).resolves.toEqual({ results: [] })
  expect(calls).toHaveLength(4)
})

test('5xx fails after the retry cap with E_HTTP', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(503), jsonResponse(503), jsonResponse(503), jsonResponse(503))
  const pending = client(fetch)
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(5000)
  const error = (await pending) as HubSpotApiError
  expect(error.issues[0]?.code).toBe('E_HTTP')
  expect(error.status).toBe(503)
  expect(calls).toHaveLength(4)
})

test('the bucket follows the rate-limit headers, and a full window frees a slot only a whole window later', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(200, {}, rateHeaders))
  const warn = vi.fn()
  const http = client(fetch, warn)
  await http.request(list)
  const second = http.request(list)
  await vi.advanceTimersByTimeAsync(9999)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await second
  expect(warn).not.toHaveBeenCalled()
})

test('a remaining count above zero lets that many requests go at once', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(200, {}, { ...rateHeaders, 'x-hubspot-ratelimit-remaining': '3' }))
  const http = client(fetch)
  await http.request(list)
  const pending = Array.from({ length: 4 }, () => http.request(list))
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(9999)
  expect(calls).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(5)
  await Promise.all(pending)
})

test('without headers the bucket allows 8 requests in any second and warns once', async () => {
  const { fetch, calls } = fakeFetch()
  const warn = vi.fn()
  const http = client(fetch, warn)
  const pending = Array.from({ length: 9 }, () => http.request(list))
  await vi.advanceTimersByTimeAsync(999)
  expect(calls).toHaveLength(8)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(9)
  await Promise.all(pending)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]?.[0]).toContain('8 requests per second')
})

test('daily remaining comes from the header or stays null', async () => {
  const { fetch } = fakeFetch(
    jsonResponse(200),
    jsonResponse(200, {}, { 'x-hubspot-ratelimit-daily-remaining': '4990' }),
  )
  const http = client(fetch)
  await http.request(list)
  expect(http.dailyRemaining).toBeNull()
  await http.request(list)
  expect(http.dailyRemaining).toBe(4990)
})

test.each(['', ' ', '12.5', '-1', '1e3', 'many'])(
  'a daily remaining header that is no count of requests (%j) counts as absent',
  async (value) => {
    const { fetch } = fakeFetch(
      jsonResponse(200, {}, { 'x-hubspot-ratelimit-daily-remaining': value }),
      jsonResponse(200, {}, { 'x-hubspot-ratelimit-daily-remaining': '4990' }),
      jsonResponse(200, {}, { 'x-hubspot-ratelimit-daily-remaining': value }),
    )
    const http = client(fetch)
    await http.request(list)
    expect(http.dailyRemaining).toBeNull()
    await http.request(list)
    await http.request(list)
    expect(http.dailyRemaining).toBe(4990)
  },
)

test('401 is E_AUTH and names the scope for the object, the exception where HubSpot has one', async () => {
  const { fetch } = fakeFetch(jsonResponse(401, fixture('errors/unauthorized.json')))
  const error = (await client(fetch)
    .request(list)
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(error).toBeInstanceOf(HubSpotApiError)
  expect(error.issues[0]?.code).toBe('E_AUTH')
  expect(error.issues[0]?.fix).toContain('crm.schemas.companies.read')
  expect(error.status).toBe(401)
  expect(error.category).toBe('INVALID_AUTHENTICATION')
  const products = fakeFetch(jsonResponse(401, fixture('errors/unauthorized.json')))
  const again = (await client(products.fetch)
    .request({ type: 'property', path: 'list', params: { objectType: 'products' } })
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(again.issues[0]?.fix).toContain('It needs the scope e-commerce.')
})

test('403 is E_SCOPE and names the standard, exception or custom scope', async () => {
  const cases: [HttpRequest, string][] = [
    [list, 'crm.schemas.companies.read'],
    [{ type: 'group', path: 'list', params: { objectType: 'deals' } }, 'crm.schemas.deals.read'],
    [{ type: 'property', path: 'list', params: { objectType: 'products' } }, 'e-commerce'],
    [{ type: 'group', path: 'list', params: { objectType: 'leads' } }, 'crm.objects.leads.read'],
    [{ type: 'property', path: 'list', params: { objectType: '2-12345' } }, 'crm.schemas.custom.read'],
    [{ type: 'object', path: 'list' }, 'crm.schemas.custom.read'],
  ]
  await Promise.all(
    cases.map(async ([req, scope]) => {
      const { fetch } = fakeFetch(jsonResponse(403, fixture('errors/missing-scope.json')))
      const error = (await client(fetch)
        .request(req)
        .catch((e: unknown) => e)) as HubSpotApiError
      expect(error.issues[0]?.code).toBe('E_SCOPE')
      expect(error.issues[0]?.message).toContain(scope)
      expect(error.issues[0]?.fix).toContain(scope)
      expect(error.category).toBe('MISSING_SCOPES')
    }),
  )
})

test('a 403 on account-info names no scope', async () => {
  const { fetch } = fakeFetch(jsonResponse(403, fixture('errors/missing-scope.json')))
  const error = (await client(fetch)
    .request({ type: 'accountInfo', path: 'read' })
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(error.issues[0]?.code).toBe('E_SCOPE')
  expect(error.issues[0]?.message).not.toContain('crm.schemas')
})

test('a 2xx with a body that is not JSON is E_HTTP, not a SyntaxError', async () => {
  const html = new Response('<html><body>Proxy error</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  })
  const { fetch } = fakeFetch(html)
  const error = (await client(fetch)
    .request(list)
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(error).toBeInstanceOf(HubSpotApiError)
  expect(error.status).toBe(200)
  expect(error.issues).toEqual([
    {
      code: 'E_HTTP',
      message: expect.stringContaining('body that is not JSON'),
    },
  ])
})

test('HubSpotApiError carries status, category and correlationId and nothing else from the body', async () => {
  const body = { ...fixture('errors/unauthorized.json'), token: 'body-field-that-must-not-leak' }
  const { fetch } = fakeFetch(jsonResponse(401, body))
  const error = (await client(fetch)
    .request(list)
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(error.category).toBe('INVALID_AUTHENTICATION')
  expect(error.correlationId).toBe('0f8e7d6c-5b4a-4321-9abc-def012345678')
  for (const text of [JSON.stringify(error), inspect(error, { depth: null }), error.stack ?? '']) {
    expect(text).not.toContain('body-field-that-must-not-leak')
  }
})

test('other 4xx fail at once with E_HTTP and the sanitized HubSpot message', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(404, { message: 'Property \u001b[31mnot found\nreally' }))
  const error = (await client(fetch)
    .request(list)
    .catch((e: unknown) => e)) as HubSpotApiError
  expect(error.issues[0]?.code).toBe('E_HTTP')
  expect(error.issues[0]?.message).toContain('HubSpot said: Property not foundreally')
  expect(calls).toHaveLength(1)
})

test('a write path does not type-check as a read request', () => {
  // @ts-expect-error create is tagged write, so the read client's request type leaves it out
  const req: HttpRequest = { type: 'property', path: 'create', params: { objectType: 'companies' } }
  expect(req.path).toBe('create')
})

test('every attempt carries an abort signal', async () => {
  const { fetch, calls } = fakeFetch(jsonResponse(200, { results: [] }))
  await client(fetch).request(list)
  expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
})

test('a read that never answers is retried after each timeout, then E_UNREACHABLE without the key', async () => {
  const calls: RequestInit[] = []
  const never = (_: string, init: RequestInit) => {
    calls.push(init)
    return new Promise<Response>(() => undefined)
  }
  const pending = client(never)
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(29_999)
  expect(calls).toHaveLength(1)
  expect(calls[0]?.signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls[0]?.signal?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(100_000)
  const error = (await pending) as KalupError
  expect(calls).toHaveLength(4)
  expect(error).toBeInstanceOf(KalupError)
  expect(error).not.toBeInstanceOf(HubSpotApiError)
  expect(error.issues).toEqual([
    {
      code: 'E_UNREACHABLE',
      message: expect.stringContaining('got no answer from HubSpot in 4 attempts'),
      fix: expect.stringContaining('network connection'),
    },
  ])
})

test('the read timeout is injectable', async () => {
  const never = () => new Promise<Response>(() => undefined)
  const pending = createHttp({ key, fetch: never, warn: vi.fn(), timeoutMs: 1000 })
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(((await pending) as KalupError).issues[0]?.message).toContain('no answer within 1 s')
})

test('a network failure is retried like a 5xx, and one that clears resolves', async () => {
  let calls = 0
  const flaky = () => {
    calls += 1
    return calls < 3
      ? Promise.reject(new TypeError('fetch failed'))
      : Promise.resolve(jsonResponse(200, { results: [] }))
  }
  const pending = client(flaky).request(list)
  await vi.advanceTimersByTimeAsync(249)
  expect(calls).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toBe(2)
  await vi.advanceTimersByTimeAsync(500)
  expect(calls).toBe(3)
  await expect(pending).resolves.toEqual({ results: [] })
})

test('a network failure that does not clear is E_UNREACHABLE with the network error, sanitized', async () => {
  let calls = 0
  const down = () => {
    calls += 1
    return Promise.reject(new TypeError('fetch failed\ngetaddrinfo ENOTFOUND api.hubapi.com'))
  }
  const pending = client(down)
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(5000)
  const error = (await pending) as KalupError
  expect(calls).toBe(4)
  expect(error.issues[0]?.code).toBe('E_UNREACHABLE')
  expect(error.issues[0]?.message).toContain('in 4 attempts: fetch failedgetaddrinfo ENOTFOUND api.hubapi.com')
})

test.each([
  [
    'with its line break, as the header check quotes it',
    (k: string) => `Headers.append: "Bearer ${k}" is an invalid header value.`,
  ],
  [
    'without its line break, as a sanitizer would leave it',
    (k: string) => `invalid header "Bearer ${k.replace(/[\r\n]/g, '')}"`,
  ],
  ['split by a carriage return', (k: string) => `bad value ${k.replace('\n', '\r')}`],
])('a key with a line break in a network error is cut out %s', async (_, message) => {
  const broken = 'pat-na1-1111\n2222-3333'
  const down = () => Promise.reject(new TypeError(message(broken)))
  const pending = createHttp({ key: broken, fetch: down, warn: vi.fn() })
    .request(list)
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(5000)
  const error = (await pending) as KalupError
  const text = JSON.stringify(error.issues)
  expect(error.issues[0]?.code).toBe('E_UNREACHABLE')
  expect(text).toContain('[key]')
  expect(text).not.toContain('1111')
  expect(text).not.toContain('2222-3333')
})

test('Retry-After is capped at 60 seconds', async () => {
  const { fetch, calls } = fakeFetch(
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { 'retry-after': '3600' }),
    jsonResponse(200, { results: [] }),
  )
  const pending = client(fetch).request(list)
  await vi.advanceTimersByTimeAsync(59_999)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(2)
  await expect(pending).resolves.toEqual({ results: [] })
})

test.each([
  ['properties', list],
  ['groups', { type: 'group', path: 'list', params: { objectType: 'companies' } } as HttpRequest],
  ['schemas', { type: 'object', path: 'list' } as HttpRequest],
  ['pipelines', { type: 'pipeline', path: 'list', params: { objectType: 'deals' } } as HttpRequest],
])('a %s list that answers with a next page stops with E_INCOMPLETE', async (_, request) => {
  const paged = { results: [{ name: 'a' }], paging: { next: { after: 'MTA=', link: '?after=MTA=' } } }
  const { fetch } = fakeFetch(jsonResponse(200, paged))
  const error = await client(fetch)
    .request(request)
    .catch((e: unknown) => e)
  expect(error).toBeInstanceOf(KalupError)
  expect((error as KalupError).issues[0]).toMatchObject({ code: 'E_INCOMPLETE' })
  expect((error as KalupError).issues[0]?.message).toContain('answered with a next page')
})

test('a list without a next page, or a single read with paging, is read as before', async () => {
  const { fetch } = fakeFetch(
    jsonResponse(200, { results: [], paging: { next: null } }),
    jsonResponse(200, { results: [], paging: {} }),
    jsonResponse(200, { name: 'soil', paging: { next: { after: '1' } } }),
  )
  const http = client(fetch)
  await expect(http.request(list)).resolves.toEqual({ results: [], paging: { next: null } })
  await expect(http.request(list)).resolves.toEqual({ results: [], paging: {} })
  const one: HttpRequest = { type: 'property', path: 'read', params: { objectType: 'companies', name: 'soil' } }
  await expect(http.request(one)).resolves.toMatchObject({ name: 'soil' })
})

test.each([
  ['missing', {}],
  ['empty', { 'x-hubspot-ratelimit-remaining': '' }],
  ['not a count', { 'x-hubspot-ratelimit-remaining': 'many' }],
])('a Remaining header that is %s does not read as a full window', async (_, remaining) => {
  const headers = {
    'x-hubspot-ratelimit-max': '10',
    'x-hubspot-ratelimit-interval-milliseconds': '10000',
    ...remaining,
  }
  const { fetch, calls } = fakeFetch(jsonResponse(200, {}, headers))
  const warn = vi.fn()
  const http = client(fetch, warn)
  await http.request(list)
  const pending = Array.from({ length: 3 }, () => http.request(list))
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toHaveLength(4)
  await Promise.all(pending)
  // The window was named, so the fallback warning never shows.
  expect(warn).not.toHaveBeenCalled()
})

test('a 429 counts the whole window as full from now, slots held before it included', async () => {
  const headers = {
    'x-hubspot-ratelimit-max': '2',
    'x-hubspot-ratelimit-remaining': '1',
    'x-hubspot-ratelimit-interval-milliseconds': '10000',
  }
  const { fetch, calls } = fakeFetch(
    jsonResponse(200, {}, headers),
    jsonResponse(429, fixture('errors/rate-limit-secondly.json'), { ...headers, 'retry-after': '1' }),
    jsonResponse(200, {}, headers),
  )
  const http = client(fetch)
  await http.request(list)
  await vi.advanceTimersByTimeAsync(5000)
  const pending = http.request(list)
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toHaveLength(2)
  // The first request's slot would free at 10 s; after the 429 at 5 s nothing goes before 15 s.
  await vi.advanceTimersByTimeAsync(9999)
  expect(calls).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(3)
  await pending
})
