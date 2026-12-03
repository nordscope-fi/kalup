import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_DIR, layout } from '@kalup/engine'
import { expect, test } from 'vitest'
import { canonical, type FmtData } from '../../src/commands/fmt.js'
import { cli, copy, empty, parseEnvelope, project } from '../../src/commands/testing.js'
import { readProjectFiles } from '../../src/lib/load.js'

const files = ['hubspot/objects/companies.ts', 'hubspot/objects/harvest.ts', 'kalup.config.ts']
const configEnd = /\}\)\n$/

/** A copy of the valid project with every file indented twice as deep: same meaning, not canonical. */
function unformatted(): string {
  const dir = copy('valid')
  for (const file of files) {
    const path = join(dir, file)
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(/^ +/gm, (indent) => indent + indent),
    )
  }
  return dir
}

function text(dir: string, file: string): string {
  return readFileSync(join(dir, file), 'utf8')
}

test('rewrites files to canonical form and copies the old ones into history first', async () => {
  const dir = unformatted()
  const before = Object.fromEntries(files.map((file) => [file, text(dir, file)]))
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(0)
  expect(out.stderr).toBe('')
  expect(out.stdout).toBe(
    files
      .map((file) => `rewrote ${file}`)
      .join('\n')
      .concat('\n'),
  )
  for (const file of files) {
    expect(text(dir, file)).toBe(text(project('valid'), file))
  }
  const stamps = readdirSync(join(dir, '.kalup', 'history'))
  expect(stamps).toHaveLength(1)
  for (const file of files) {
    expect(text(join(dir, '.kalup', 'history', stamps[0] ?? ''), file)).toBe(before[file])
  }
})

test('a second run changes nothing', async () => {
  const dir = unformatted()
  await cli(dir, 'fmt')
  const out = await cli(dir, 'fmt', '--json')
  expect(out.exitCode).toBe(0)
  expect(parseEnvelope<FmtData>(out.stdout).data).toEqual({ changed: [] })
  expect(readdirSync(join(dir, '.kalup', 'history'))).toHaveLength(1)
})

test('a canonical project has nothing to rewrite and writes no history', async () => {
  const dir = copy('valid')
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(0)
  expect(out.stdout).toBe('All files are canonical\n')
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('--check lists the files that would change, writes nothing and exits 2', async () => {
  const dir = unformatted()
  const before = Object.fromEntries(files.map((file) => [file, text(dir, file)]))
  const out = await cli(dir, 'fmt', '--check')
  expect(out.exitCode).toBe(2)
  expect(out.stdout).toBe(
    files
      .map((file) => `would rewrite ${file}`)
      .join('\n')
      .concat('\n'),
  )
  for (const file of files) {
    expect(text(dir, file)).toBe(before[file])
  }
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('--check exits 0 when no file would change, and --exit-code is still accepted', async () => {
  expect((await cli(copy('valid'), 'fmt', '--check')).exitCode).toBe(0)
  expect((await cli(unformatted(), 'fmt', '--check', '--exit-code')).exitCode).toBe(2)
  expect((await cli(copy('valid'), 'fmt', '--check', '--exit-code')).exitCode).toBe(0)
})

test('--json lists the changed files, and ok stays true on exit 2', async () => {
  const written = await cli(unformatted(), 'fmt', '--json')
  expect(written.stderr).toBe('')
  expect(parseEnvelope<FmtData>(written.stdout)).toEqual({
    format: 'envelope/1',
    ok: true,
    data: { changed: files },
    issues: [],
  })
  const pending = await cli(unformatted(), 'fmt', '--check', '--json')
  expect(pending.exitCode).toBe(2)
  expect(parseEnvelope<FmtData>(pending.stdout)).toMatchObject({ ok: true, data: { changed: files } })
})

test('a file the reader rejects exits 3 with its issue and rewrites nothing', async () => {
  const dir = empty()
  writeFileSync(
    join(dir, 'kalup.config.ts'),
    "import { defineConfig } from '@kalup/core'\n\nexport default defineConfig({})\n",
  )
  mkdirSync(join(dir, 'hubspot', 'objects'), { recursive: true })
  const bad =
    "import { defineObject, p } from '@kalup/core'\n\nexport const Plot = defineObject('plots', {\n  properties: { ...shared },\n})\n"
  writeFileSync(join(dir, 'hubspot', 'objects', 'plots.ts'), bad)
  const out = await cli(dir, 'fmt', '--json')
  expect(out.exitCode).toBe(3)
  const env = parseEnvelope(out.stdout)
  expect(env.ok).toBe(false)
  expect(env.issues[0]).toMatchObject({ file: 'hubspot/objects/plots.ts', line: expect.any(Number) })
  expect(text(dir, 'hubspot/objects/plots.ts')).toBe(bad)
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('a rejected file sorted after a non-canonical one still means nothing is rewritten', async () => {
  // Review finding: fmt wrote file by file, so kalup.config.ts was rewritten (and copied to history) before the
  // reader rejected hubspot/objects/zzz.ts, and the exit 3 output never mentioned the rewrite.
  const dir = unformatted()
  const before = Object.fromEntries(files.map((file) => [file, text(dir, file)]))
  writeFileSync(
    join(dir, 'hubspot', 'objects', 'zzz.ts'),
    "import { defineObject, p } from '@kalup/core'\n\nexport const Zzz = defineObject('zzz', {\n  properties: { ...shared },\n})\n",
  )
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(3)
  expect(out.stdout).toBe('')
  for (const file of files) {
    expect(text(dir, file)).toBe(before[file])
  }
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('a pipeline file is formatted with the rest, stages kept in file order, and its export joins the barrel', async () => {
  const dir = copy('valid')
  mkdirSync(join(dir, 'hubspot', 'pipelines'))
  const pipeline = [
    'import {definePipeline} from "@kalup/core";',
    "export const OrchardSalesPipeline = definePipeline('deals', { id: 'orchard_sales', label: 'Orchard sales', displayOrder: 1,",
    "  stages: { signed: { label: 'Signed', id: 'orchard_signed', probability: 1 }, lost: { id: 'orchard_lost', label: 'Lost', probability: 0 } } });",
    '',
  ].join('\n')
  writeFileSync(join(dir, 'hubspot', 'pipelines', 'deals.ts'), pipeline)
  const out = await cli(dir, 'fmt', '--json')
  expect(out.exitCode).toBe(0)
  expect(parseEnvelope<{ changed: string[] }>(out.stdout).data?.changed).toContain('hubspot/pipelines/deals.ts')
  expect(text(dir, 'hubspot/pipelines/deals.ts')).toMatchInlineSnapshot(`
    "import { definePipeline } from '@kalup/core'

    export const OrchardSalesPipeline = definePipeline('deals', {
      id: 'orchard_sales',
      label: 'Orchard sales',
      displayOrder: 1,
      stages: {
        signed: { id: 'orchard_signed', label: 'Signed', probability: 1 },
        lost: { id: 'orchard_lost', label: 'Lost', probability: 0 },
      },
    })
    "
  `)
  expect(text(dir, 'hubspot/index.ts')).toContain("export { OrchardSalesPipeline } from './pipelines/deals.js'")
  expect(text(dir, 'hubspot/index.ts')).not.toContain('OrchardSalesPipelineData')
})

test('a definePipeline file outside pipelines/ is E_UNSUPPORTED_FILE, the same as validate says', async () => {
  const dir = unformatted()
  const before = Object.fromEntries(files.map((file) => [file, text(dir, file)]))
  writeFileSync(
    join(dir, 'hubspot', 'objects', 'deals.ts'),
    "import { definePipeline } from '@kalup/core'\n\nexport const Deals = definePipeline('deals', { id: 'd', label: 'D', displayOrder: 0, stages: {} })\n",
  )
  const out = await cli(dir, 'fmt', '--json')
  expect(out.exitCode).toBe(3)
  const env = parseEnvelope(out.stdout)
  expect(env.issues.map((issue) => [issue.code, issue.file])).toEqual([
    ['E_UNSUPPORTED_FILE', 'hubspot/objects/deals.ts'],
  ])
  for (const file of files) {
    expect(text(dir, file)).toBe(before[file])
  }
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('hubspot/removed.ts is formatted with the rest, tombstones sorted by address, and stays out of the barrel', async () => {
  const dir = copy('valid')
  const removed = [
    'import { defineRemoved } from "kalup";',
    'export default defineRemoved({',
    '    "property:companies/legacy_score": { reason: "Replaced", action: "destroy" },',
    "    'group:companies/old_billing': { action: 'release' }",
    '});',
    '',
  ].join('\n')
  writeFileSync(join(dir, 'hubspot', 'removed.ts'), removed)
  const out = await cli(dir, 'fmt', '--json')
  expect(out.exitCode).toBe(0)
  expect(parseEnvelope<FmtData>(out.stdout).data).toEqual({ changed: ['hubspot/removed.ts'] })
  expect(text(dir, 'hubspot/removed.ts')).toBe(
    [
      "import { defineRemoved } from '@kalup/core'",
      '',
      'export default defineRemoved({',
      "  'group:companies/old_billing': { action: 'release' },",
      "  'property:companies/legacy_score': { action: 'destroy', reason: 'Replaced' },",
      '})',
      '',
    ].join('\n'),
  )
  expect(text(dir, 'hubspot/index.ts')).not.toContain('removed')
})

test('validate runs first: a project with a semantic error exits 3 and nothing is rewritten', async () => {
  const dir = copy('invalid')
  const before = text(dir, 'hubspot/objects/companies.ts')
  writeFileSync(
    join(dir, 'hubspot', 'objects', 'companies.ts'),
    before.replace(/^ +/gm, (indent) => indent + indent),
  )
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(3)
  expect(out.stdout).toBe('')
  expect(out.stderr).toContain('E_UNKNOWN_GROUP')
  expect(text(dir, 'hubspot/objects/companies.ts')).not.toBe(before)
  expect(existsSync(join(dir, '.kalup'))).toBe(false)
})

test('warnings are printed and do not block a rewrite', async () => {
  const dir = copy('warned')
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(0)
  expect(out.stdout).toBe('All files are canonical\n')
  expect(out.stderr).toContain('W_PREFIX')
})

test('regenerates the barrel: one type and one value export per object, from its file', async () => {
  const dir = copy('valid')
  rmSync(join(dir, 'hubspot', 'index.ts'))
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(0)
  expect(out.stdout).toBe('rewrote hubspot/index.ts\n')
  expect(text(dir, 'hubspot/index.ts')).toBe(text(project('valid'), 'hubspot/index.ts'))
  writeFileSync(join(dir, 'hubspot', 'index.ts'), "export { Company } from './objects/companies'\n")
  const check = await cli(dir, 'fmt', '--check', '--json')
  expect(parseEnvelope<FmtData>(check.stdout).data).toEqual({ changed: ['hubspot/index.ts'] })
})

test('a project with no object file gets no barrel', () => {
  const config = "import { defineConfig } from '@kalup/core'\n\nexport default defineConfig({})\n"
  expect(canonical({ 'kalup.config.ts': config }, layout(DEFAULT_DIR))).toEqual([['kalup.config.ts', config]])
})

test('every fixture project is canonical, barrel included', () => {
  for (const name of ['valid', 'invalid', 'warned']) {
    const read = readProjectFiles(project(name))
    for (const [file, written] of canonical(read, layout(DEFAULT_DIR))) {
      expect(written, `${name}/${file}`).toBe(read[file])
    }
  }
})

test('fmt keeps defaultTarget byte for byte where it belongs, and moves it there from anywhere else', async () => {
  const dir = copy('valid')
  const config = text(dir, 'kalup.config.ts')
  const placed = config.replace("  name: 'orchard-crm',\n", "  name: 'orchard-crm',\n  defaultTarget: 'sandbox',\n")
  writeFileSync(join(dir, 'kalup.config.ts'), placed)
  const kept = await cli(dir, 'fmt', '--json')
  expect(kept.exitCode).toBe(0)
  expect(parseEnvelope<FmtData>(kept.stdout).data).toEqual({ changed: [] })
  expect(text(dir, 'kalup.config.ts')).toBe(placed)

  // After targets, where the writer never puts it: fmt moves it right after name (and prefix).
  const moved = config
    .replace("  name: 'orchard-crm',\n", '')
    .replace(configEnd, "  defaultTarget: 'sandbox',\n  name: 'orchard-crm',\n})\n")
  writeFileSync(join(dir, 'kalup.config.ts'), moved)
  const out = await cli(dir, 'fmt')
  expect(out.exitCode).toBe(0)
  expect(out.stdout).toBe('rewrote kalup.config.ts\n')
  expect(text(dir, 'kalup.config.ts')).toBe(placed)
})

test('no kalup.config.ts exits 1', async () => {
  const out = await cli(empty(), 'fmt')
  expect(out.exitCode).toBe(1)
  expect(out.stderr).toContain('E_NO_CONFIG')
})

test('fmt keeps a comment above a target and above an override entry', async () => {
  const dir = copy('valid')
  const commented = text(dir, 'kalup.config.ts')
    .replace('    sandbox: {\n', '    // The demo portal.\n    sandbox: {\n')
    .replace(
      "      credentials: { read: { env: 'HUBSPOT_SANDBOX_KEY' } },\n",
      "      credentials: { read: { env: 'HUBSPOT_SANDBOX_KEY' } },\n      overrides: {\n        // The sandbox shows a shorter label.\n        'property:companies/plot_count': { definition: { label: 'Plots' } },\n      },\n",
    )
  writeFileSync(
    join(dir, 'kalup.config.ts'),
    commented.replace(/^ +/gm, (indent) => indent + indent),
  )
  const out = await cli(dir, 'fmt')
  expect(out.stderr).toBe('')
  expect(out.exitCode).toBe(0)
  expect(text(dir, 'kalup.config.ts')).toBe(commented)
})
