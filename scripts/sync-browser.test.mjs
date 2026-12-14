import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { browserTargets } from './sync-browser.mjs'

test('each shipped browser runtime matches the canonical source', () => {
  const source = readFileSync(new URL('./browser.mjs', import.meta.url))
  for (const path of browserTargets) assert.ok(readFileSync(new URL('../' + path, import.meta.url)).equals(source), path)
  execFileSync(process.execPath, [fileURLToPath(new URL('./sync-browser.mjs', import.meta.url)), '--check'])
})

test('sync discovers consumers by their package files and --check never repairs a stale copy', t => {
  const root = mkdtempSync(join(tmpdir(), 'sync-browser-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scripts = join(root, 'scripts')
  const consumer = join(root, 'packages', 'example')
  mkdirSync(scripts)
  mkdirSync(consumer, { recursive: true })
  for (const file of ['sync-browser.mjs', 'browser.mjs']) copyFileSync(new URL(file, import.meta.url), join(scripts, file))
  mkdirSync(join(consumer, 'lib'))
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ files: ['lib/browser-runtime.mjs'] }))
  const link = join(root, 'linked-checkout')
  symlinkSync(scripts, link, process.platform === 'win32' ? 'junction' : 'dir')
  const run = (...args) => execFileSync(process.execPath, [join(link, 'sync-browser.mjs'), ...args], { stdio: 'pipe' })
  const copy = join(consumer, 'lib', 'browser-runtime.mjs')
  assert.throws(() => run('--check'), /example/)
  run()
  run('--check')
  writeFileSync(copy, 'stale')
  assert.throws(() => run('--check'), /example/)
  assert.equal(readFileSync(copy, 'utf8'), 'stale')
})
