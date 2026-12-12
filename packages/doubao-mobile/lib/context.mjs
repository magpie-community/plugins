/**
 * 会话复用以命中上游缓存。
 *
 * 之前每次请求都建新会话（conversation_id 为空、need_create_conversation 为 true），
 * 并把完整历史序列化成一条消息发过去。服务端两边都拿不到好处：
 *   - 每次都是新会话，上下文从零开始；
 *   - 历史每次都重发，缓存命中率永远是 0%。
 *
 * 实测网页版的做法（抓包 + 复现）：
 *   第一轮 need_create_conversation=true，拿到 conversation_id；
 *   第二轮传同一个 id、need_create_conversation=false、last_message_index 递增，
 *   只发新消息，历史由服务端保存。第二轮验证模型确实记得上一轮。
 *
 * 所以这里做的是：给「一段对话」算一个稳定的键，把 conversation_id 存下来复用。
 *
 * 键怎么算：用**除最后一条之外的全部消息**做 sha256。
 *   - 同一段历史继续聊 → 前缀不变 → 命中同一个会话，上游只算新增部分
 *   - 历史被改（编辑、重生成、换分支） → 前缀变了 → 键不同 → 开新会话
 *   - 新对话 → 前缀为空 → 键固定为空，走首次创建
 *
 * 为什么不复用「临时会话」那套清理逻辑：临时会话（conversation_type=3）是用完即删的，
 * 删了就没有上下文可复用。这里是长期会话，由 TTL + 数量上限收口。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 会话闲置超过这个时间就丢弃，避免无限堆积 */
const TTL_MS = 2 * 60 * 60_000
/** 每个账号最多保留多少条会话记录 */
const MAX_ENTRIES = 32

function cacheRoot() {
  if (process.env.DOUBAO_WORK_CACHE) return process.env.DOUBAO_WORK_CACHE
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'magpie-doubao')
  }
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'magpie-doubao')
}

/**
 * 算会话键。
 *
 * @param {Array} messages 归一化后的对话消息（不含 system / developer）
 * @param {object} selected 选中的模型
 * @returns {{ key: string, prefixCount: number }}
 */
export function conversationKey(messages, selected) {
  // 最后一条是这次要问的，不参与前缀——它变了不该导致换会话
  const prefix = messages.slice(0, -1)
  const shape = {
    // 换模型就得换会话：不同模型的上下文不通用
    model: `${selected.key}|${selected.modeId}|${selected.agentMode}`,
    // 工具定义变了也换：工具是会话级设定
    history: prefix.map((m) => [m.role, m.content, m.tool_calls ? m.tool_calls.length : 0]),
  }
  if (!prefix.length) return { key: 'empty', prefixCount: 0 }
  return {
    key: createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 32),
    prefixCount: prefix.length,
  }
}

/**
 * 算「下一轮」的会话键。
 *
 * 本轮查复用用的是 conversationKey(本轮 conversation)——它拿掉最后一条（本轮的用户提问）
 * 作前缀。会话复用要在**本轮结束后**就把下一次的键存好，这样下一轮一查就命中。
 * 下一轮查的键 = 下一轮 conversation 去掉末尾提问 = [本轮 conversation + 本轮助手回复]。
 * 但 conversationKey 自己还会再切掉末尾，所以这里补一个不参与哈希的占位消息垫在最后，
 * 让那一步丢掉的是占位而不是助手回复本身。
 *
 * 直接 conversationKey([...conversation, {assistant}]) 会把助手回复一起丢掉，得到的是
 * 本轮自己的键，永远对不上下轮——这正是命中率恒为 0 的根因。
 */
export function nextRoundKey(conversation, selected, assistantText) {
  return conversationKey([...conversation, { role: 'assistant', content: String(assistantText ?? '') }, { role: 'user', content: '' }], selected)
}

export class ConversationRegistry {
  constructor(session) {
    this.session = session
    this.dir = join(cacheRoot(), 'contexts', createHash('sha256').update(`${session.profile}:${session.uid}`).digest('hex'))
  }

  file(key) {
    return join(this.dir, `${key}.json`)
  }

  /** 读出这个键对应的会话记录，没有就返回 undefined */
  async get(key) {
    if (key === 'empty') return undefined
    try {
      const raw = await readFile(this.file(key), 'utf8')
      const record = JSON.parse(raw)
      if (!record?.conversationId) return undefined
      if (Date.now() - (record.updatedAt ?? 0) > TTL_MS) return undefined
      return record
    } catch {
      return undefined
    }
  }

  /** 记下会话 id 与当前进度 */
  async put(key, record) {
    if (key === 'empty') return
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const next = { ...record, updatedAt: Date.now() }
    const temp = `${this.file(key)}.${randomUUID()}.part`
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 })
    await rename(temp, this.file(key))
  }

  /** 清掉过期和超量的记录 */
  async prune() {
    let names
    try { names = await readdir(this.dir) }
    catch { return }
    const entries = []
    for (const name of names) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue
      const path = join(this.dir, name)
      try {
        const info = await stat(path)
        entries.push({ path, mtime: info.mtimeMs })
      } catch { /* 没了就算了 */ }
    }
    const now = Date.now()
    for (const item of entries) {
      if (now - item.mtime > TTL_MS) await unlink(item.path).catch(() => {})
    }
    const alive = entries.filter((item) => now - item.mtime <= TTL_MS).sort((a, b) => b.mtime - a.mtime)
    for (const item of alive.slice(MAX_ENTRIES)) await unlink(item.path).catch(() => {})
  }
}
