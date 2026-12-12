/**
 * chat completions 端点。
 *
 * 一个请求就是一个新的豆包临时会话：begin 建记录，SSE_ACK 记下 conversation_id，
 * 结束时（成功、报错、被取消都算）调删除接口并核对结果。这样调用方用 Agent
 * 跑一天下来，豆包客户端的侧边栏不会被塞满几百条「未知对话」。
 */
import { randomUUID } from 'node:crypto'
import { prepareRequest, upstreamBody, decodeReply } from './protocol.mjs'
import { readDoubao } from './stream.mjs'
import { selectModel } from './models.mjs'
import { ProviderError, errorResponse } from './errors.mjs'
import { BASE, TASK_LANE } from './session.mjs'
import { ConversationLease } from './lease.mjs'
import { openVerifyWindow, autoWindowEnabled, verifyHint } from './verify.mjs'
import { ConversationRegistry, conversationKey, nextRoundKey } from './context.mjs'
import { uploadImage, uploadFile } from './image.mjs'
import { loadImage, loadFile } from './image-source.mjs'
import { responsesToChat, chatToResponses, responsesEventStream } from './responses.mjs'
import { saveDiagnostic, pruneDiagnostics } from './diag.mjs'
import { askHuman, extractQuestions, buildAskHumanBody } from './ask-human.mjs'
import { getFileUrls, downloadSandboxFile, listSyncFiles } from './sandbox-files.mjs'

const CHAT_TIMEOUT_MS = 180_000
const OFFICE_TASK_TIMEOUT_MS = 6 * 60 * 60_000
const MAX_PENDING_CLARIFICATIONS = 64
// 暂存的 rawBlock 只在这段时间内可回填。上游等澄清的时间远短于此，超过这个
// 时间还没答，那条任务实际上已经没人接续了——再拿旧 block 回填，POST 会回
// ok:true 但什么都没接上。过期就明确回 410，别让调用方以为填成功了。
export const CLARIFY_TTL_MS = 30 * 60_000

/** 409 澄清后暂存原始 10082 block，供随后 POST /v1/doubao/ask_human 按 clarify_id 回填。 */
const pendingClarifications = new Map()

/**
 * 流正常结束后，把「本轮的下一轮键」写进注册表：下一轮一查就命中，不必等 SSE_ACK 那一把
 * （那把只在同轮重试时用得上）。落盘成功后再 prune 一次（TTL + 数量上限）——
 * 两件都是 fire-and-forget：放盘/清理失败绝不能影响已到手的回复，也不阻塞响应。
 */
function rememberNextRound(registry, key, record) {
  registry.put(key, record)
    .then(() => registry.prune())
    .catch(() => {})
}

/**
 * 本轮助手正文：non-stream 直接传已累加的 content；stream 从 tracked() 里把
 * 正文增量（content，不含 reasoning）拼出来。任务/空串不写下一轮键。
 */
function persistNextRound({ prepared, selected, conversation, ctxConversationId, assistantText, lastIndex, registry }) {
  if (!prepared || prepared.taskMode === true) return
  if (!ctxConversationId) return
  if (!assistantText) return
  const { key: nextKey } = nextRoundKey(conversation, selected, assistantText)
  if (nextKey === 'empty') return
  rememberNextRound(registry, nextKey, { conversationId: ctxConversationId, messageIndex: lastIndex + 2 })
}

/**
 * 测试用：把沙箱产物下载时的连接参数换掉（注入 lookup + 本地自签服务器的 CA）。
 * 默认 undefined —— 生产路径始终是 net-guard 那个钉住地址的 lookup。
 */
let sandboxTestConnect

/** 只给测试用；返回旧值，便于还原 */
export function _setSandboxTestConnect(connect) {
  const previous = sandboxTestConnect
  sandboxTestConnect = connect
  return previous
}

function rememberClarification(clarifyId, rawBlock) {
  if (!clarifyId || !rawBlock || typeof rawBlock !== 'object') return
  if (pendingClarifications.size >= MAX_PENDING_CLARIFICATIONS) {
    const oldest = pendingClarifications.keys().next().value
    if (oldest !== undefined) pendingClarifications.delete(oldest)
  }
  pendingClarifications.set(String(clarifyId), { rawBlock, savedAt: Date.now() })
}

/**
 * 按 clarify_id 取暂存的 block。
 * 过期的顺手删掉并返回 { expired: true }，调用方据此回 410 clarify_expired。
 */
function takeClarification(clarifyId) {
  const entry = pendingClarifications.get(clarifyId)
  if (!entry) return undefined
  if (!(Date.now() - (entry.savedAt ?? 0) < CLARIFY_TTL_MS)) {
    pendingClarifications.delete(clarifyId)
    return { expired: true }
  }
  return entry
}

async function readJsonBody(request) {
  try { return await request.json() }
  catch (cause) { throw new ProviderError(`请求不是合法 JSON：${cause.message}`, 400, 'invalid_json', { cause }) }
}

async function handleAskHumanRequest(session, request, signal) {
  const body = await readJsonBody(request)

  const clarifyId = String(body?.clarify_id ?? body?.clarifyId ?? '')
  // 调用方直接传了 raw_block 就不查暂存：那是它自己带着的，不存在过期问题。
  const submitted = body?.raw_block ?? body?.rawBlock
  let pending
  if (!submitted && clarifyId) {
    pending = takeClarification(clarifyId)
    if (pending?.expired) {
      throw new ProviderError(
        `clarify_id=${clarifyId} 已超过 ${Math.round(CLARIFY_TTL_MS / 60_000)} 分钟有效期，任务那边的澄清窗口已经关了；请重新发起任务。`,
        410,
        'clarify_expired',
      )
    }
  }
  const rawBlock = submitted ?? pending?.rawBlock
  if (!rawBlock || typeof rawBlock !== 'object') {
    throw new ProviderError(
      clarifyId
        ? `找不到 clarify_id=${clarifyId} 对应的澄清块，请直接传 raw_block 或重新发起任务。`
        : '缺少 raw_block 或有效的 clarify_id。',
      400,
      'missing_clarify_block',
    )
  }
  await session.ready(signal)
  const answers = body?.answers
  const result = await askHuman(session, rawBlock, answers, signal)
  if (result.ok && clarifyId) pendingClarifications.delete(clarifyId)
  return Response.json(result)
}

function isTextContentType(contentType = '') {
  return /^(text\/|application\/(json|javascript|xml|x-yaml|yaml))/i.test(String(contentType).trim())
}

async function handleFetchFileRequest(session, request, signal) {
  const body = await readJsonBody(request)
  await session.ready(signal)
  const downloaded = await downloadSandboxFile(session, {
    url: body?.url,
    uri: body?.uri,
    type: body?.type ?? 'file',
    maxBytes: body?.max_bytes ?? body?.maxBytes,
  }, signal, sandboxTestConnect)
  const mode = String(body?.encoding || '').toLowerCase()
  if (mode === 'raw') {
    return new Response(downloaded.data, {
      status: 200,
      headers: { 'Content-Type': downloaded.contentType },
    })
  }
  const encoding = mode === 'utf8' || mode === 'base64'
    ? mode
    : (isTextContentType(downloaded.contentType) ? 'utf8' : 'base64')
  return Response.json({
    ok: true,
    content_type: downloaded.contentType,
    size: downloaded.size,
    encoding,
    content: downloaded.data.toString(encoding),
    url: downloaded.url,
    uri: downloaded.uri,
  })
}

async function handleSandboxFilesRequest(session, request, signal) {
  const body = await readJsonBody(request)
  await session.ready(signal)
  const result = await listSyncFiles(session, {
    scope: body?.scope,
    localFileVersion: body?.local_file_version ?? body?.localFileVersion,
  }, signal)
  return Response.json({ ok: true, ...result })
}

export async function chat(session, input, init = {}) {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.origin !== BASE || request.method !== 'POST') {
    return errorResponse(new ProviderError('插件只接受发往豆包网关的 POST 请求。', 400, 'unsupported_endpoint'))
  }
  const pathname = url.pathname.replace(/\/+$/, '')
  const auxHandlers = {
    '/ask_human': handleAskHumanRequest,
    '/fetch_file': handleFetchFileRequest,
    '/sandbox_files': handleSandboxFilesRequest,
  }
  for (const [suffix, handler] of Object.entries(auxHandlers)) {
    if (pathname.endsWith(suffix)) {
      try {
        return await handler(session, request, AbortSignal.timeout(CHAT_TIMEOUT_MS))
      } catch (error) {
        return errorResponse(error)
      }
    }
  }
  // magpie 会把 Responses API 的请求原样转过来（Codex 的 wire_api = "responses"）。
  // 我们的上游是 chat completions 形状，所以这里换个解析器，后续流程完全一样。
  const isResponses = pathname.endsWith('/responses')

  const abort = new AbortController()
  let signal
  let lease
  let upstream
  let prepared
  // 分段计时：40 秒首字这种问题，光看总耗时没法定位是卡在哪一段。
  // 各段都记下来，慢的时候一眼能看出是上传、建会话还是等模型生成。
  const timeline = { started: Date.now() }
  const mark = (name) => { timeline[name] = Date.now() - timeline.started }

  try {
    let body
    try { body = await request.json() }
    catch (cause) { throw new ProviderError(`请求不是合法 JSON：${cause.message}`, 400, 'invalid_json', { cause }) }

    // Codex 走 Responses 协议时传的是 input 而不是 messages，先折成 chat 形状
    if (isResponses) body = responsesToChat(body)

    prepared = prepareRequest(body)
    // 工作任务在服务端沙箱里执行，真实抓包里 SERVEO 端把单轮上限设为
    // STREAM_TIMEOUT_CONTROL.max_retry_duration_ms = 6 小时，所以超时也要放宽到同一量级。
    // 普通对话保持 180 秒不变。
    const timeoutMs = prepared.taskMode ? OFFICE_TASK_TIMEOUT_MS : CHAT_TIMEOUT_MS
    // 单独留一份 timeout 引用：组合信号 aborted 时无法区分「客户端取消」和「超时」，
    // 而任务模式两者都要走延迟清理，普通模式两者都照常清理，所以只是记录状态。
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    signal = AbortSignal.any([request.signal, abort.signal, timeoutSignal])
    await session.ready(signal)
    mark('sessionReady')

    // 刚被要求过人工验证就直接返回，不再打上游。
    // 验证没过之前每多打一次都可能让解除时间推后，客户端重试时尤其明显。
    let left = session.challengeLeft?.() ?? 0
    if (left > 0) {
      // 用户可能已在网页过掉验证，但服务端的放行状态本地不知道。
      // 用只读接口探测一次（至少间隔 30s），放行就提前清除冷却，避免"验证过了还要等满 5 分钟"。
      if (session.probeChallenge) await session.probeChallenge(signal)
      left = session.challengeLeft?.() ?? 0
    }
    if (left > 0) {
      const minutes = Math.ceil(left / 60_000)
      // 默认不自动弹窗口（issue #24）。只在用户显式开了 DOUBAO_VERIFY_WINDOW=auto 时才开。
      if (autoWindowEnabled()) openVerifyWindow(session).catch(() => {})
      // 不带 refused：让 magpie 继续试这个供应商的其他账号。
      // 冷却按账号记，被限的这个在本地挡住，其他账号不受影响。
      throw new ProviderError(
        `豆包风控冷却中（约 ${minutes} 分钟后自动恢复）。${verifyHint(session)}`,
        403, 'captcha_required',
      )
    }

    const catalog = await session.models(signal)
    mark('models')
    const selected = selectModel(catalog, prepared.request)

    // 查这个对话前缀有没有可复用的会话。命中就只发新内容，历史交给服务端——
    // 这是命中上游缓存的关键：新建会话时整段历史每次都要重算。
    // 之前这里永远是新建，所以缓存命中率恒为 0%。
    const registry = new ConversationRegistry(session)
    const { key: ctxKey } = conversationKey(prepared.conversation, selected)
    const reuse = prepared.taskMode ? undefined : await registry.get(ctxKey)
    if (reuse) mark('ctxReuse')
    // 复用时要接着上次的序号；新建从 0 起
    const lastIndex = reuse?.messageIndex ?? 0
    let ctxConversationId = reuse?.conversationId
    // 上游在流末尾报的真实 token 用量，拿到就用它，拿不到再退回估算
    let upstreamUsage

    // 有图片或文件就先上传，拿到 attachment 再拼进消息
    let attachments = []
    const hasImages = Boolean(prepared.images?.length)
    const hasFiles = Boolean(prepared.files?.length)
    if (hasImages || hasFiles) {
      const [imageAttachments, fileAttachments] = await Promise.all([
        hasImages ? Promise.all(prepared.images.map(async (url) => uploadImage(session, await loadImage(url, signal), signal))) : [],
        hasFiles ? Promise.all(prepared.files.map(async (item) => uploadFile(session, await loadFile(item, signal), signal))) : [],
      ])
      attachments = [...imageAttachments, ...fileAttachments]
      mark('attachmentsUploaded')
    }

    upstream = upstreamBody(session, prepared, selected, attachments, reuse)
    // 这一轮实际发给上游的字符数。复用会话时只有新内容，远小于完整 prompt，
    // 两者的差值就是服务端已持有、不用重算的部分。
    const sentChars = upstream.messages[0].content_block
      .filter((b) => b.block_type === 10000)
      .reduce((n, b) => n + (b.content?.text_block?.text?.length ?? 0), 0)

    // 串行：同一账号同一域同一时刻只跑一个对话会话。
    // 并发打上游既容易触发风控，也会让会话清理互相干扰。
    // 锁只覆盖「建会话 + 拿到响应头」，读流时不占锁，否则一个长回复会把队列堵死。
    // 任务走独立的 task 域：它一跑就是几十秒到几分钟，留在默认域里会把
    // 同账号后到的普通对话一路堵到任务结束。
    // taskMode 标记落盘：进程若在任务中途被杀，下次 begin() 见到标记就知道
    // 这条记录属于服务端可能仍在跑的任务，不能按普通记录立刻删。
    lease = new ConversationLease(session, upstream, { taskMode: prepared.taskMode })
    const response = await session.exclusive(async () => {
      await lease.begin()
      mark('leaseBegin')
      return session.request('/chat/completion', upstream, signal, {}, { Accept: 'text/event-stream' }, timeoutMs)
    }, prepared.taskMode ? TASK_LANE : undefined)
    mark('upstreamHeaders')

    const onAskHuman = typeof init?.onAskHuman === 'function'
      ? async (rawBlock, extracted) => {
        const answers = await init.onAskHuman(extracted, rawBlock, signal)
        if (Array.isArray(answers) && answers.length) {
          return askHuman(session, rawBlock, answers, signal)
        }
        return undefined
      }
      : undefined

    async function* tracked() {
      let failure
      let firstDelta = true
      // 本轮流式正文（只累加 content，不含 reasoning），供正常结束后算下一轮键用。
      let assistantText = ''
      // readDoubao 正常返回（收到 SSE_REPLY_END）还是抛错结束。任务模式下
      // 前者表示服务端任务已完成，可以立即删；后者可能只是我们这边断了，
      // 上游任务还在跑。
      let completed = false
      // 是否把任务会话留给服务端继续跑。四种情况：
      //  1. 澄清（409）：上游任务还在等输入，立刻删会让用户没法回看/续答；
      //  2. 客户端取消或超时：任务可能仍在执行，先延迟清理；
      //  3. 其它任何异常收尾（断流 / 网络错误 / 5xx）：无法确认任务已结束，同样延后；
      //  4. 正常完成：立即清理。
      // 延迟清理记录截至时间后由定时器删除，并且下次 begin() 补扫兜底，
      // 领取标记保证两个执行者不会重复删除。
      let deferred = false
      try {
        for await (const delta of readDoubao(response, signal, async (event, data) => {
          // observe 是 async 的：归属校验失败 / 落盘失败必须抛进流的错误路径，
          // 不能留下未处理的 rejection（Node >=20 默认据此终止进程）。
          await lease.observe(event, data)
          if (typeof init?.onTaskEvent === 'function') await init.onTaskEvent(event, data)
          // 记下会话 id 与本轮的进度，下一轮同样的前缀就能接着用这个会话——
          // 每轮结束都写一次：中途断开也能保住已经拿到的 id。
          if (event === 'SSE_ACK') {
            const id = String(data?.ack_client_meta?.conversation_id ?? '')
            if (/^[1-9]\d*$/.test(id)) {
              ctxConversationId = id
              // 首轮 ctxKey 是 empty，put 本就什么都不写：连 prune 也跳过（empty 键不触发）。
              // 其它情况每写一次就顺手 prune 一次。
              if (!prepared.taskMode && ctxKey !== 'empty') {
                registry.put(ctxKey, {
                  conversationId: id,
                  messageIndex: (lastIndex + 2),
                }).then(() => registry.prune()).catch(() => {})
              }
            }
          }
        }, (usage) => { upstreamUsage = usage }, { taskMode: prepared.taskMode, onAskHuman })) {
          if (firstDelta) { mark('upstreamFirstDelta'); firstDelta = false }
          assistantText += delta.content ?? ''
          yield delta
        }
        completed = true
        // 流正常结束才写下一轮键：下一轮用 [本轮 conversation + 本轮助手回复] 一查就命中。
        // 任务模式、409 澄清、取消/超时/断流/5xx（completed==false）都不写——只留 SSE_ACK 那一把。
        // 非流式在下面的分支用累加到的 content 写，这里只管流式，避免同一把键写两遍。
        if (prepared.request.stream) {
          persistNextRound({ prepared, selected, conversation: prepared.conversation, ctxConversationId, assistantText, lastIndex, registry })
        }
      } catch (error) {
        failure = error
        // 被风控拦一次就进入冷却，后面的请求别再往上撞
        if (error?.code === 'captcha_required') {
          session.noteChallenge?.()
          // 默认不自动开窗（issue #24）：agent 在后台跑时用户不在电脑前，
          // 突然弹出一个浏览器很打扰。只在显式开启时才开。
          if (autoWindowEnabled()) openVerifyWindow(session).catch(() => {})
        }
        // 澄清 409 是任务态、不是失败请求：会话此时仍被上游占用，
        // 立即删除等于砍掉用户可能续答的任务。走延迟清理，并暂存 rawBlock 供 /ask_human 使用。
        // 同时标 refused：任务是有状态的，magpie 换账号重发会让另一个账号
        // 从头再跑一遍同一任务；clarification 只能让调用方带着答案回来。
        if (error?.code === 'task_interaction_required') {
          deferred = prepared.taskMode
          rememberClarification(error.clarifyId, error.rawBlock)
          error.refused ??= 'office task requires clarification; not retryable on another account'
        }
        throw error
      } finally {
        mark('streamEnd')
        logTimeline(timeline, prepared, '完成')
        // 取消/超时 / 断流 / 网络错误 / 上游 5xx / 生成器从未被 pull 就 return：
        // 只要没读到 SSE_REPLY_END，服务端任务就可能还在跑，保留会话。
        // 已正常结束的任务立即清理（abort 在流结束后才翻真只是迟到的断开）。
        // 普通对话保持原样：出错或取消都立即清理。
        if (taskCleanupDeferred({ taskMode: prepared.taskMode, completed })) {
          await lease.deferCleanup()
        } else {
          await lease.finish(failure)
        }
      }
    }

    const source = tracked()
    const meta = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1000), model: prepared.request.model }

    if (!prepared.request.stream) {
      let content = ''
      let reasoning = ''
      for await (const delta of source) {
        content += delta.content ?? ''
        reasoning += delta.reasoning_content ?? ''
      }
      // 非流式的「本轮助手正文」就是累加到的 content（不含 reasoning）。
      persistNextRound({ prepared, selected, conversation: prepared.conversation, ctxConversationId, assistantText: content, lastIndex, registry })
      const message = decodeReply(content, prepared)
      if (reasoning) message.reasoning_content = reasoning
      const completion = {
        id: meta.id,
        object: 'chat.completion',
        created: meta.created,
        model: meta.model,
        choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
        usage: buildUsage(prepared, content + reasoning, upstreamUsage, sentChars),
      }
      if (isResponses) return Response.json(chatToResponses(completion, meta.model))
      return Response.json(completion)
    }

    if (isResponses) {
      const finalUsage = (text) => {
        const u = buildUsage(prepared, text, upstreamUsage, sentChars)
        return {
          input_tokens: u.prompt_tokens,
          output_tokens: u.completion_tokens,
          total_tokens: u.total_tokens,
          ...(u.prompt_tokens_details ? { input_tokens_details: u.prompt_tokens_details } : {}),
        }
      }
      // 把 prepared 和 decodeReply 传进去：带工具的请求要收完整段才能解析 tool_calls，
      // 之前这里直接把原始增量当正文发，工具调用的 JSON 会原样出现在正文里。
      // 任务模式在 prepareRequest 阶段已保证 tools / structured 都是空的，
      // 所以到这里自然走纯文本分支，不需要额外处理。
      return new Response(responsesEventStream(meta, source, finalUsage, prepared, decodeReply), {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
      })
    }

    // 客户端在第一次 pull 之前就取消时，生成器的 finally 不会执行（见 sseResponse
    // 的 cancel 分支），把延迟清理的钩子交给它兜底；普通对话不挂。
    const hooks = prepared.taskMode
      ? { onCancelBeforeStart: () => lease.deferCleanup() }
      : {}
    return sseResponse(source, meta, prepared, abort, () => upstreamUsage, sentChars, hooks)
  } catch (error) {
    // 只有「上游可能还在跑任务」时才保留会话；其它错误照旧立即中止、立即清理。
    // 澄清 409 本身是任务态而非失败：不 abort（abort 会让 readDoubao 的
    // reader.cancel 提前结束它，虽然我们本来也不再读），并且交给延迟清理。
    const keepTask = prepared?.taskMode && error?.code === 'task_interaction_required'
    if (!keepTask) abort.abort()
    // 任务模式的异常收尾都不换账号重试（D10/D2）：服务端任务是有状态的，
    // 换账号会从头重跑。只对「任务确实已经在上游存在」（lease 已 begin）的
    // conversation_ownership_error 和澄清 409 标 refused；abort / 超时 / 上游
    // 5xx / 断流没有确定性证据证明任务正在该账号上跑，保持可重试，
    // 否则一次网络抖动会白白丢掉整个任务。普通对话完全不受影响。
    if (prepared?.taskMode && lease?.started && error?.code === 'task_interaction_required') {
      error.refused ??= 'office task requires clarification; not retryable on another account'
    } else if (prepared?.taskMode && lease?.started && error?.code === 'conversation_ownership_error') {
      error.refused ??= 'office task conversation ownership mismatch; not retryable on another account'
    }
    // Issue #8：上游 400 invalid_param 时把请求体（脱敏）落盘，便于定位被拒的参数。
    // 只记上游明确拒绝的情况，本地校验错误不记。
    if (error?.status === 400 && upstream && prepared) {
      const file = await saveDiagnostic(error, upstream, prepared, session)
      if (file) await pruneDiagnostics()
    }
    mark('failed')
    // 失败时把时间线打出来：卡在哪一段只有分段的数字能说清
    logTimeline(timeline, prepared, '失败')
    // lease.finish 已经是幂等的（deferred 之后直接返回），这里可以无条件调用：
    // 正常完成/失败走删除，延迟清理的任务保持记录不被删。
    try { await lease?.finish(error) }
    catch (cleanupError) { return errorResponse(cleanupError) }
    return errorResponse(error)
  }
}

/**
 * 收尾时是否把会话留给服务端继续跑（而不是立即删除）。
 *
 * 任务模式下，只有「读到了 SSE_REPLY_END」才证明服务端任务已结束；其余任何收尾
 * ——澄清 409、客户端取消、超时、断流、网络错误、上游 5xx、生成器一次都没被
 * pull 就被 return——上游都可能还在跑，必须延后清理。普通对话永远立即清理。
 */
export function taskCleanupDeferred({ taskMode, completed }) {
  return Boolean(taskMode && !completed)
}

/**
 * 分段耗时打到日志。
 *
 * 只在慢的时候打：正常几秒的请求不需要噪音，超过 10 秒才有参考价值。
 * 40 秒首字这种反馈，光看「总耗时 40s」定位不了任何东西——
 * 得知道是卡在上传、建会话，还是在等模型吐第一个字。
 */
function logTimeline(timeline, prepared, tag) {
  const total = Date.now() - timeline.started
  if (total < 10_000 && tag !== '失败') return

  const segs = Object.entries(timeline)
    .filter(([k]) => k !== 'started')
    .map(([k, v]) => `${k}=${v}ms`)
    .join(' ')

  const extra = [
    prepared?.images?.length ? `图片 ${prepared.images.length} 张` : '',
    prepared?.files?.length ? `文件 ${prepared.files.length} 个` : '',
    prepared?.prompt ? `prompt ${prepared.prompt.length} 字符` : '',
  ].filter(Boolean).join('，')

  console.warn(`[doubao] 请求${tag} 总耗时 ${total}ms（${segs}${extra ? '，' + extra : ''}）`)
}

/**
 * 判断已收到的开头是不是工具调用的 JSON。
 *
 * 指令要求（见 protocol.mjs 的工具传输协议）：要调工具时只输出一个 JSON，
 * 不需要调时直接输出正文。所以看开头就能判断，不用等整段。
 *
 * 认三种写法：
 *  - 直接以 { 开头
 *  - ```json 围栏
 *  - 前后带一句解释再跟 { 的情况（decodeReply 里也兼容这种）
 *
 * 认错了的后果是可控的：把 JSON 当正文流式发出去，用户看到一坨原文、这次工具调用丢了，
 * 但不会崩、也不会误执行。相比之下反过来（把正文当 JSON 缓冲）只是慢，不会丢内容，
 * 所以这里的判断偏向「宁可多缓冲」——只有明确像正文时才流式。
 */
export function looksLikeToolJson(text) {
  const head = String(text ?? '').trimStart()
  if (!head) return false
  if (head.startsWith('{')) return true
  if (head.startsWith('```')) return true
  // 开头是一小段话、后面才出 JSON 的情况。这里要保守：正文里出现大括号很常见
  // （举例说明、代码片段、数学公式），误判成工具调用会让整段回复被缓冲。
  // 只有前面明确是「要执行动作」的说法才认。
  const brace = head.indexOf('{')
  if (brace > 0 && brace < 200) {
    const before = head.slice(0, brace)
    // 以冒号/逗号/括号结尾的，基本是在举例
    if (/[：:，,、（(]\s*$/.test(before)) return false
    // 句号结尾说明上一句已经说完了，后面的大括号是独立内容
    if (/[。！？.!?]\s*$/.test(before)) return false
    // 剩下的：明确带调用/执行一类的动词才算
    return /tool|调用|执行|读取|运行/.test(before)
  }
  return false
}

/**
 * 攒到的开头够不够判断形态。
 *
 * 只等「能下结论」所需的最少量：
 *  - 空 → 继续等
 *  - 以 { 或 ``` 开头 → 能判断（是工具 JSON）
 *  - 已经明确是正文（首字符不是 { 也不是 `）→ 能判断
 *  - 极短且只有空白/半截围栏 → 再等一块
 *
 * 关键是不能用固定字数当门槛：短回复永远攒不够，就会退化成全缓冲。
 */
export function decided(text) {
  const head = String(text ?? '').trimStart()
  if (!head) return false
  if (head.startsWith('{')) return true
  if (head.startsWith('`')) {
    // 半截围栏（只有一个反引号）再等等，三个就确定是代码块
    return head.startsWith('```')
  }
  return true // 首字符不是 { 也不是 `，就是正文
}

export function sseResponse(source, meta, prepared, abort, getUsage = () => undefined, sentChars = undefined, hooks = {}) {
  const encoder = new TextEncoder()
  let canceled = false
  // 生成器是否被真正推进过。客户端拿到响应头就断开时 iterator.return() 作用在
  // suspendedStart 上，source 的函数体（含 finally 里的清理决策）不会执行，
  // 需要 hooks.onCancelBeforeStart 补做（仅任务模式挂这个钩子）。
  let pulled = false
  const iterator = source[Symbol.asyncIterator]()
  // usage 只在最后一个块里给一次，和 OpenAI 的 stream_options.include_usage 行为一致
  let output = ''
  const startedAt = Date.now()
  let upstreamFirstAt = 0
  const finalUsage = () => buildUsage(prepared, output, getUsage(), sentChars)

  const emit = (controller, delta, finish = null, usage) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk(meta, delta, finish, usage))}\n\n`))
  const closeWithDone = (controller, finish = 'stop') => {
    emit(controller, {}, finish, finalUsage())
    controller.enqueue(encoder.encode('data: [DONE]\n\n'))
    controller.close()
  }

  // 带工具的请求有两种输出形态（见 protocol.mjs 的工具传输协议）：
  //   1. 要调用工具 → 只输出一个 JSON：{"content":"...","tool_calls":[...]}
  //   2. 不需要调用 → 直接输出正文，不包 JSON
  //
  // 以前一律整段缓冲，于是纯文本回复也要等全部生成完才吐字——issue #9 的「首字
  // 十几秒」和 #14 的「看不到工作过程」都是这个原因。现在先收一小段判断形态：
  // 像工具 JSON 就继续缓冲（必须完整才能解析），确认是纯文本就逐块转发。
  //
  // 关键：pull() 每次只推进一步。之前在一个 pull 里 while 把整条流读完再吐，
  // 等于没流式——数据照样攒到最后。所以这里用 mode/pending 记住进度。
  const buffered = Boolean(prepared.tools || prepared.structured)
  let mode = buffered ? '' : 'text' // '' 未判定 | 'text' 流式 | 'tool' 缓冲
  let pendingText = ''
  let done = false

  const stream = new ReadableStream({
    async pull(controller) {
      pulled = true
      try {
        if (canceled) return

        // 还没判定形态：只等第一个非空块，看首字符决定，不再攒固定字数。
        //
        // 之前攒 200 字符再判定，短回复（"改这一行""是/否"）永远攒不够，
        // 于是一直等到整段生成完才吐字——实测那段时间是 6-12 秒，等于没流式。
        // 判断「像不像工具 JSON」其实只看开头就够：`{` 或 ``` 围栏。
        // 「先说一句再输出 JSON」的少数情况交给 tool 分支的分级兜底处理。
        //
        // reasoning 不参与判定，也不等它——它不可能是工具 JSON，先发出去。
        if (mode === '') {
          // 只等到「能判断」为止：收到第一个正文块后，如果它像 JSON 就转 tool，
          // 不像就立刻转 text。
          //
          // reasoning 不参与判定，也不能跟正文混在一个窗口里等——开推理档时豆包
          // 会先流一大段 reasoning_content，正文要等推理结束才来，如果把它算进
          // 「攒到了东西」，就会在正文还没到时误判成 text，后面真正的工具 JSON
          // 就被当正文转发出去了（issue #18）。
          // 所以拿到 reasoning 立刻转发，继续等正文。
          let guard = 0
          while (!done && !decided(pendingText) && guard++ < 32) {
            const next = await iterator.next()
            if (next.done) { done = true; break }
            if (!upstreamFirstAt) upstreamFirstAt = Date.now() - startedAt
            const piece = next.value
            if (piece.reasoning_content) {
              output += piece.reasoning_content
              emit(controller, { reasoning_content: piece.reasoning_content })
              continue
            }
            pendingText += piece.content ?? ''
          }
          // 正文一直没来（只有 reasoning 的回复，或上游连发空块）时按缓冲处理：
          // 判错的代价是「慢几秒」，判成 text 的代价是「丢掉这一轮工具调用」，
          // 两者不该同等对待。
          if (!pendingText) {
            mode = buffered ? 'tool' : 'text'
          } else {
            // 结构化输出必须完整 JSON，强制走缓冲
            mode = (prepared.structured || looksLikeToolJson(pendingText)) ? 'tool' : 'text'
          }
          if (mode === 'text') {
            if (pendingText) {
              output += pendingText
              emit(controller, { role: 'assistant', content: pendingText })
              pendingText = ''
            }
            if (done) return closeWithDone(controller)
            return
          }
          // 落到 tool 分支继续往下走
        }

        if (mode === 'text') {
          // 注意：空块不能直接 return——pull 只有在 enqueue 之后才会被再次调用，
          // 遇到空块就 return 会让整个流卡死（issue #17 后续测试暴露的问题）。
          // 这里用循环跳过空块，直到拿到有内容的块或流结束。
          let guard = 0
          while (guard++ < 100) {
            const next = await iterator.next()
            if (next.done) return closeWithDone(controller)
            const piece = next.value
            if (piece.reasoning_content) {
              output += piece.reasoning_content
              emit(controller, { reasoning_content: piece.reasoning_content })
              return
            }
            if (piece.content) {
              output += piece.content
              emit(controller, { content: piece.content })
              return
            }
            // 空块：继续要下一块
          }
          return
        }

        // mode === 'tool'：必须收完整段才能解析 tool_calls
        let text = pendingText
        // reasoning 在判定阶段已经即时转发过了，这里从空开始，
        // 只收后续块里可能还有的思考内容。
        let reasoning = ''
        while (!done) {
          const next = await iterator.next()
          if (next.done) { done = true; break }
          if (!upstreamFirstAt) upstreamFirstAt = Date.now() - startedAt
          text += next.value.content ?? ''
          reasoning += next.value.reasoning_content ?? ''
        }
        if (canceled) return
        const total = Date.now() - startedAt
        if (total > 5000) {
          console.warn(
            `[doubao] 工具调用整段耗时 ${total}ms（上游首块 ${upstreamFirstAt}ms，回复 ${text.length} 字）。` +
            '工具调用必须收完才能解析，这段等待无法避免。',
          )
        }
        if (reasoning) emit(controller, { reasoning_content: reasoning })
        const message = decodeReply(text, prepared)
        const delta = { role: 'assistant' }
        if (message.content) delta.content = message.content
        if (message.tool_calls) delta.tool_calls = message.tool_calls.map((call, index) => ({ index, ...call }))
        output = text + reasoning
        // 先把带内容的 delta 发出去，再发结束标记。
        // 漏了这一步的话 tool_calls 永远不会到达客户端，只剩一个空的 finish 事件。
        if (delta.content || delta.tool_calls) emit(controller, delta)
        closeWithDone(controller, message.tool_calls ? 'tool_calls' : 'stop')
        return
      } catch (error) {
        abort.abort()
        if (canceled) return
        if (error instanceof ProviderError) {
          const payload = { message: error.message, type: error.code, code: error.code }
          // 任务需要人工澄清时，把 clarify_id 与问题选项带进流内错误，客户端才能展示并回填
          if (error.clarifyId) payload.clarify_id = error.clarifyId
          if (Array.isArray(error.questions) && error.questions.length) payload.questions = error.questions
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: payload })}\n\n`))
          controller.close()
        } else controller.error(error)
      }
    },
    async cancel() {
      canceled = true
      abort.abort()
      try { await iterator.return?.() } catch (error) {
        if (!['AbortError', 'TimeoutError'].includes(error?.name)) throw error
      }
      // 从未 pull 过时 source 的内部 finally 不会跑：补一次收尾决策，
      // 否则任务会话会被当成普通记录在下次 begin() 时立即删除。
      if (!pulled && hooks.onCancelBeforeStart) {
        try { await hooks.onCancelBeforeStart() } catch { /* 落盘失败时下次 begin 兜底 */ }
      }
    },
  })
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
  })
}

function chunk(meta, delta, finish = null, usage) {
  const out = { ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] }
  if (usage) out.usage = usage
  return out
}

/**
 * 组装 OpenAI 协议的 usage。
 *
 * 优先用上游报的真实值。它和我们的估算差很多，因为豆包在请求之外自己拼了
 * 约 1.2 万 token 的东西（system_prompt 4790 + 额外上下文），估算根本看不见。
 *
 * **cached_tokens 由我们自己算。** 豆包不在 usage 里报缓存字段（查过它全部的
 * patch_object=50，只有 system_prompt / messages / skills / tools），
 * 但它确实会保留会话上下文——复用会话时我们只发这一轮的新内容。
 * 所以「这一轮没重发的部分」就是命中的部分，按 sentChars 换算成 token 报给客户端。
 *
 * 客户端（zcode 等）拿 prompt_tokens_details.cached_tokens 算命中率，
 * 不填就是 0.00%。填真实值比一直显示 0 有用。
 *
 * @param {object} prepared 归一化后的请求
 * @param {string} output 生成的正文
 * @param {object} [reported] 上游的 context_window_usage
 * @param {number} [sentChars] 这一轮实际发给上游的字符数（复用会话时远小于 prompt）
 */
export function buildUsage(prepared, output, reported, sentChars) {
  const completionTokens = estimateTokens(output)

  if (reported && Number.isFinite(reported.system_prompt) && Number.isFinite(reported.messages)) {
    // system_prompt 是豆包自己的系统提示词，messages 是它实际处理的对话部分。
    // 两者都算进 prompt：对客户端来说这就是这一轮消耗的输入。
    const promptTokens = reported.system_prompt + reported.messages + (reported.skills ?? 0) + (reported.tools ?? 0)
    return {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      ...cacheDetail(promptTokens, prepared, sentChars),
    }
  }

  const promptTokens = estimateTokens(prepared.prompt)
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    ...cacheDetail(promptTokens, prepared, sentChars),
  }
}

/**
 * 算命中缓存的 token 数。
 *
 * 复用会话时，这一轮只发了 sentChars 个字符，其余（prompt 总长减去它）
 * 是服务端已经持有的前缀——那部分不用重算，就是缓存命中。
 * 新建会话时 sentChars 等于 prompt 长度，命中为 0，如实报告。
 */
function cacheDetail(promptTokens, prepared, sentChars) {
  const total = prepared?.prompt?.length ?? 0
  if (!total || sentChars === undefined || sentChars >= total) {
    return promptTokens > 0 ? { prompt_tokens_details: { cached_tokens: 0 } } : {}
  }
  // 按字符比例换算，和 estimateTokens 的口径一致
  const hit = Math.min(promptTokens, Math.round((promptTokens * (total - sentChars)) / total))
  return hit > 0 ? { prompt_tokens_details: { cached_tokens: hit } } : { prompt_tokens_details: { cached_tokens: 0 } }
}

/**
 * 估算 token 用量。
 *
 * 豆包的事件流不带 usage 字段（整条流只有 SSE_HEARTBEAT / STREAM_* / SSE_REPLY_END），
 * 但 OpenAI 协议里 usage 是必填的，Codex 这类客户端靠它判断上下文占用了多少。
 * 缺了它客户端会一直显示 0，甚至据此误判「上下文没满」而不做压缩。
 *
 * 这里按字符估算：中日韩字符约 1 token/字，其余按 4 字符/token。只用于让客户端
 * 拿到一个合理的量级，不用于计费，所以取整就够。
 */
export function estimateTokens(text) {
  if (!text) return 0
  let cjk = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x9fff) ||
        (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xff00 && code <= 0xffef)) cjk += 1
  }
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

/** 测试钩子、澄清与沙箱产物工具：对外复用或单测使用。 */
export { askHuman, extractQuestions, buildAskHumanBody, getFileUrls, downloadSandboxFile, listSyncFiles }
export const _internal = { logTimeline, pendingClarifications }
