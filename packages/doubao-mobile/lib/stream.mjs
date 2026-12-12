/**
 * 豆包工作的服务端事件流。
 *
 * 它给的不是 OpenAI 的 SSE，而是一套带补丁语义的事件：
 *  - FULL_MSG_NOTIFY / STREAM_MSG_NOTIFY：整块消息
 *  - STREAM_CHUNK：带 patch_op 的增量补丁
 *  - CHUNK_DELTA：只给文字的最短增量，靠上一块的上下文
 *  - SSE_ACK / SSE_REPLY_END：会话确认与结束
 *
 * 文本以 block 为单位（block_type 10000 正文 / 10040 思考），
 * 所以必须维护 block 表做增量拼接，不能简单地把文本串起来。
 */
import { createHash } from 'node:crypto'
import { ProviderError, upstreamError } from './errors.mjs'
import { extractQuestions } from './ask-human.mjs'
import { extractFileBlock, httpsUrl } from './sandbox-files.mjs'

// 任务流在结束标记前被截断时，正文已经基本完整，不能整条丢掉（S1）。
// 用一条带稳定标记的尾注说明「可能不完整」：调用方既能拿到已收到的内容，
// 又能靠 `stream_truncated` 字面量判断这条回复是否完整。
const TRUNCATED_NOTE = '\n\n---\n[豆包工作任务] 事件流在任务结束标记前关闭（stream_truncated）：以上为已收到的内容，可能不完整。\n'

/** 只解析 data: 行的事件流 */
async function* events(response) {
  if (!response.body) throw new ProviderError('豆包返回了空事件流。', 502, 'empty_stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let cut
      while ((cut = nextEventEnd(buffer)) !== -1) {
        const raw = buffer.slice(0, cut.start)
        buffer = buffer.slice(cut.end)
        const event = parseEvent(raw)
        if (event) yield event
      }
    }
    buffer += decoder.decode()
    const tail = parseEvent(buffer)
    if (tail) yield tail
  } finally {
    try { await reader.cancel() } catch { /* 已结束 */ }
    try { reader.releaseLock() } catch { /* 已释放 */ }
  }
}

/**
 * 找下一个事件结束位置。
 *
 * SSE 规范里行结束符可以是 CRLF、LF 或单独的 CR，事件之间用空行分隔，
 * 所以三种组合都要认。只按 "\n\n" 切会在 CRLF 源上漏事件。
 */
function nextEventEnd(buffer) {
  const lf = buffer.indexOf('\n\n')
  const crlf = buffer.indexOf('\r\n\r\n')
  const cr = buffer.indexOf('\r\r')

  let start = -1
  let end = -1
  if (crlf >= 0) { start = crlf; end = crlf + 4 }
  if (cr >= 0 && (start < 0 || cr < start)) { start = cr; end = cr + 2 }
  if (lf >= 0 && (start < 0 || lf < start)) { start = lf; end = lf + 2 }
  return start < 0 ? -1 : { start, end }
}

/**
 * 取出一个消息里的块数组。
 *
 * 上游有两种给法：直挂 `content_block`，或者放在 `content` 里、是一段 JSON 编码
 * 的块数组。只认前者会漏掉整条消息，所以两种都要看。
 * `content` 是纯文本时包成一个文本块，不要当空处理。
 */
function blocksOf(holder) {
  if (!holder || typeof holder !== 'object') return []
  if (Array.isArray(holder.content_block)) return holder.content_block
  const raw = holder.content
  if (Array.isArray(raw)) return raw
  // content 可能是再包一层的对象，块挂在它下面
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.content_block)) return raw.content_block
    return []
  }
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) return parsed
      } catch { /* 不是块数组，按纯文本处理 */ }
    }
    // 纯文本也要给块一个合成 id：apply 按 block_id 建表，没有 id 会直接判 invalid_stream（S12）。
    // 用内容哈希当 id，同一条消息里的相同纯文本会落到同一块上，增量拼接仍然成立。
    if (text) return [{ block_id: `plain-${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`, content: { text_block: { text: raw } } }]
  }
  return []
}

function parseEvent(raw) {
  if (!raw.trim()) return undefined
  let name = 'message'
  const data = []
  // 三种行结束符都可能出现，统一成 \n 再按行处理
  for (const line of raw.split(/\r\n|\r|\n/)) {
    if (line.startsWith('event:')) name = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trim())
  }
  return { event: name, data: data.join('\n') }
}

/**
 * 把豆包事件流翻译成 { content } / { reasoning_content } 增量。
 *
 * 只连发一个块、且服务端已经在流里报错时，这里抛出对应状态码，
 * 让网关能按 401 / 429 做故障切换而不是当成空回复。
 */
export async function* readDoubao(response, signal, observe = async () => {}, onUsage = undefined, options = {}) {
  const type = response.headers.get('content-type') || ''
  if (!type.includes('text/event-stream')) {
    const text = await response.text()
    let payload
    try { payload = JSON.parse(text) } catch { payload = { message: text.slice(0, 300) } }
    throw upstreamError(payload)
  }

  const blocks = new Map()
  const taskMode = options.taskMode === true
  // 任务块的去重状态。上游会用 patch_type=2 反复重发同一块（进度、最终结果、
  // 图片常常各来两遍），只按 block_id 记已发过什么，重复的补丁不再重复输出。
  const taskStatuses = new Set()
  // 连续相同状态文本的去重（S3）：抓包里同一句「正在读取 doubao creative design 技能」
  // 挂在三个不同 block_id 上，只按 block_id 去重会原样输出三遍。
  // 规则：**只折叠连续重复**——同一句紧跟着再来才跳过；中间隔了不同的状态就照常输出。
  // 这样重复的操作不会被刷屏，真实的多轮进度（读完 → 再读 → 再读完）也不会被吞掉。
  let lastStatusText = ''
  const taskResults = new Set()
  // 10010 / 10084 收集到的图片，按图片 key 去重并保持首次出现的顺序。
  // 同一 key 的 rich 原图后到时只替换值（换 URL），不改变组内顺序——
  // 系列图（01–03 / 04–06 / 07–09）的先后就是交付顺序，不能因为去重换成 Map.set 而重排。
  const taskImages = new Map()
  // 10085 meta_info_block 的 pos 是父文本块里的 UTF-8 字节偏移（S2）。
  // 记录每个 10085 块挂在哪个文本块下、偏移是多少，等父块真正长到那个位置再插图。
  const imageAnchors = new Map()
  // 按 pos 插过的图片 key；剩下的（父块位置始终没到 / 对不上）在结尾统一补到末尾。
  const placedImages = new Set()
  // 10019 工具结果（shell / 文档正文）：正文里不插入，结尾用「工具结果」小节统一交付（S4）。
  const toolResults = []
  // 10020 file_block：云端沙箱写出的产物文件（含 uri 与签名下载 url），去重保序。
  const taskFiles = new Map()
  // 进度行同理：沙箱的「正在读取技能 / 正在生成图片」不该夹在助手正文中间，
  // 攒成一段紧凑的任务进度，结尾统一交付（S4）。一行都不删。
  const statusLines = []
  // 仍在等答案的澄清问题组，按 clarify_id 记录；流结束时还剩下就报 409。
  // 延后到流结束再判是必要的：同一澄清先以 status=1 到达，随后可能以 status=2
  // （已带答案）重发，提前抛会把已答的误报成未答。
  const pendingAsks = new Map()
  // 已经通过 onAskHuman 回调交过一次的问题组（同一 clarify_id 只触发一次）。
  const dispatchedAsks = new Set()
  const pendingDispatches = []
  // 已经消解的澄清（S10）：抓包里同一组问题先 status=1，随后 status=2 带着选项回来。
  // 插件没介入时标「已自动确认（插件未介入）」；由插件/调用方回填时标「已确认需求」。
  const answeredAsks = new Map()
  let finished = false
  let produced = false
  // 任务模式里「真实内容」是否出现过（S14）。状态行不算，见结尾的 empty_stream 判定。
  let realContent = false
  // 已产出的正文（不含任务小节的附加说明），截断时原样挂到错误上（S1）。
  let emitted = ''
  // 上游在 patch_object=50 里给的真实 token 用量，流结束时交出去
  let reported

  /** 一条状态行是否应该输出：只折叠连续出现的同一句。 */
  function acceptStatus(text) {
    if (text === lastStatusText) return false
    lastStatusText = text
    return true
  }

  /**
   * 10085 的 pos 落到哪个文本块、哪个字节偏移。
   *
   * 抓包里 pos 与父文本块（parent_id 指向的那个 10000 块）的 UTF-8 字节数
   * 恰好相等：pos=50 ↔ 父块 50 字节、pos=31 ↔ 31 字节、pos=49 ↔ 49 字节。
   * 所以 pos 是**父文本块内**的字节偏移，不是整条回复的偏移。
   * 解析不到父块、或偏移不是非负整数时不落位，留给末尾兜底。
   */
  function anchorOf(block) {
    if (block.block_type !== 10085) return undefined
    const pos = block.content?.meta_info_block?.pos
    if (!Number.isInteger(pos) || pos < 0) return undefined
    return { parent: block.parent_id || '', pos }
  }

  /** 一个块的字节数（UTF-8）。pos 是按字节算的，不能拿 UTF-16 的 length 比。 */
  function bytesOf(block) {
    return typeof block?.text === 'string' ? Buffer.byteLength(block.text, 'utf8') : 0
  }

  /** 到目前为止已经交给调用方的正文（只含 10000 文本块，不含任务附加小节）。 */
  function emittedContent() {
    return emitted
  }

  /**
   * 尝试把已经攒够位置的锚点图片插进正文（S2）。
   *
   * 锚点：10085(pos) → 父文本块 textKey。图片：10084 的图片先记在它父块（那个 10085）
   * 的 id 下，等父文本块的 UTF-8 字节数正好等于 pos 时再输出。
   * **只认严格相等**：锚点对不上（插件看到的父块长度和上游给的 pos 不一致）就整组
   * 留到末尾统一补，绝不在错位的地方硬塞图片。
   */
  function* flushAnchors(messageId) {
    if (!taskMode) return
    for (const [textKey, entries] of imageAnchors) {
      if (!textKey.startsWith(`${messageId}:`)) continue
      const bytes = bytesOf(blocks.get(textKey))
      for (const entry of entries) {
        if (entry.placed || bytes !== entry.pos) continue
        const owned = [...taskImages.values()].filter((image) => image.anchorId === entry.id)
        // 10084 的图片还没到：先不判定，等图片补丁到了再来一次
        if (!owned.length) continue
        for (const image of owned) {
          if (placedImages.has(image.key)) continue
          placedImages.add(image.key)
          yield { content: `\n\n${imageMarkdown(image)}\n\n` }
        }
        entry.placed = true
      }
    }
  }

  function* apply(messageId, updates, operation = 2) {
    for (const block of updates || []) {
      if (!block?.block_id) throw new ProviderError('豆包内容块缺少标识。', 502, 'invalid_stream')
      const key = `${messageId}:${block.block_id}`
      const prior = blocks.get(key)
      const type = block.patch_type ?? operation
      if (type === 3 || block.is_deleted) {
        if (prior?.text) throw new ProviderError('豆包撤回了已发送的内容。', 502, 'replaced_stream')
        blocks.delete(key)
        continue
      }
      if (type !== 1 && type !== 2) throw new ProviderError(`未知的内容块操作 ${type}。`, 502, 'invalid_stream')

      const current = { ...prior, ...block, text: prior?.text ?? '' }
      blocks.set(key, current)

      if (taskMode) {
        // 10085：图片占位符，记下它挂在哪个文本块的哪个字节偏移（S2）。
        // 10084 的 parent_id 指向这个 10085，图片按 anchorId 归属到对应锚点。
        const anchor = anchorOf(block)
        if (anchor) {
          const list = imageAnchors.get(`${messageId}:${anchor.parent}`) ?? []
          list.push({ id: block.block_id, pos: anchor.pos, placed: false })
          imageAnchors.set(`${messageId}:${anchor.parent}`, list)
        }
        // 人机澄清（10082）：status=1 表示还在等用户回答。有 onAskHuman 回调时在流中途
        // 触发旁路回填；没有回调（或未作答）则留到流结束，如果没被后续 status=2 消解
        // 就报 409 task_interaction_required，交给调用方处理。
        const ask = block.content?.interaction_ask_block
        if (ask) {
          const askKey = String(ask.clarify_id ?? block.block_id)
          const pending = questionsOf(ask).filter((question) => Number(question?.answer?.status) !== 2)
          if (pending.length) {
            pendingAsks.set(askKey, { rawBlock: ask, pending })
            if (!dispatchedAsks.has(askKey) && typeof options.onAskHuman === 'function') {
              dispatchedAsks.add(askKey)
              pendingDispatches.push({ key: askKey, rawBlock: ask, extracted: extractQuestions(ask) })
            }
          } else {
            pendingAsks.delete(askKey)
            // 从待答变成已答：整组问题连同选中的选项记下来，结尾作为说明输出（S10）。
            const answered = questionsOf(ask).filter((question) => Number(question?.answer?.status) === 2)
            if (answered.length) answeredAsks.set(askKey, { questions: questionsOf(ask), answered, intervened: dispatchedAsks.has(askKey) })
          }
        }

        const status = taskStatus(block)
        const statusKey = status ? `${block.block_id}:${status}` : ''
        // 同一个 block_id 上的同一句只输出一次；同一句在不同 block_id 上连续出现也只输出一次（S3）。
        // 命中后先攒着，正文之后作为「任务进度」小节统一输出（S4），不夹进正文。
        if (status && !taskStatuses.has(statusKey) && acceptStatus(status)) {
          taskStatuses.add(statusKey)
          statusLines.push(status)
        }
        // 只有 is_finish 的补丁才带完整结果；进度补丁里没有 display_content，
        // 提前输出会把半截/空结果当成最终交付。
        // 工具结果不直接混进正文（S4）：攒到结尾，用固定的「工具结果」小节交付，
        // 正文只保留模型自己说的话。一条都不丢，调用方仍能拿到 ls 输出和技能正文。
        const fileResult = doneBlock(block) ? taskFileResult(block) : ''
        if (fileResult && !taskResults.has(block.block_id)) {
          taskResults.add(block.block_id)
          realContent = true
          toolResults.push(fileResult)
        }
        const artifact = extractFileBlock(block)
        if (artifact) {
          realContent = true
          const priorFile = taskFiles.get(artifact.key)
          taskFiles.set(artifact.key, priorFile ? {
            ...priorFile,
            ...artifact,
            url: artifact.url || priorFile.url,
            uri: artifact.uri || priorFile.uri,
            size: artifact.size ?? priorFile.size,
            path: artifact.path || priorFile.path,
          } : artifact)
        }
        for (const image of taskImagesOf(block)) {
          const prior = taskImages.get(image.key)
          // 10084 的 origin URL 比 10010 的缩略图更清楚，同 key 时优先保留 rich 版本；
          // 反过来则保留已有的，避免被缩略版本覆盖。
          // anchorId：10084 归属到它的父 10085（能按 pos 落位）；10010 没有锚点。
          const entry = { ...image, anchorId: image.rich ? block.parent_id : undefined }
          if (!prior) taskImages.set(image.key, entry)
          else {
            // 保留原来的插入位置：rich 原图只是把同一个 key 的 URL 换成更清楚的版本
            if (entry.rich && !prior.rich) { prior.url = entry.url; prior.rich = true }
            if (entry.anchorId && !prior.anchorId) prior.anchorId = entry.anchorId
          }
        }
        // 图片是和 10085 占位符分两个补丁到的，哪边后到都要再试一次落位
        yield* flushAnchors(messageId)
      }

      const text = block.content?.text_block?.text
      if (text === undefined) continue
      if (typeof text !== 'string') throw new ProviderError('豆包文本字段类型发生变化。', 502, 'invalid_stream')

      const next = type === 1 ? current.text + text : text
      if (!next.startsWith(current.text)) throw new ProviderError('豆包改写了已发送的内容。', 502, 'replaced_stream')
      const delta = next.slice(current.text.length)
      current.text = next
      if (!delta) continue

      // 沿 parent 链判断这块属于正文还是思考
      let reasoning = current.block_type === 10040
      let parent = current
      const seen = new Set()
      while (parent.parent_id) {
        if (seen.has(parent.parent_id)) throw new ProviderError('豆包内容块父级成环。', 502, 'invalid_stream')
        seen.add(parent.parent_id)
        parent = blocks.get(`${messageId}:${parent.parent_id}`)
        if (!parent) break
        reasoning ||= parent.block_type === 10040
      }
      produced = true
      if (taskMode && !reasoning) realContent = true
      if (!reasoning) emitted += delta
      yield reasoning ? { reasoning_content: delta } : { content: delta }
      // 正文块长过了 10085 指定的位置就再也插不进去了，兜底到末尾（S2）
      yield* flushAnchors(messageId)
    }
  }

  let lastChunk
  for await (const event of events(response)) {
    signal?.throwIfAborted()
    if (event.event === 'gateway-error') throw upstreamError(safeJson(event.data))
    const data = safeJson(event.data)
    await observe(event.event, data)

    if (event.event === 'STREAM_ERROR' || data.error_code || data.error_details?.has_error) {
      throw upstreamError({ ...data, message: data.error_msg || data.error_details?.error_message })
    }
    if (event.event === 'SSE_REPLY_END' && data.end_type === 3) { finished = true; break }
    if (event.event === 'FULL_MSG_NOTIFY' && data.message?.user_type === 2) {
      yield* apply(data.message.message_id, blocksOf(data.message))
    }
    // 和 FULL_MSG_NOTIFY 一样只认 bot（user_type=2）的消息（S13）。
    // 抓包里唯一的 STREAM_MSG_NOTIFY 是 10091 elapsed_block，user_type=2；守卫不影响它。
    // 缺 user_type 时放行：老载荷没有这个字段，不能因为它一律丢掉正文。
    if (event.event === 'STREAM_MSG_NOTIFY') {
      const userType = data.meta?.user_type
      if (userType === undefined || userType === 2) {
        yield* apply(data.meta.message_id, blocksOf(data.content))
      }
    }
    if (event.event === 'STREAM_CHUNK') {
      for (const patch of data.patch_op || []) {
        // patch_object=50 是上游的附注（token 用量、性能标记），不是内容块。
        // 这里把 context_window_usage 记下来交给调用方——它是上游真实的 token 数，
        // 比我们按字符估算的准得多。
        if (patch.patch_object === 50) {
          const ext = patch.patch_value?.ext
          const rawUsage = ext?.context_window_usage
          if (rawUsage) {
            try { reported = JSON.parse(rawUsage) } catch { /* 格式变了就当没有 */ }
          }
          continue
        }
        if (patch.patch_object !== 1) continue
        const blocks_ = patch.patch_value.content_block
        // CHUNK_DELTA 的上下文只对「紧邻的那一个块」有效（S11）。一次补丁带多个块
        // （或者压根不是文本块）之后，上一块的上下文就过期了，必须清掉；
        // 否则后续的 delta 会续写到旧块上，或命中没有 text_block 的块直接 invalid_stream，
        // 把整条回复连同已收到的正文一起丢掉。清空后，真正无上下文的 delta 仍然报错。
        lastChunk = blocks_?.length === 1 && blocks_[0]?.content?.text_block
          ? { message: data.message_id, block: blocks_[0] }
          : undefined
        yield* apply(data.message_id, blocks_, patch.patch_type)
      }
    }
    if (event.event === 'CHUNK_DELTA') {
      if (!lastChunk?.block?.content?.text_block) throw new ProviderError('豆包增量缺少文本块上下文。', 502, 'invalid_stream')
      yield* apply(lastChunk.message, [{ ...lastChunk.block, patch_type: 1, content: { text_block: data } }], 1)
    }
    if (pendingDispatches.length && typeof options.onAskHuman === 'function') {
      for (const item of pendingDispatches.splice(0)) {
        await options.onAskHuman(item.rawBlock, item.extracted)
      }
    }
  }

  // 普通对话维持原样：没有 end_type:3 就算失败，不返回半截回答。
  // 任务模式的截断在文末按「有没有真实内容」分别处理（S1）。
  // 注意不能对任务模式也无条件抛：那样会一边把正文按增量吐出去、一边以 502 收尾，
  // 调用方会看到「先成功再报错」。
  if (!finished && !taskMode) throw new ProviderError('豆包事件流提前结束。', 502, 'incomplete_stream')
  // 澄清没被后续补丁消解：抛 409，并把问题/选项带出去。这个错误发生在流内部，
  // 调用方会中止上游读取；服务端任务此时可能还在等输入，所以 chat.mjs 对
  // task_interaction_required 走延迟清理，不立刻删除会话。
  if (taskMode && pendingAsks.size) {
    const [firstKey, firstEntry] = [...pendingAsks.entries()][0]
    const pendingAsk = firstEntry.pending
    const rawBlock = firstEntry.rawBlock
    const details = pendingAsk.map((question) => {
      const title = String(question.title ?? question.question ?? question.question_id ?? '未命名问题')
      const options = (question.options ?? []).map((option) => String(option?.label ?? '')).filter(Boolean)
      return `- ${title}${options.length ? `（选项：${options.join('、')}）` : ''}`
    }).join('\n')
    const error = new ProviderError(
      `豆包工作任务需要人工澄清，请通过 /v1/doubao/ask_human 或 onAskHuman 回填答案：\n${details}`,
      409, 'task_interaction_required',
    )
    error.clarifyId = String(rawBlock?.clarify_id ?? firstKey)
    error.rawBlock = rawBlock
    error.questions = pendingAsk.map((question) => ({
      id: question.question_id ?? '',
      title: String(question.title ?? question.question ?? ''),
      required: question.required === true,
      allowText: question.question_capability?.allow_text === true,
      ...(question.question_capability?.text_placeholder ? { textPlaceholder: String(question.question_capability.text_placeholder) } : {}),
      options: (question.options ?? []).map((option) => ({
        id: option?.option_id ?? '',
        label: String(option?.label ?? ''),
        description: String(option?.description ?? ''),
      })),
    }))
    throw error
  }
  // 澄清消解后也要出现在输出里（S10）：只列实际回填的标题与选项，
  // 不编造任何问题或答案。放在工具结果之前，读者先看到「问过什么」。
  if (taskMode) {
    for (const ask of answeredAsks.values()) {
      const lines = ask.questions.map((question) => {
        const title = String(question.title ?? question.question ?? question.question_id ?? '未命名问题')
        const ids = Array.isArray(question.answer?.selected_option_ids) ? question.answer.selected_option_ids : []
        const labels = ids.map((id) => String((question.options ?? []).find((option) => option?.option_id === id)?.label ?? id))
        return labels.length ? `- ${title} → ${labels.join('、')}` : `- ${title}`
      })
      const header = ask.intervened
        ? '[豆包工作任务] 已确认需求：'
        : '[豆包工作任务] 已自动确认需求（插件未介入选项）：'
      yield { content: `\n\n${header}\n${lines.join('\n')}\n` }
    }
  }

  // 工具结果不混进正文，结尾用固定小节交付（S4）：正文保持模型自己的话为主，
  // shell 输出、技能正文、10020 沙箱产物文件链接仍然完整保留在这里，调用方需要时按小节取。
  // 工具结果用代码围栏包住：结果是沙箱原文，不当作 markdown 渲染。
  if (taskMode && (statusLines.length || toolResults.length || taskFiles.size)) {
    const parts = ['\n\n---\n## 任务执行记录']
    if (statusLines.length) {
      parts.push(`\n### 进度（${statusLines.length} 条）\n${statusLines.map((line) => `- ${line}`).join('\n')}`)
    }
    if (toolResults.length) {
      const joined = toolResults.map((result) => result.trim()).join('\n\n')
      parts.push(`\n### 工具结果（${toolResults.length} 项）\n\`\`\`text\n${joined}\n\`\`\``)
    }
    if (taskFiles.size) {
      const lines = [...taskFiles.values()].map((file) => {
        const meta = [
          file.size !== undefined ? `${file.size} B` : '',
          file.path ? `path: \`${file.path}\`` : '',
          file.uri ? `uri: \`${file.uri}\`` : '',
        ].filter(Boolean).join(' · ')
        const head = file.url ? `[${file.name}](<${file.url}>)` : file.name
        return meta ? `- ${head}（${meta}）` : `- ${head}`
      })
      parts.push(`\n### 产物文件（${taskFiles.size} 个）\n${lines.join('\n')}`)
    }
    yield { content: `${parts.join('\n')}\n` }
  }
  if (taskMode) {
    // 没能按 10085 的 pos 落位的图片，统一补在末尾（S2）。已按位置插过的跳过。
    // 图片只要存在就算「有真实内容」，纯图片任务照常算正常完成。
    for (const image of taskImages.values()) {
      if (placedImages.has(image.key)) { realContent = true; continue }
      placedImages.add(image.key)
      realContent = true
      yield { content: `\n\n${imageMarkdown(image)}\n\n` }
    }
    // S1：任务流在 end_type:3 之前就断了（真实流是 end_type:1 → 2 → 3，
    // 代理或空闲超时卡在中间就会截断；22:56 的六份任务流里四份没有 SSE_REPLY_END）。
    // 「真实内容」包括正文、10019 工具结果、10020 产物文件、图片；只有这样才补一句可能不完整的尾注。
    // 这里只发尾注，不在这里抛：状态行在任务模式下不算内容（S14），
    // 只有进度条的截断流仍要按错误处理，判定统一交给下面的空流分支。
    if (!finished && (realContent || toolResults.length || taskFiles.size || taskImages.size)) yield { content: TRUNCATED_NOTE }
  }
  // 空流判定：
  //  - 任务模式只看真实内容（10000 正文 / 10019 结果 / 10020 产物 / 图片），状态行不算（S14）；
  //    一行真实内容都没有、连收尾标记也没到，说明是「流断了」而不是「任务做完了」，
  //    报 incomplete_stream，并把已产出的正文挂到 error.partialContent 上（S1）。
  //  - 普通对话沿用 produced，报错码不变。
  if (taskMode && !realContent && !toolResults.length && !taskFiles.size && !taskImages.size && !finished) {
    const error = new ProviderError('豆包事件流提前结束。', 502, 'incomplete_stream')
    error.partialContent = emittedContent()
    throw error
  }
  if (taskMode ? !realContent : !produced) throw new ProviderError('豆包事件流没有回复正文。', 502, 'empty_stream')
  // 把上游报的真实用量交出去。它比按字符估算的准：里面还包含豆包自己
  // 拼上去的系统提示词和上下文（约 1.2 万 token），估算看不到这部分。
  if (reported && onUsage) onUsage(reported)
}

/** 一张图的 markdown。alt 固定，UI 侧按这个识别任务生成的配图。 */
function imageMarkdown(image) {
  return `![豆包生成图片](<${image.url}>)`
}

/** 补丁是否已 marked final。只有 final 补丁才携带完整结果。 */
function doneBlock(block) {
  return block?.is_finish === true
}

/** 澄清块里的问题数组；兼容字段缺失 */
function questionsOf(ask) {
  return Array.isArray(ask?.questions) ? ask.questions : []
}

/** 进度行：文件操作 / 图片生成的 header summary 或 gen_image summary */
function taskStatus(block) {
  const content = block.content ?? {}
  if (block.block_type === 10019) return String(content.file_operation_block?.header?.summary ?? '').trim()
  if (block.block_type === 10010) return String(content.gen_image_block?.summary ?? '').trim()
  return ''
}

/**
 * 10019 文件操作的最终结果 → 可读文本。
 * 只在 is_finish 时调用（见 apply），进度补丁里没有最终结果。
 * 实测两种形状（都真实存在，必须都认）：
 *   旧（2026-12-03 抓包）：display_content
 *     shell：display_content = { operation, result, exit_code }
 *     md   ：display_content = { file_name, result }
 *   新（2026-12-04 实测）：没有 display_content，结果在 content 字符串里
 *     shell / text（operation_type=1）：content 原文就是「命令 + Exit code N + 输出」
 *     md / 其它（operation_type=2）   ：content 是写入确认，文件名另在 file_name / path
 * display_content 存在时完全走旧路径，绝不回退读 content（两者同时出现只输出一次）。
 */
function taskFileResult(block) {
  if (block.block_type !== 10019) return ''
  const op = block.content?.file_operation_block
  const display = op?.display_content
  if (display && typeof display === 'object') return displayFileResult(op, display)
  return contentFileResult(op)
}

/** 旧形状：display_content。行为保持不变。 */
function displayFileResult(op, display) {
  const lines = []
  // 小节里混着 shell 与文档正文，得带出处，否则一段 ls 输出和一篇技能正文分不清
  const source = op.file_name || op.path || ''
  if (op.file_type === 'shell' || display.operation !== undefined) {
    if (source) lines.push(`# ${source}`)
    if (display.operation) lines.push(`$ ${String(display.operation)}`)
    if (display.result !== undefined && display.result !== '') lines.push(String(display.result))
    if (display.exit_code !== undefined) lines.push(`(exit ${display.exit_code})`)
  } else {
    if (display.file_name || source) lines.push(`# ${String(display.file_name || source)}`)
    if (display.result !== undefined && display.result !== '') lines.push(String(display.result))
  }
  if (!lines.length) return ''
  return lines.join('\n')
}

/**
 * 新形状：content 字符串。
 *
 * shell 结果（file_type text/shell 或 operation_type=1）：content 已是「命令 → Exit code N →
 * 输出」的完整原文，逐字交付，不再自己拼 `$` 行——命令就在 content 第一行里，重复拼会变成两遍。
 * 文件写入（md 或 operation_type=2）：用 file_name / path 当出处行，content 原文作结果。
 * 两者都没有可用 content 时返回 ''，不凭字段编造结果。
 */
function contentFileResult(op) {
  const content = op?.content
  if (typeof content !== 'string' || !content.trim()) return ''
  const source = String(op.file_name || op.path || '')
  const lines = []
  if (source) lines.push(`# ${source}`)
  lines.push(content)
  return lines.join('\n')
}

/**
 * 从任务块里取图片，返回 [{ key, url, rich }]。
 *
 * 两个来源各有用处：
 *  - 10010 gen_image_block：images[].uri / full_size_url（缩略版本，带 watermark）
 *  - 10084 rich_media_layout_block：media[].creation.image.image_ori.url（原图）
 * 两者内容是同一张图，所以 key 统一取 URL 里的文件基名（tos-cn-i-.../xxx.jpeg），
 * 同一个 key 后到的 rich 版本会替换先到的缩略版本，最终只输出一次。
 * 只接受 https URL。
 */
function taskImagesOf(block) {
  const out = []
  if (block.block_type === 10010) {
    const images = block.content?.gen_image_block?.images
    if (!Array.isArray(images)) return out
    for (const image of images) {
      const raw = image?.uri ?? (Array.isArray(image?.full_size_url) ? image.full_size_url[0] : image?.full_size_url)
      const safe = httpsUrl(raw)
      if (!safe) continue
      out.push({ key: imageKey(safe), url: safe, rich: false })
    }
    return out
  }
  if (block.block_type === 10084) {
    const media = block.content?.rich_media_layout_block?.media
    if (!Array.isArray(media)) return out
    for (const item of media) {
      const image = item?.creation?.image
      const raw = image?.image_ori?.url ?? image?.image_preview?.url ?? image?.image_thumb?.url
      const safe = httpsUrl(raw)
      if (!safe) continue
      out.push({ key: imageKey(safe), url: safe, rich: true })
    }
  }
  return out
}

/**
 * 图片去重键：取路径里最后一个形如 .../rc_gen_image/<hash>.jpeg 的部分。
 * 同一张图的 uri / thumb_url / image_ori 只差 ~tplv 变换后缀，基名相同。
 * 解析不出基名就退回整条 URL——宁可少去重，也不要把两张不同的图并成一张。
 */
function imageKey(url) {
  try {
    const { pathname } = new URL(url)
    const match = pathname.match(/([^/]+?)(?:~[^/]*)?$/)
    return match?.[1] ?? url
  } catch { return url }
}

function safeJson(text) {
  if (!text) return {}
  try { return JSON.parse(text) } catch { return { message: text.slice(0, 300) } }
}
