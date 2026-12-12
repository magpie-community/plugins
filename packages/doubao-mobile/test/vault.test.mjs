import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 保管库走环境变量指定的目录，避免碰到真实数据
const dir = await mkdtemp(join(tmpdir(), 'vault-test-'))
process.env.DOUBAO_WORK_VAULT = dir
const { saveAccount, loadAccount, listAccounts, removeAccount } = await import('../lib/vault.mjs')

const account = (uid, name) => ({
  uid,
  name,
  profile: 'pasted',
  clientInfo: { deviceId: '1', webId: '2', teaUuid: '3' },
  clientVersion: '2.35.15',
  bot: '999',
  cookies: [
    { name: 'sessionid', value: `session-${uid}`, domain: 'doubao.com', path: '/', expires: 0, secure: true, httpOnly: false },
    { name: 'ttwid', value: 'tt', domain: 'doubao.com', path: '/', expires: 0, secure: true, httpOnly: false },
  ],
})

test('多账号各自独立保存与读回', async () => {
  await saveAccount(account('111', '主号'))
  await saveAccount(account('222', '小号'))

  const a = await loadAccount('111')
  const b = await loadAccount('222')
  assert.equal(a.name, '主号')
  assert.equal(b.name, '小号')
  // 关键：两个账号的 cookie 不会串
  assert.equal(a.cookies.find((c) => c.name === 'sessionid').value, 'session-111')
  assert.equal(b.cookies.find((c) => c.name === 'sessionid').value, 'session-222')
})

test('账号列表列出全部已保存账号', async () => {
  const list = await listAccounts()
  const uids = list.map((row) => row.uid).sort()
  assert.deepEqual(uids, ['111', '222'])
  assert.equal(list.find((r) => r.uid === '111').cookieCount, 2)
})

test('覆盖同名账号不会产生重复条目', async () => {
  await saveAccount({ ...account('111', '主号改名'), cookies: account('111', 'x').cookies })
  const list = await listAccounts()
  assert.equal(list.filter((r) => r.uid === '111').length, 1)
  assert.equal((await loadAccount('111')).name, '主号改名')
})

test('删除一个账号不影响另一个', async () => {
  assert.equal(await removeAccount('222'), true)
  const list = await listAccounts()
  assert.deepEqual(list.map((r) => r.uid), ['111'])
  // 剩下的账号仍可解出
  assert.equal((await loadAccount('111')).uid, '111')
  assert.equal(await removeAccount('222'), false)
})

test('凭据在磁盘上不是明文', async () => {
  const { readFile } = await import('node:fs/promises')
  const file = join(dir, '111.bin')
  const raw = await readFile(file)
  // 不应该能直接搜到 cookie 明文
  assert.equal(raw.includes(Buffer.from('session-111')), false)
})

test('AES-GCM 封解：能还原、篡改会失败、非本格式返回 null', async () => {
  // 这是非 Windows 平台的存储格式（Windows 走 DPAPI）。函数本身是纯计算，
  // 在任何平台跑都验得了，所以不按平台跳过。
  const { _internal } = await import('../lib/vault.mjs')
  const plain = Buffer.from('{"uid":"1","cookies":[]}', 'utf8')
  const sealed = await _internal.seal(plain)

  assert.equal(sealed.includes(plain), false, '密文里不该出现原文')
  assert.deepEqual(await _internal.unseal(sealed), plain, '解出来要和原文一致')

  // 篡改密文主体，GCM 校验要失败
  const tampered = Buffer.from(sealed)
  tampered[tampered.length - 1] ^= 0xff
  await assert.rejects(() => _internal.unseal(tampered))

  // 不是本插件格式的（比如早期版本落的明文）返回 null，交给调用方按明文处理
  assert.equal(await _internal.unseal(plain), null)
})

// ------------------------------------------------------------------ 单元补给

test('fileFor：uid 里的路径字符被替换，Cookie 内容永远不会出现在路径上', async () => {
  const { _internal } = await import('../lib/vault.mjs')
  assert.equal(_internal.fileFor('123456'), join(dir, '123456.bin'))
  assert.equal(_internal.fileFor('a/../../etc/passwd'), join(dir, 'a_______etc_passwd.bin'))
  assert.equal(_internal.fileFor('a b:c*d'), join(dir, 'a_b_c_d.bin'))
  // 中文、点、反斜杠都不能留在文件名里
  const weird = _internal.fileFor('豆包\\..\\x')
  assert.equal(weird.includes('\\'), false)
  assert.equal(weird.includes('豆包'), false)
  assert.ok(weird.startsWith(dir))
  // 数字 uid 与字符串 uid 落到同一个文件
  assert.equal(_internal.fileFor(123456), _internal.fileFor('123456'))
})

test('saveAccount：缺省字段补齐成空串/空对象，cookie 字段逐个归一', async () => {
  await saveAccount({
    uid: '333',
    cookies: [{ name: 'a', value: 'b', domain: 'doubao.com' }],
  })
  const saved = await loadAccount('333')
  assert.equal(saved.uid, '333')
  for (const key of ['name', 'profile', 'userDataDir', 'clientVersion', 'bot']) {
    assert.equal(saved[key], '', `${key} 缺省应是空串`)
  }
  assert.deepEqual(saved.clientInfo, {})
  assert.equal(saved.version, 1)
  assert.ok(Number.isFinite(saved.savedAt))
  assert.deepEqual(saved.cookies[0], {
    name: 'a', value: 'b', domain: 'doubao.com', path: '/',
    expires: 0, secure: false, httpOnly: false,
  }, 'cookie 的 path/expires/secure/httpOnly 都要补上默认值')
})

test('loadAccount：损坏的 JSON 与缺字段的记录都报「已损坏」，不返回半条账号', async () => {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(dir, '401.bin'), Buffer.from('not json at all'), { mode: 0o600 })
  await assert.rejects(() => loadAccount('401'))

  await writeFile(join(dir, '402.bin'), Buffer.from(JSON.stringify({ uid: '402', cookies: 'nope' }), 'utf8'), { mode: 0o600 })
  await assert.rejects(() => loadAccount('402'), /已损坏/)

  await writeFile(join(dir, '403.bin'), Buffer.from(JSON.stringify({ cookies: [] }), 'utf8'), { mode: 0o600 })
  await assert.rejects(() => loadAccount('403'), /已损坏/)
})

test('loadAccount：早期版本的明文记录照旧能读（下次保存转成密文）', async () => {
  const { writeFile } = await import('node:fs/promises')
  const legacy = { version: 1, uid: '501', name: '旧版', profile: 'pasted', cookies: [], savedAt: 1 }
  await writeFile(join(dir, '501.bin'), Buffer.from(JSON.stringify(legacy), 'utf8'), { mode: 0o600 })
  assert.equal((await loadAccount('501')).name, '旧版')

  // 再存一次就变成新格式：磁盘上不该还能搜到明文
  await saveAccount({ ...account('501', '旧版'), cookies: [] })
  const { readFile } = await import('node:fs/promises')
  assert.equal((await readFile(join(dir, '501.bin'))).includes(Buffer.from('旧版')), false)
  assert.equal((await loadAccount('501')).name, '旧版')
})

test('listAccounts：跳过解不开的记录与非 .bin 文件，坏文件不影响其它账号', async () => {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(dir, 'garbage.bin'), Buffer.from('not json'), { mode: 0o600 })
  await writeFile(join(dir, 'notes.txt'), 'ignore me')
  const list = await listAccounts()
  const uids = list.map((row) => row.uid).filter((uid) => ['111', '333', '501'].includes(String(uid)))
  assert.deepEqual(uids.sort(), ['111', '333', '501'])
  assert.equal(list.some((row) => row.uid === 'garbage'), false)
})

test('localKey：key 文件只生成一次；被写坏时拒绝继续，报「key 文件损坏」而不是拿坏数据解密', async () => {
  // 这个用例要故意写坏 key 文件：它会影响本文件里所有后续用例，所以单独换一个目录。
  const keyDir = await mkdtemp(join(tmpdir(), 'vault-key-'))
  const previous = process.env.DOUBAO_WORK_VAULT
  process.env.DOUBAO_WORK_VAULT = join(keyDir, 'vault')
  try {
    const { _internal } = await import('../lib/vault.mjs')
    const keyPath = _internal.keyFile()
    const first = await _internal.localKey()
    assert.equal(first.length, 32)
    const second = await _internal.localKey()
    assert.deepEqual(second, first, '第二次要读回同一把 key，不能重新生成')

    const { readFile, writeFile } = await import('node:fs/promises')
    assert.deepEqual(await readFile(keyPath), first, 'key 文件里就是这把 key')

    // key 文件长度不对：会尝试重建，但 'wx' 撞上已存在的文件，
    // 重读仍是坏数据 → 明确报错让人重新登录，不静默换一把 key
    //（静默换 key 等于把已有账号全部解不开）。
    await writeFile(keyPath, Buffer.alloc(7))
    await assert.rejects(() => _internal.localKey(), /key 文件损坏/)
  } finally {
    if (previous === undefined) delete process.env.DOUBAO_WORK_VAULT
    else process.env.DOUBAO_WORK_VAULT = previous
    await rm(keyDir, { recursive: true, force: true })
  }
})

test('seal/unseal：key 换了以后旧密文解不开（GCM 校验失败），不会静默返回垃圾', async () => {
  const rollDir = await mkdtemp(join(tmpdir(), 'vault-roll-'))
  const previous = process.env.DOUBAO_WORK_VAULT
  process.env.DOUBAO_WORK_VAULT = join(rollDir, 'vault')
  try {
    const { _internal } = await import('../lib/vault.mjs')
    const plain = Buffer.from('{"uid":"k1","cookies":[]}', 'utf8')
    const sealed = await _internal.seal(plain)
    assert.deepEqual(await _internal.unseal(sealed), plain)

    // 删掉 key 文件后再解：会生成新 key，旧密文必然过不了 GCM
    const { rm: remove } = await import('node:fs/promises')
    await remove(_internal.keyFile())
    await assert.rejects(() => _internal.unseal(sealed))
  } finally {
    if (previous === undefined) delete process.env.DOUBAO_WORK_VAULT
    else process.env.DOUBAO_WORK_VAULT = previous
    await rm(rollDir, { recursive: true, force: true })
  }
})

test('清理', async () => {
  await rm(dir, { recursive: true, force: true })
})
