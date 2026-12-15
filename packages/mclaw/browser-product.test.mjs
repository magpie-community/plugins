// Issue #2492 — Windows cross-product cookie decryption.
//
// MClaw renewal is dynamic: an Auto sign-in pins nothing, so a later config
// change may open the SAME profile directory in a DIFFERENT Chromium product.
// On macOS/Linux that is safe because openMclawBrowser forces
// --use-mock-keychain / --password-store=basic, which make the cookie key
// product-independent, so the cases below run on Windows only. Windows passes
// neither flag, so nothing is assumed there: it asks the question empirically
// against the real encryption.
//
// What each case actually proves (issue #2492 asks for the *use*, not the DB
// open): browser A creates a throwaway profile and writes an httpOnly
// authorization cookie through real CDP (Storage.setCookies), which Chromium
// encrypts into the profile's Cookies SQLite. A is then closed and its profile
// lock released. Browser B reopens the same directory through the production
// renewal entry point (openMclawBrowser, headless) and harvestYunAuth reads it
// back over CDP. harvestYunAuth returns a value ONLY IF B can decrypt what A
// wrote — so the assertion below is a real cookie-decryption-and-use test, not
// a "can B open the folder" test.
//
// These are the exact flags MClaw uses in production (browser.mjs): a
// NON-default --user-data-dir and no --use-mock-keychain/--password-store
// on Windows. Per Chrome's app_bound_encryption_win.cc, GetAppBoundEncryption
// SupportLevel returns kNotUsingDefaultUserDataDir for a custom data dir, so
// Chrome writes v10 (profile Local State, user-scoped DPAPI) rather than v20
// app-bound cookies — which is the configuration this test runs under, i.e. it
// reproduces MClaw's real profile layout, not a hypothetical one.
//
// Isolation: every profile is a fresh temp dir (mkdtemp under the OS temp) and
// the cookie is a fixed sentinel string ('test-only-2492'). No real browser
// profile, no real credential, and no network is ever touched (nonet.mjs).
import './nonet.mjs'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { openMclawBrowser, harvestYunAuth, browserCandidates } from './browser.mjs'

// Both products, resolved like the runtime does, with env overrides for a
// runner or machine where the fixed install paths differ. A case only runs when
// BOTH browsers are present; otherwise it is skipped and reported as untested.
// browserCandidates() here is the raw path table, so require an existing file;
// candidates keep the platform's own separator, so fold '\' before matching.
function resolve(name, fallbackNames) {
  const direct = process.env[name]
  if (direct && existsSync(direct)) return direct
  return browserCandidates().find((p) => {
    if (!existsSync(p)) return false
    const path = p.toLowerCase().replace(/\\/g, '/')
    return fallbackNames.some((n) => path.endsWith(n))
  })
}
const chrome = resolve('MCLAW_TEST_CHROME', ['google/chrome/application/chrome.exe', '/chrome.exe', '/google-chrome', '/chromium'])
const edge = resolve('MCLAW_TEST_EDGE', ['microsoft/edge/application/msedge.exe', '/msedge.exe', 'microsoft-edge'])
const both = Boolean(chrome && edge && chrome !== edge)
// The question is Windows-only: elsewhere the flags above already make the key
// product-independent, and a Linux Edge wrapper on a CI runner does not keep
// the DevTools pipe a profile test would need.
const windows = process.platform === 'win32'

// Open A, write the cookie, close cleanly (release the profile lock). Returns
// the profile dir for B to reopen.
async function seedProfile(browser, profilePath) {
  const { browser: a } = await openMclawBrowser({ headless: true, profilePath, browser })
  try {
    await a.send('Storage.setCookies', {
      cookies: [{ name: 'authorization', value: 'test-only-2492', domain: 'yun.139.com', path: '/', httpOnly: true, secure: true, expires: Date.now() / 1000 + 600 }],
    })
    const version = await a.send('Browser.getVersion')
    return version
  } finally {
    // forced must be false: A exited on its own, so the profile lock is free
    // and B is not racing a live owner (which would throw profile_busy).
    expect((await a.close()).forced).toBe(false)
  }
}

// Reopen the same dir in B and read the cookie back through the real harvest.
async function harvestFrom(browser, profilePath) {
  const { browser: b } = await openMclawBrowser({ headless: true, profilePath, browser })
  try {
    const version = await b.send('Browser.getVersion')
    return { cookie: await harvestYunAuth(b), version }
  } finally {
    expect((await b.close()).forced).toBe(false)
  }
}

async function runCase(fromLabel, fromBrowser, toLabel, toBrowser) {
  const profile = mkdtempSync(join(tmpdir(), 'mclaw-2492-'))
  try {
    const seed = await seedProfile(fromBrowser, profile)
    const { cookie, version } = await harvestFrom(toBrowser, profile)
    console.log(`[${fromLabel}->${toLabel}] seed=${seed.product} ${seed.revision} read=${version.product} ${version.revision} cookie=${cookie?.value ?? 'NONE'}`)
    // The renewal only succeeds if B actually decrypted A's cookie. A null
    // here is the exact production symptom the issue warns about: renewal
    // finds no authorization cookie and reports the account as signed out.
    expect(cookie?.value).toBe('test-only-2492')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}

// Sanity control: same product must round-trip. If this is red, the harness or
// the runner is broken, not the cross-product behaviour — keep it separate so a
// green pair of cross cases is never read on top of a broken harness.
test.skipIf(!windows || !chrome)('same-product Chrome profile reopens and yields the cookie (control)', async () => {
  await runCase('Chrome', chrome, 'Chrome', chrome)
}, 120000)

test.skipIf(!windows || !edge)('same-product Edge profile reopens and yields the cookie (control)', async () => {
  await runCase('Edge', edge, 'Edge', edge)
}, 120000)

test.skipIf(!windows || !both)('#2492: Chrome-made profile exposes the cookie when renewed by Edge (Windows)', async () => {
  await runCase('Chrome', chrome, 'Edge', edge)
}, 120000)

test.skipIf(!windows || !both)('#2492: Edge-made profile exposes the cookie when renewed by Chrome (Windows)', async () => {
  await runCase('Edge', edge, 'Chrome', chrome)
}, 120000)
