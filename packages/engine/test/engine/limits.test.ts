import { expect, test } from 'vitest'
import { limitSettings } from '../../src/engine/limits.js'

test('a target states its limits field by field over the top level, with the defaults filled in', () => {
  expect(limitSettings({ targets: { sandbox: {} } }, 'sandbox')).toEqual({ headroom: 'warn' })
  const config = {
    limits: { headroom: 'block' as const },
    targets: {
      sandbox: { limits: {} },
      production: { limits: { headroom: 'warn' as const, records: { cap: 25_000 } } },
    },
  }
  expect(limitSettings(config, 'sandbox')).toEqual({ headroom: 'block' })
  expect(limitSettings(config, 'production')).toEqual({ headroom: 'warn', records: { cap: 25_000, warnAt: 0.8 } })
  // A target name the config lacks, or one that is a prototype key, gets the top level.
  expect(limitSettings(config, 'constructor')).toEqual({ headroom: 'block' })
})
