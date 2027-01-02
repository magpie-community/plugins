#!/usr/bin/env node
import { copyFileSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const runtime = 'browser-runtime.mjs'
export const browserTargets = readdirSync(join(root, 'packages'), { withFileTypes: true }).flatMap(entry => {
  if (!entry.isDirectory()) return []
  const path = `packages/${entry.name}`
  const manifest = join(root, path, 'package.json')
  if (!existsSync(manifest)) return []
  const { files } = JSON.parse(readFileSync(manifest, 'utf8'))
  return [runtime, `lib/${runtime}`].filter(file => files?.includes(file)).map(file => `${path}/${file}`)
})

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const source = new URL('./browser.mjs', import.meta.url)
  const bytes = readFileSync(source)
  for (const path of browserTargets) {
    const target = join(root, path)
    if (!process.argv.includes('--check')) {
      copyFileSync(source, target)
      continue
    }
    try {
      if (readFileSync(target).equals(bytes)) continue
      console.error(`Out of sync: ${path}`)
    } catch (error) {
      console.error(`Cannot read ${path}: ${error.code}`)
    }
    process.exitCode = 1
  }
}
