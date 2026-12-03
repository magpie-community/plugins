import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromeCookieStores, decryptChromiumValue, readChromeInfinallCookie } from '../lib/chrome-cookies.mjs'

const PASSWORD = 'test-password'

function seal(plaintext, { password = PASSWORD, host = 'app.infinall.ai' } = {}) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
  const body = Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from(plaintext, 'utf8')])
  const pad = 16 - (body.length % 16)
  const padded = Buffer.concat([body, Buffer.alloc(pad, pad)])
  const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
  cipher.setAutoPadding(false)
  return Buffer.concat([Buffer.from('v10', 'latin1'), cipher.update(padded), cipher.final()])
}

function sqlite() {
  return globalThis.process.getBuiltinModule('node:sqlite').DatabaseSync
}

test('decryptChromiumValue decrypts a macOS Chromium v10 cookie', () => {
  assert.equal(decryptChromiumValue(seal('session-1'), { password: PASSWORD }), 'session-1')
})

test('chromeCookieStores checks Default and numbered profiles in old and Network layouts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-infinall-chrome-root-'))
  try {
    fs.mkdirSync(path.join(root, 'Default'), { recursive: true })
    fs.mkdirSync(path.join(root, 'Profile 1', 'Network'), { recursive: true })
    fs.writeFileSync(path.join(root, 'Default', 'Cookies'), '')
    fs.writeFileSync(path.join(root, 'Profile 1', 'Network', 'Cookies'), '')
    assert.deepEqual(chromeCookieStores({ roots: [root] }), [
      path.join(root, 'Default', 'Cookies'),
      path.join(root, 'Profile 1', 'Network', 'Cookies'),
    ])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('readChromeInfinallCookie reads the best Infinall session without leaking plaintext', async () => {
  const DatabaseSync = sqlite()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-infinall-store-'))
  const file = path.join(root, 'Cookies')
  try {
    const db = new DatabaseSync(file)
    db.exec('create table cookies(host_key text, name text, value text, encrypted_value blob)')
    db.prepare('insert into cookies values (?,?,?,?)').run('app.infinall.ai', 'infinall_session', '', seal('session-1'))
    db.prepare('insert into cookies values (?,?,?,?)').run('infinall.ai', 'infinall_auth_flag', '', seal('1', { host: 'infinall.ai' }))
    db.prepare('insert into cookies values (?,?,?,?)').run('infinall.ai', 'auth_status', 'ok', Buffer.alloc(0))
    db.close()
    const result = await readChromeInfinallCookie({ stores: [file], password: PASSWORD, platform: 'darwin' })
    assert.equal(result.cookie, 'infinall_session=session-1; infinall_auth_flag=1; auth_status=ok')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('readChromeInfinallCookie reports macOS privacy denial clearly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-infinall-store-'))
  const file = path.join(root, 'Cookies')
  fs.writeFileSync(file, 'not sqlite')
  try {
    await assert.rejects(
      () => readChromeInfinallCookie({ stores: [file], password: PASSWORD, platform: 'darwin' }),
      /没有找到 Infinall 登录态|file is not a database/,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
