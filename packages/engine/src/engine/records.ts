// The portal's record count against the record cap a target states. HubSpot's Limits Tracking records reading gives
// the records each object holds and a per-object technical limit, but not the account-wide cap of the subscription, so
// the cap comes from `targets.<target>.limits.records`. Read-only: it warns and never blocks a configuration write.
//
// GET /crm/limits/2026-09/records: `hubspotDefinedObjectTypes`, a limit, usage and percentage per standard object, and
// `customObjectTypes`, an overallLimit and overallUsage with each custom object's usage under `byObjectType`. Any
// crm.objects.* scope of a long list reads it, crm.objects.companies.read among them.
//   https://developers.hubspot.com/docs/api-reference/latest/crm/limits-tracking/guide
//   https://developers.hubspot.com/docs/api-reference/latest/crm/limits-tracking/get-records
// Which objects count toward a subscription's cap is the subscription's matter: Kalup adds up every object the reading
// lists, standard and custom. Unverified against a live portal.

import type { Issue } from '../ir/types.js'
import type { IssueCode } from '../issues.js'
import { type HttpClient, HubSpotApiError } from '../lib/http.js'
import { limitScope } from '../lib/registry.js'
import { sanitize } from '../lib/sanitize.js'
import { byCodeUnit } from '../loader/load.js'
import type { LimitSettings } from './limits.js'

/** One object's records as HubSpot counts them. `label` is HubSpot's plural label, quoted. */
export interface RecordEntry {
  custom?: true
  label?: string
  objectTypeId: string
  usage: number
}

/** The records reading. `usage` adds up every standard object and the custom objects' overall usage. */
export type RecordReading =
  | { byObjectType: RecordEntry[]; status: 'read'; usage: number }
  | { issue: IssueCode; status: 'unreadable' }

/** The records reading with the cap the target states, as plan and status report it. */
export type RecordCheck = RecordReading & { cap: number; warnAt: number }

interface RecordsBody {
  customObjectTypes?: {
    byObjectType?: unknown
    overallUsage?: unknown
  } | null
  hubspotDefinedObjectTypes?: unknown
}

const LABEL_MAX = 60

/**
 * Reads the record counts. A HubSpot error, or an answer any part of which does not hold, is an unreadable reading,
 * never a short count: an element without a string type ID and integer usage, or custom object entries without an
 * integer overallUsage. A network failure propagates as in every command. The per-object `limit` is never read: a
 * portal on the newer pricing answered 0 for most objects (live runs, 2026-11-25), so it is no cap.
 */
export async function readRecords(http: HttpClient): Promise<RecordReading> {
  let body: RecordsBody | null
  try {
    body = await http.request<RecordsBody | null>({ type: 'limits', path: 'records' })
  } catch (error) {
    if (error instanceof HubSpotApiError) {
      return { status: 'unreadable', issue: error.issues[0]?.code ?? 'E_HTTP' }
    }
    throw error
  }
  const standard = entries(body?.hubspotDefinedObjectTypes, false)
  const custom = entries(body?.customObjectTypes?.byObjectType ?? [], true)
  const customUsage = body?.customObjectTypes?.overallUsage ?? undefined
  // No overallUsage counts 0 only while no custom object is listed; with one listed it must be an integer.
  const overall = customUsage === undefined && custom?.length === 0 ? 0 : customUsage
  if (standard === undefined || custom === undefined || !Number.isInteger(overall)) {
    return { status: 'unreadable', issue: 'E_HTTP' }
  }
  const usage = standard.reduce((sum, e) => sum + e.usage, 0) + (overall as number)
  const byObjectType = [...standard, ...custom].sort((a, b) => byCodeUnit(a.objectTypeId, b.objectTypeId))
  return { status: 'read', usage, byObjectType }
}

// The listed entries. Undefined when the list is no list or any element lacks a string type ID and integer usage.
function entries(listed: unknown, custom: boolean): RecordEntry[] | undefined {
  if (!Array.isArray(listed)) {
    return
  }
  const out: RecordEntry[] = []
  for (const item of listed as unknown[]) {
    const { objectTypeId, usage, pluralLabel } = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >
    if (typeof objectTypeId !== 'string' || !Number.isInteger(usage)) {
      return
    }
    out.push({
      objectTypeId: sanitize(objectTypeId, LABEL_MAX),
      usage: usage as number,
      ...(typeof pluralLabel === 'string' ? { label: sanitize(pluralLabel, LABEL_MAX) } : {}),
      ...(custom ? { custom: true as const } : {}),
    })
  }
  return out
}

/** The reading with the target's cap, or undefined when the target states none. */
export function recordCheck(reading: RecordReading | undefined, settings: LimitSettings): RecordCheck | undefined {
  return reading && settings.records ? { ...reading, ...settings.records } : undefined
}

/**
 * W_RECORD_CAP when the records HubSpot counts reach `warnAt` of the cap, or pass it; W_LIMIT_UNREADABLE when HubSpot
 * refused the reading. `target` names the target in the text.
 */
export function recordIssues(check: RecordCheck | undefined, target: string): Issue[] {
  if (check === undefined) {
    return []
  }
  const where = `targets.${target}.limits.records`
  if (check.status === 'unreadable') {
    const answered = { E_SCOPE: '403', E_AUTH: '401' }[check.issue as string] ?? check.issue
    return [
      {
        code: 'W_LIMIT_UNREADABLE',
        message: `HubSpot's record count reading answered ${answered}, so the record cap of ${check.cap} set under ${where} could not be checked`,
        fix: `add a crm.objects.<object>.read scope, such as ${limitScope([])}, to the key`,
      },
    ]
  }
  // validate allows no cap below 1; a cap from another host is guarded all the same, so no share is NaN or infinite.
  if (!(check.cap > 0)) {
    return []
  }
  const share = check.usage / check.cap
  if (share < check.warnAt) {
    return []
  }
  const percent = Math.floor(share * 1000) / 10
  const over = check.usage > check.cap
  return [
    {
      code: 'W_RECORD_CAP',
      message: `HubSpot counts ${check.usage} records, ${percent}% of the record cap of ${check.cap} set under ${where}${over ? ': over the cap' : ''}`,
      fix: over
        ? 'remove or archive records before you import more, or raise cap there if the subscription holds more'
        : 'plan the next imports against the records left, or raise cap there if the subscription holds more',
    },
  ]
}
