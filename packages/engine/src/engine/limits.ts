// The limits settings of one target: `targets.<target>.limits` field by field over the top-level `limits`, with the
// defaults filled in. Like `mode`, they stay in kalup.config.ts and never enter the IR.
import type { ConfigFile } from '../grammar/types.js'

/** How many times apply waits out a rate limit, a lock or a 477 for one step, unless the config says otherwise. */
export const DEFAULT_WAITS = 10
/** The share of the record cap from which plan and status warn, unless the target says otherwise. */
export const DEFAULT_WARN_AT = 0.8

export interface LimitSettings {
  /** `warn` plans every create a limit has some room for and warns; `block` blocks the creates past the room. */
  headroom: 'warn' | 'block'
  /** The record cap of the portal's subscription, when the target states one. */
  records?: { cap: number; warnAt: number }
  /** How many waits apply allows one step. */
  waits: number
}

/** The effective limits settings of `target`. */
export function limitSettings(config: Pick<ConfigFile, 'limits' | 'targets'>, target: string): LimitSettings {
  const top = config.limits ?? {}
  const own = (Object.hasOwn(config.targets, target) ? config.targets[target]?.limits : undefined) ?? {}
  const { records } = own
  return {
    headroom: own.headroom ?? top.headroom ?? 'warn',
    waits: own.waits ?? top.waits ?? DEFAULT_WAITS,
    ...(records ? { records: { cap: records.cap, warnAt: records.warnAt ?? DEFAULT_WARN_AT } } : {}),
  }
}
