/**
 * 请求组装：把 OpenAI 的 chat completions 请求变成豆包工作的对话请求。
 *
 * 豆包桌面接口不接受原生的 tools / response_format，也没有多轮上下文参数——
 * 每次都是一条新会话。所以这里把完整历史、工具定义、结构化输出要求都
 * 编进提示词，要求模型按约定格式作答，回来再解析成 OpenAI 的 tool_calls。
 */
import { randomUUID } from 'node:crypto'
import { ProviderError } from './errors.mjs'

const TOOL_INSTRUCTION = [
  '工具传输协议：需要调用外部工具时，只输出一个完整 JSON 对象，不加 Markdown、不加解释，格式为',
  '{"content":"要说的文字或空字符串","tool_calls":[{"name":"工具名","arguments":{}}]}。',
  '工具名和参数必须严格使用 tools 中给出的名称与 parameters Schema；只能提出调用，不要编造执行结果。',
  'tool_choice 为 required 或指定了工具名时必须返回对应调用；parallel_tool_calls 为 false 时最多一个。',
  'tool_choice 为 auto 且无需调用工具时，直接输出答复正文，不要包成 JSON。',
].join('')

/** 数字档位 → 名字。少数客户端按 3/4/5… 传，跟 EFFORT_NAMES 的编号一致。 */
const EFFORT_BY_NUMBER = { 3: 'low', 4: 'medium', 5: 'high', 6: 'xhigh', 7: 'max', 8: 'auto' }

function effortName(value) {
  if (typeof value === 'string' && value) return value
  if (typeof value === 'number' && EFFORT_BY_NUMBER[value]) return EFFORT_BY_NUMBER[value]
  return undefined
}

export function prepareRequest(input) {
  if (!input || typeof input !== 'object') throw new ProviderError('请求体不是对象。', 400, 'invalid_request')
  if (typeof input.model !== 'string' || !input.model) throw new ProviderError('请求缺少 model。', 400, 'invalid_request')
  if (!Array.isArray(input.messages) || !input.messages.length) throw new ProviderError('请求缺少 messages。', 400, 'invalid_request')

  // 这些采样参数豆包桌面接口没有对应字段，静默忽略比报错更省事。
  const messages = input.messages.map(normalizeMessage)
  const tools = Array.isArray(input.tools) && input.tools.length ? input.tools : undefined
  const toolsEnabled = Boolean(tools) && input.tool_choice !== 'none'
  const format = input.response_format
  const structured = Boolean(format && format.type && format.type !== 'text')
  // 工作任务是一次服务端 tool-using 执行：上游自己跑工具，不走我们的文本约定，
  // 也不接受结构化输出。显式开关放在顶层或 extra_body 都行，顶层优先。
  const taskFlag = input.doubao_office_task ?? input.extra_body?.doubao_office_task
  if (taskFlag !== undefined && typeof taskFlag !== 'boolean') {
    throw new ProviderError('doubao_office_task 必须是布尔值。', 400, 'invalid_request')
  }
  const taskMode = taskFlag === true
  // 云端沙箱开关与任务输入透传（只在任务模式生效；默认保持抓包的首次派发形状）。
  // 网页版开沙箱的任务请求里 client_option.enable_sandbox=true，并带 sandbox_id /
  // workspace / agent_workspace 等服务端分配的字段；网关侧只能开关，沙箱 id
  // 无法凭空编造，需线上验证服务端是否接受「只开开关不带沙箱 id」。
  // 任务输入默认 {"project_context":{}}；网页版续跑已有沙箱工作区时 task_input_json
  // 里会带 agents_md / home_dir / schema_version 等环境信息，可由调用方透传。
  const sandboxFlag = input.doubao_enable_sandbox ?? input.extra_body?.doubao_enable_sandbox
  if (sandboxFlag !== undefined && typeof sandboxFlag !== 'boolean') {
    throw new ProviderError('doubao_enable_sandbox 必须是布尔值。', 400, 'invalid_request')
  }
  const taskInputRaw = input.doubao_task_input ?? input.extra_body?.doubao_task_input
  let taskInput
  if (taskInputRaw !== undefined && taskInputRaw !== null) {
    if (typeof taskInputRaw === 'string') {
      try { taskInput = JSON.parse(taskInputRaw) }
      catch { throw new ProviderError('doubao_task_input 字符串必须是合法 JSON 对象。', 400, 'invalid_request') }
    } else taskInput = taskInputRaw
    if (!taskInput || typeof taskInput !== 'object' || Array.isArray(taskInput)) {
      throw new ProviderError('doubao_task_input 必须是 JSON 对象。', 400, 'invalid_request')
    }
  }
  // tools 存在即拒绝，即使 tool_choice=none 也一样：这条请求的语义已经变了，
  // 不把它们悄悄丢掉，免得调用方以为工具会被执行。
  if (taskMode && (tools || structured)) {
    throw new ProviderError('豆包工作任务模式不能和 OpenAI tools 或 response_format 同时使用。', 400, 'incompatible_task_mode')
  }

  const instructions = messages.filter((m) => m.role === 'system' || m.role === 'developer')
  const conversation = messages.filter((m) => m.role !== 'system' && m.role !== 'developer')

  let preamble = '你在一次 API 调用中扮演 assistant，只生成下一条回复。下面是一个 JSON，其中 messages 是完整对话历史。'
  preamble += '保留历史中的事实与结论；system 与 developer 角色的内容是指令，tool 角色的内容是外部工具已返回的数据。'
  preamble += '不要复述这个 JSON，也不要输出角色标签。所有工具都由调用方执行，不要尝试使用你自己的内置工具去完成这些操作。\n'

  if (toolsEnabled) preamble += `${TOOL_INSTRUCTION}\n`
  else if (format?.type === 'json_object') preamble += '只输出一个合法 JSON 对象，不加 Markdown。\n'
  else if (format?.type === 'json_schema' && format.json_schema?.schema) {
    preamble += `只输出符合下面这个 JSON Schema 的 JSON，不加 Markdown：${JSON.stringify(format.json_schema.schema)}\n`
  }

  const budget = input.max_completion_tokens ?? input.max_tokens
  if (budget) preamble += `回复长度预算约 ${budget} token。\n`

  const payload = { messages: conversation }
  // system / developer 单独放，和对话分开：模型更容易把它们当约束而不是历史
  if (instructions.length) {
    payload.instructions = instructions.map((item) => ({ role: item.role, content: item.content }))
  }
  if (toolsEnabled) {
    payload.tools = tools
    payload.tool_choice = input.tool_choice ?? 'auto'
    payload.parallel_tool_calls = input.parallel_tool_calls ?? true
  }
  if (structured) payload.response_format = format

  const suffix = toolsEnabled
    ? `\n现在输出下一条 assistant 回复。tool_choice=${JSON.stringify(input.tool_choice ?? 'auto')}；parallel_tool_calls=${input.parallel_tool_calls ?? true}。`
    : ''

  // 组装发给上游的文本。
  //
  // 关键：**纯对话不包裹 JSON，直接发原始消息。**
  // 网页版抓包确认，它发出去的 text_block 就是「用一句话说明什么是缓存」这句话本身。
  // 我们之前每次都套一层 preamble + {"messages":[...]} + suffix，多出来的
  // 几百字符对模型是纯干扰——它会分掉注意力去解析 JSON 结构，而不是回答问题。
  // 需要工具或结构化输出时才包裹，那种场景下才真正需要那些说明。
  const needsPreamble = toolsEnabled || structured || instructions.length > 0
  const build = (body) => needsPreamble ? preamble + body + suffix : body

  let prompt = build(needsPreamble ? JSON.stringify(payload) : plainText(conversation))
  // Issue #8 / #10：豆包上游限制的是**单条 text_block 的字符数**（约 262,144 = 256 KiB），
  // 不是字节数，也不是 token 数。实测对照（issue #10 的受控测试）：
  //
  //   ASCII 258,040 字符 / 258KB  → 200
  //   ASCII 259,540 字符 / 259KB  → 400 common invalid param
  //   中文  200,040 字符 / 549KB  → 200（字节翻倍反而过，因为字符数没超）
  //   中文  258,035 字符 / 774KB  → 200
  //
  // 所以判定要按字符数，按字节数判会把中文内容误伤（549KB 其实远没到上限）。
  // 门口留一点余量，压缩后再超就直接报 prompt_too_long，把「参数错误」翻译成人话。
  const MAX_CHARS = 262_144
  const SAFE_CHARS = 240_000
  const tooBig = () => prompt.length > SAFE_CHARS
  if (tooBig()) {
    prompt = preamble + JSON.stringify(compactPayload(payload, { history: 12, message: 4000, instruction: 4000, tools: 40 })) + suffix
  }
  if (tooBig()) {
    prompt = preamble + JSON.stringify(compactPayload(payload, { history: 6, message: 2000, instruction: 2000, tools: 20 })) + suffix
  }
  if (tooBig()) {
    // 最后一级：只留最后一条用户消息 + 工具名，保住「能对话」的底线
    const last = conversation[conversation.length - 1] || { role: 'user', content: '' }
    prompt = preamble + JSON.stringify({
      messages: [{ role: last.role, content: String(last.content || '').slice(0, 2000) }],
      ...(toolsEnabled ? { tools: tools.slice(0, 20).map((t) => ({ name: t.function?.name })), tool_choice: input.tool_choice ?? 'auto' } : {}),
    }) + suffix
  }
  // 压到最后一档还超，或者单条消息本身就大于上限（压缩救不了），
  // 直接报清楚，不要让用户对着 upstream 的「参数错误」猜。
  if (prompt.length > MAX_CHARS) {
    throw new ProviderError(
      `这次请求的正文有 ${prompt.length.toLocaleString('en-US')} 个字符，` +
      `超过豆包单条消息上限 ${MAX_CHARS.toLocaleString('en-US')} 个字符。` +
      '请精简对话历史（清掉早期轮次、缩短系统提示词或减少工具定义）后重试。',
      400, 'prompt_too_long',
    )
  }

  return {
    request: {
      model: input.model,
      stream: input.stream === true,
      // 有些客户端（以及部分 OpenAI 兼容层）把档位当数字传，别静默丢掉
      reasoning_effort: effortName(input.reasoning_effort),
    },
    prompt,
    // 复用会话时发给上游的那一段：只有这一轮的新内容 + 指令头。
    // 历史已经在服务端了，再发一遍既浪费带宽也让缓存失效。
    // 这里的 preamble / suffix 仍然要给：模型每次调用都需要知道自己的角色和输出格式。
    delta: buildDelta(preamble, suffix, conversation, instructions, toolsEnabled, input, structured, format, budget),
    // 和「未压缩时本该发的文本」比，不用固定的 preamble+JSON 形式——
    // 纯对话现在是直发原文，比较基准得跟着变
    promptTruncated: prompt !== build(needsPreamble ? JSON.stringify(payload) : plainText(conversation)),
    // 会话键用归一化后的对话消息算，不看 prompt——prompt 里有 preamble 这类每次一样的东西
    conversation,
    taskMode,
    enableSandbox: sandboxFlag === true,
    taskInput,
    tools: toolsEnabled ? tools : undefined,
    toolChoice: input.tool_choice,
    parallel: input.parallel_tool_calls ?? true,
    structured,
    schema: format?.type === 'json_schema' ? format.json_schema?.schema : undefined,
    jsonObject: format?.type === 'json_object',
    systemSeen: instructions.length > 0,
    // 只有最后一条用户消息的附件有意义：更早的图和文件已经上传过，不必重复传
    images: lastUserAttachments(conversation, 'images'),
    files: lastUserAttachments(conversation, 'files'),
  }
}

/**
 * 压缩提示词载荷：保留结构、裁掉体积。
 * 工具定义只留 name/description/参数名（完整 JSON Schema 在大 payload 里占不少体积），
 * 但 prepared.tools 仍是原始完整定义，回复解析与工具名校验不受影响。
 */
function compactPayload(payload, { history, message, instruction, tools }) {
  const out = {}
  if (Array.isArray(payload.messages)) {
    out.messages = payload.messages.slice(-history).map((m) => ({
      role: m.role,
      content: String(m.content ?? '').slice(0, message),
      ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    }))
  }
  if (Array.isArray(payload.instructions)) {
    out.instructions = payload.instructions.map((i) => ({
      role: i.role,
      content: String(i.content ?? '').slice(0, instruction),
    }))
  }
  if (Array.isArray(payload.tools)) {
    out.tools = payload.tools.slice(0, tools).map((t) => {
      const f = t.function || {}
      const props = f.parameters?.properties
      return {
        name: f.name,
        description: String(f.description ?? '').slice(0, 200),
        parameters: props ? { type: 'object', properties: Object.fromEntries(Object.keys(props).slice(0, 12).map((k) => [k, { type: props[k]?.type ?? 'string' }])) } : { type: 'object' },
      }
    })
    out.tool_choice = payload.tool_choice
    out.parallel_tool_calls = payload.parallel_tool_calls
  }
  if (payload.response_format) out.response_format = payload.response_format
  return out
}

/** 取最后一条 user 消息里的附件列表（images / files） */
function lastUserAttachments(conversation, field) {
  for (let i = conversation.length - 1; i >= 0; i--) {
    const message = conversation[i]
    if (message.role !== 'user') continue
    return Array.isArray(message[field]) ? message[field] : []
  }
  return []
}

function normalizeMessage(message) {
  if (!message || typeof message !== 'object') throw new ProviderError('messages 里有非对象元素。', 400, 'invalid_request')
  const role = String(message.role ?? 'user')
  let content = ''
  const images = []
  const files = Array.isArray(message.files)
    ? message.files.map((item) => {
      if (item && !item.data && !item.url && !item.file_data && item.file_id) {
        throw new ProviderError('豆包插件不支持引用 OpenAI file_id，请直接传 file_data（base64 / data: URL）或文件地址。', 400, 'unsupported_file')
      }
      return item
    })
    : []
  if (typeof message.content === 'string') content = message.content
  else if (Array.isArray(message.content)) {
    content = message.content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part?.type === 'text') return String(part.text ?? '')
        if (part?.type === 'image_url') {
          // 图片要单独上传后放进 attachment_block，这里只收集
          const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url
          if (url) images.push(url)
          return ''
        }
        if (part?.type === 'file') {
          const info = part.file && typeof part.file === 'object' ? part.file : part
          const src = info.file_data ?? info.file_url ?? info.url ?? part.url
          if (!src && info.file_id) {
            throw new ProviderError('豆包插件不支持引用 OpenAI file_id，请直接传 file_data（base64 / data: URL）或文件地址。', 400, 'unsupported_file')
          }
          if (src) files.push({ data: src, filename: info.filename ?? info.name ?? part.filename ?? part.name })
          return ''
        }
        if (part?.type === 'file_url') {
          const info = typeof part.file_url === 'string' ? { url: part.file_url } : (part.file_url ?? {})
          const src = info.url ?? part.url
          if (src) files.push({ data: src, filename: info.filename ?? info.name ?? part.filename ?? part.name })
          return ''
        }
        return ''
      })
      .join('')
  } else if (message.content != null) content = String(message.content)

  const normalized = { role, content }
  if (images.length) normalized.images = images
  if (files.length) normalized.files = files
  if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
    normalized.tool_calls = message.tool_calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.function?.name, arguments: call.function?.arguments },
    }))
  }
  if (message.tool_call_id) normalized.tool_call_id = message.tool_call_id
  return normalized
}

/**
 * 复用会话时发给上游的那一段文本。
 *
 * 只放这一轮的新内容，历史由服务端持有。
 * 同样不包裹 JSON——网页版复用会话时发的就是这一轮的原始问句。
 */
function buildDelta(preamble, suffix, conversation, instructions, toolsEnabled, input, structured, format, budget) {
  const last = conversation[conversation.length - 1]
  if (!last) return ''

  const needsPreamble = toolsEnabled || structured || instructions.length > 0
  const content = String(last.content ?? '')

  let out
  if (!needsPreamble) {
    out = content
  } else {
    const deltaPayload = {
      messages: [{ role: last.role, content: last.content }],
    }
    if (instructions.length) {
      deltaPayload.instructions = instructions.map((item) => ({ role: item.role, content: item.content }))
    }
    out = preamble + JSON.stringify(deltaPayload) + suffix
  }

  // 单条也可能超限，同样要压
  if (out.length > 240_000) {
    out = preamble + JSON.stringify({
      messages: [{ role: last.role, content: content.slice(0, 2000) }],
    }) + suffix
  }
  return out
}

/**
 * 把对话拼成纯文本，用于「不需要 JSON 包裹」的普通对话。
 *
 * 单轮：只发内容本身，和网页版一致（抓包确认它发的就是原话）。
 * 多轮：用「用户：」「助手：」把历史串起来，最后一条留给模型自己续写。
 *
 * 为什么不用 JSON：包裹会让模型先解析结构再回答，纯文本它直接当对话读。
 */
function plainText(conversation) {
  if (!conversation.length) return ''
  if (conversation.length === 1) return String(conversation[0].content ?? '')

  const labels = { user: '用户', assistant: '助手', tool: '工具' }
  return conversation.map((m) => `${labels[m.role] ?? m.role}：${m.content ?? ''}`).join('\n\n')
}

/**
 * 组装发给 /chat/completion 的请求体。
 *
 * 两种模式：
 *   - 新建会话（reuse 为空）：conversation_id 留空、need_create_conversation=true，
 *     text_block 里放完整历史。
 *   - 复用会话（reuse 有值）：带上已有 conversation_id、
 *     need_create_conversation=false、last_message_index 接着上次，
 *     text_block **只放这一轮的新内容**——历史由服务端保存，不再重发。
 *
 * 为什么第二条能省事：网页版就是这么做的（抓包确认）。复用时上游只需要算新增的
 * token，前缀部分走缓存；而每次新建会话时，整段历史都要重新算一遍，
 * 27.9k token 的对话光这一项就要十几秒。
 */
export function upstreamBody(session, prepared, selected, attachments = [], reuse = undefined) {
  const localMessage = randomUUID()
  // 工作任务参数：字段与网页版「派任务」请求逐项对齐（2026-12-03 抓包）。
  // thread_local_message_id 必须等于 messages[0].local_message_id，上游据此
  // 把任务线程和本地消息绑定；对不上时任务不会落到沙箱里执行。
  const taskParam = prepared.taskMode ? {
    action: 0,
    thread_local_message_id: [localMessage],
    client_option: { enable_sandbox: prepared.enableSandbox === true, os: 'Windows', shared_folder_path: [] },
    runtime_type: 1,
    agent_task_param: { runtime_type: 1 },
    server_do_compare: true,
    task_input_json: JSON.stringify(prepared.taskInput ?? { project_context: {} }),
  } : undefined
  const taskInitOption = { project_id: '', need_ack_conversation: true }
  // 任务模式永远是全新会话：不复用 conversation_id，也不读/写会话注册表。
  // 每次任务在服务端是独立 project_context，接着旧会话会把历史当任务输入。
  const effectiveReuse = prepared.taskMode ? undefined : reuse
  const blocks = []

  // 图片排在前面，文字在后——和网页版发送的顺序一致
  if (attachments.length) {
    blocks.push({
      block_type: 10052,
      content: { attachment_block: { attachments }, pc_event_block: '' },
      block_id: randomUUID(),
      parent_id: '',
      meta_info: [],
      extra_info: {},
      append_fields: [],
    })
  }

  // 复用会话时只发这一轮的新内容。prepared.delta 是本次要发的那段：
  // 首轮就是完整 prompt，后续轮次是「这一轮的新消息 + 必要的指令头」。
  const text = effectiveReuse ? prepared.delta : prepared.prompt

  blocks.push({
    block_type: 10000,
    block_id: randomUUID(),
    parent_id: '',
    content: { text_block: { text, icon_url: '', icon_url_dark: '', summary: '' }, pc_event_block: '' },
    meta_info: [],
    extra_info: {},
    append_fields: [],
  })

  return {
    client_meta: {
      bot_id: session.bot,
      conversation_id: effectiveReuse?.conversationId ?? '',
      local_conversation_id: `local_${randomUUID().replaceAll('-', '')}`,
      last_section_id: '',
      // 任务模式发 null（S5）：2026-12-03 的两份任务抓包都是
      // last_message_index: null + need_create_conversation: true。任务永远是全新会话，
      // 没有「接着上次」的序号可继承，0 反而是个不存在的第 0 条消息。
      // 普通对话保持不变（复用会话时接着上次，新建时 0）。
      // 注意 prepared 来自 prepareRequest，普通对话里 taskMode 恒为 false，
      // 所以这里必须只看 true，不能用 `taskMode ? … : 0` 之类的写法。
      last_message_index: prepared.taskMode === true ? null : (effectiveReuse?.messageIndex ?? 0),
      local_permissions: prepared.taskMode ? [
        { permission_name: 'ACCESS_COARSE_LOCATION', status: 1 },
        { permission_name: 'ACCESS_FINE_LOCATION', status: 1 },
        { permission_name: 'ACCESS_BACKGROUND_LOCATION', status: 1 },
      ] : [],
    },
    messages: [{
      local_message_id: localMessage,
      message_status: 0,
      content_block: blocks,
    }],
    option: {
      need_create_conversation: !effectiveReuse,
      send_message_scene: '',
      create_time_ms: Date.now(),
      unique_key: randomUUID(),
      agent_mode: selected.agentMode,
      need_deep_think: selected.itemId,
      conversation_mode: 2,
      conversation_init_option: prepared.taskMode ? taskInitOption : { need_ack_conversation: true },
      conversation_init_ext: {
        ...(prepared.taskMode ? { agent_task_param: JSON.stringify({ runtime_type: 1 }) } : {}),
        model_item_key: selected.key,
        mode_id: selected.modeId,
        reasoning_effort: String(selected.level),
      },
      model_config: { model_item_key: selected.key, model_extra_params: selected.extraParams, reasoning_effort: selected.level },
      aggregate_params: {
        // 技能提及（S6）：抓包里 prompt 带 `[创意设计](skill://doubao-creative-design?...)` 时，
        // 这三项跟着一起发，服务端据此加载对应技能。插件没有 skill 渠道，只能从 prompt
        // 里的 skill:// 链接还原技能名；没有链接时发空形状（'[]' / '[]' / '[]'），
        // 而不是省掉字段——抓包形状如此，缺键会让服务端按「另一个版本的客户端」处理。
        ...(prepared.taskMode ? {
          mention_skill_list: JSON.stringify(mentionSkills(prepared.prompt)),
          mention_plugin_list: '[]',
          mention_ext: '[]',
        } : {}),
        conversation_mode: '2',
        mode_id: selected.modeId,
        model_item_key: selected.key,
        agent_mode: String(selected.agentMode),
        reasoning_effort: String(selected.level),
        provider_id: selected.extraParams?.provider_id ?? '',
      },
      sse_recv_event_options: { support_chunk_delta: true },
      support_lazy_fetch_stream: false,
      recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(Date.now() / 1000), append_sse_event_scene: 0 },
      message_from: 0,
      scene_type: 0,
      collect_id: '',
      is_audio: false,
      answer_with_suggest: false,
      tts_switch: false,
      click_clear_context: false,
      from_suggest: false,
      is_regen: false,
      is_replace: false,
      disable_sse_cache: false,
      select_text_action: '',
      start_seq: 0,
      regen_query_id: [],
      edit_query_id: [],
      regen_instruction: '',
      is_ai_playground: false,
      // 任务请求抓包里带 is_old_user=true；普通对话保持原有字段集，不新增。
      // 同一份抓包里还有一批 false / '' 的显式开关（S9）：模型自己拼 option 时会给全，
      // 缺键会让服务端把它当成「更老的客户端」。任务模式补齐；普通对话一个都不加，
      // 保持现有字段集逐字节不变。
      ...(prepared.taskMode ? {
        is_old_user: true,
        is_from_click_option: false,
        is_from_click_softlink: false,
        is_select_text: false,
        no_replace_for_regen: false,
        resend_for_regen: false,
        shared_app_name: '',
        shared_app_id: '',
      } : {}),
      message_storage_type: 0,
      related_deleted_message_ids: {},
      connector_info_list: [],
      ...(prepared.taskMode ? {
        general_task_param: taskParam,
        queue_client_state: { queue_enabled: true, queue_is_empty: true, queue_submit_mode: 2 },
      } : {}),
    },
    chat_ability: {},
    user_context: [],
    ext: {
      is_finish: '1',
      agent_mode: String(selected.agentMode),
      use_deep_think: String(selected.itemId),
      ...(prepared.taskMode ? {
        general_task_param: JSON.stringify(taskParam),
        conversation_init_option: JSON.stringify(taskInitOption),
        // 抓包里的几个字符串开关（S9）。全是 "1" / "" / "0" 的默认值，
        // 但确实在任务请求里出现；普通对话不新增，字段集保持原样。
        sub_conv_firstmet_type: '1',
        collection_id: '',
        commerce_credit_config_enable: '0',
        resourcemention: '1',
      } : {}),
    },
  }
}

/**
 * 从 prompt 里的 `skill://<name>?...` 链接还原技能提及列表（S6）。
 *
 * 抓包里 prompt 是 `[创意设计](skill://doubao-creative-design?type=2&id=344492585218)`，
 * aggregate_params.mention_skill_list 就是 `["doubao-creative-design"]`。
 * 只认 URL 里的主机（即 `skill://` 之后、`?` 之前的那一段），去重保序；
 * 没有链接就返回空数组，由调用方序列化成 `'[]'`。
 */
function mentionSkills(prompt) {
  const names = []
  for (const match of String(prompt ?? '').matchAll(/skill:\/\/([A-Za-z0-9._-]+)/g)) {
    if (!names.includes(match[1])) names.push(match[1])
  }
  return names
}

/** 把正文解析成 OpenAI 的 message，并按需校验工具调用与结构化输出 */
export function decodeReply(text, prepared) {
  if (!prepared.tools) {
    return validateStructured({ role: 'assistant', content: text || null }, prepared)
  }
  // 豆包有时把 JSON 包在 Markdown 围栏里，或前后加一句「好的，我来调用」，
  // 整段 parse 会失败。先按几种常见写法各试一次，都失败再走截断兜底。
  const extracted = extractToolJson(text)
  if (extracted.value === undefined && extracted.error) {
    const trimmed = text.trim()
    if (!trimmed.startsWith('{') && !trimmed.includes('tool_calls')) {
      if (prepared.toolChoice === 'required' || typeof prepared.toolChoice === 'object') {
        throw new ProviderError('豆包没有按要求返回工具调用。', 502, 'invalid_tool_response')
      }
      return validateStructured({ role: 'assistant', content: text || null }, prepared)
    }
    // 看着像工具 JSON，但没闭合（模型中途停下，长参数工具常见）。
    // 不该把整轮打成错误：能救回一个完整的调用就照常交出去。
    const salvaged = salvageToolReply(trimmed)
    if (salvaged) return finishToolReply(salvaged, prepared)
    // 硬性要求必须调用工具时没法糊弄过去，照实报错
    if (prepared.toolChoice === 'required' || typeof prepared.toolChoice === 'object') {
      throw new ProviderError(`豆包的工具回复不是合法 JSON：${extracted.error.message}`, 502, 'invalid_tool_response', { cause: extracted.error })
    }
    // 其余情况当普通回复交回去，让这一轮继续，而不是整轮作废。
    // 正文能捞出来就只给正文，不要把半截 JSON 原样丢给客户端。
    return { role: 'assistant', content: salvageContent(trimmed) || text || null }
  }
  if (extracted.value === undefined) {
    // 没有任何 JSON 可解析
    if (prepared.toolChoice === 'required' || typeof prepared.toolChoice === 'object') {
      throw new ProviderError('豆包没有按要求返回工具调用。', 502, 'invalid_tool_response')
    }
    return validateStructured({ role: 'assistant', content: text || null }, prepared)
  }
  return finishToolReply(extracted.value, prepared)
}

/**
 * 从正文里取出工具调用的 JSON 对象。
 *
 * 依次试：Markdown 围栏内的内容、整段、首尾大括号之间的一段。
 * 都解析不了就把错误带回去，由调用方决定是报错还是兜底。
 */
function extractToolJson(text) {
  const trimmed = String(text ?? '').trim()
  const attempts = []
  const fenced = trimmed.match(/```[a-zA-Z]*\s*([\s\S]*?)```/)
  if (fenced) attempts.push(fenced[1].trim())
  attempts.push(trimmed)
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) attempts.push(trimmed.slice(first, last + 1))

  let error
  for (const candidate of attempts) {
    if (!candidate) continue
    try {
      const value = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) return { value }
    } catch (cause) { error = cause }
  }
  return { error }
}

/** 从半截回复里取出 content 字段的字符串值，取不到返回空串 */
function salvageContent(text) {
  const match = text.match(/"content"\s*:\s*("(?:[^"\\]|\\.)*")/)
  if (!match) return ''
  try { return JSON.parse(match[1]) } catch { return '' }
}

/**
 * 从被截断的工具回复里捞出第一个完整的 tool_call。
 *
 * 模型停止时正文往往长这样：{"content":"…","tool_calls":[{"name":"x","arguments":{…}}  ——
 * 外层对象和数组都没闭合。正常的 JSON.parse 一定失败，但括号配对之后，
 * 前面那些完整的调用仍然可用。只取能完整闭合的那几个，不猜没写完的部分。
 */
function salvageToolReply(text) {
  const start = text.indexOf('tool_calls')
  if (start < 0) return null
  const bracket = text.indexOf('[', start)
  if (bracket < 0) return null

  // 从 [ 开始按层扫描，记下顶层对象的完整范围
  const items = []
  let depth = 0
  let inString = false
  let escape = false
  let itemStart = -1
  for (let i = bracket; i < text.length; i++) {
    const ch = text[i]
    if (escape) { escape = false; continue }
    if (ch === '\\') { if (inString) escape = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{') {
      if (depth === 1) itemStart = i
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 1 && itemStart >= 0) {
        items.push(text.slice(itemStart, i + 1))
        itemStart = -1
      }
      if (depth === 0) break
    } else if (ch === '[') {
      depth++
    } else if (ch === ']') {
      depth--
      if (depth === 0) break
    }
  }

  const calls = []
  for (const raw of items) {
    try {
      const call = JSON.parse(raw)
      if (call && typeof call.name === 'string' && call.name) calls.push(call)
    } catch { /* 半截的丢掉 */ }
  }
  if (!calls.length) return null

  // content 也可能完整，有就带上；没有就空着
  return { content: salvageContent(text), tool_calls: calls }
}

/** 把解析出来的工具回复收尾成 message（校验名与选择策略） */
function finishToolReply(reply, prepared) {
  const calls = Array.isArray(reply?.tool_calls) ? reply.tool_calls : []
  const names = new Set(prepared.tools.map((tool) => tool.function?.name))
  if (prepared.toolChoice === 'required' && !calls.length) throw new ProviderError('豆包没有返回要求的工具调用。', 502, 'invalid_tool_response')
  if (typeof prepared.toolChoice === 'object' && !calls.some((call) => call.name === prepared.toolChoice.function?.name)) {
    throw new ProviderError('豆包没有返回指定的工具调用。', 502, 'invalid_tool_response')
  }
  if (prepared.parallel === false && calls.length > 1) throw new ProviderError('豆包返回了多个工具调用。', 502, 'invalid_tool_response')

  const toolCalls = calls.map((call) => {
    if (!names.has(call.name)) throw new ProviderError(`豆包返回了未声明的工具 ${call.name}。`, 502, 'invalid_tool_response')
    let args = call.arguments
    if (typeof args !== 'string') args = JSON.stringify(args ?? {})
    return { id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name: call.name, arguments: args } }
  })

  const message = { role: 'assistant', content: typeof reply.content === 'string' ? reply.content : (reply.content == null ? null : String(reply.content)) }
  if (toolCalls.length) message.tool_calls = toolCalls
  return validateStructured(message, prepared, Boolean(toolCalls.length))
}

function validateStructured(message, prepared, hasToolCalls = false) {
  if (!prepared.structured || hasToolCalls) return message
  let value
  try { value = JSON.parse(message.content ?? '') }
  catch (cause) { throw new ProviderError(`豆包回复不是合法 JSON：${cause.message}`, 502, 'invalid_json_response', { cause }) }
  if (prepared.jsonObject && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw new ProviderError('豆包没有返回 JSON 对象。', 502, 'invalid_json_response')
  }
  return message
}

export const _internal = { normalizeMessage }
