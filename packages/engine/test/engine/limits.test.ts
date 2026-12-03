import { expect, test } from 'vitest'
import { DEFAULT_WAITS, limitSettings } from '../../src/engine/limits.js'

test('a target states its limits field by field over the top level, with the defaults filled in', () => {
  expect(limitSettings({ targets: { sandbox: {} } }, 'sandbox')).toEqual({ headroom: 'warn', waits: DEFAULT_WAITS })
  const config = {
    limits: { headroom: 'block' as const, waits: 4 },
    targets: {
      sandbox: { limits: { waits: 30 } },
      production: { limits: { headroom: 'warn' as const, records: { cap: 25_000 } } },
    },
  }
  expect(limitSettings(config, 'sandbox')).toEqual({ headroom: 'block', waits: 30 })
  expect(limitSettings(config, 'production')).toEqual({
    headroom: 'warn',
    waits: 4,
    records: { cap: 25_000, warnAt: 0.8 },
  })
  // A target name the config lacks, or one that is a prototype key, gets the top level.
  expect(limitSettings(config, 'constructor')).toEqual({ headroom: 'block', waits: 4 })
})
