/**
 * 办公任务的「人工澄清」回填客户端。
 *
 * 办公任务的云端沙箱在需要人拍板时，会在仍在传输的 SSE 流里下发一个 10082
 * interaction_ask_block（一组单选问题）。答案不是回给流，而是走一个旁路接口：
 *
 *   POST /alice/office/tool_local/upload_ask_human_result
 *   body: {ask_human_result:{tool_call_id, InteractionAsk:{interaction_ask_block_json}}}
 *
 * 关键事实（来自真实抓包）：这是**流中途的旁路**。抓包里 SSE 在 14:48:48.625Z
 * 开始、跑了 171 秒；回填 POST 在 14:48:59.789Z 才发出（约 11 秒，流还开着），
 * 之后同一条流把同一个 10082 block 以 status:2 重发，任务继续跑到结束。所以：
 *
 *   - 本模块只负责发这个 POST，不拥有也不关闭那条流；
 *   - 回包 {"data":null,"code":0,...} 不含任何任务输出，不要从响应里读结果。
 *
 * 这个端点用插件现有的浏览器身份就能打通（aid=497858 / web_platform=browser /
 * 裸浏览器 UA / 不带 msToken、a_bogus 签名也回 200）。所以直接复用
 * session.request()——URL 参数、请求头、UA、Cookie jar 它都已经处理好。
 */
import { ProviderError } from './errors.mjs'

/** 回填答案的接口路径。 */
export const ASK_HUMAN_PATH = '/alice/office/tool_local/upload_ask_human_result'

/** 抓包里的回填调用是立刻返回的，60s 足够宽松。 */
export const DEFAULT_TIMEOUT_MS = 60_000

/**
 * 从原始 10082 block 里抽出「要问人的问题」，整理成调用方（agent）好消费的形状。
 *
 * 只做展示层映射，不改原始 block：
 *   { clarifyId, questions: [{ questionId, title, required, allowText, textPlaceholder,
 *                              options: [{ optionId, label, description }] }] }
 */
export function extractQuestions(rawBlock) {
  const questions = Array.isArray(rawBlock?.questions) ? rawBlock.questions : []
  return {
    clarifyId: rawBlock?.clarify_id,
    questions: questions.map((q) => ({
      questionId: q?.question_id,
      title: q?.title,
      required: q?.required === true,
      allowText: q?.question_capability?.allow_text === true,
      textPlaceholder: q?.question_capability?.text_placeholder,
      options: (Array.isArray(q?.options) ? q.options : []).map((o) => ({
        optionId: o?.option_id,
        label: o?.label,
        description: o?.description,
      })),
    })),
  }
}

/**
 * 判断一个 answer 是不是「已经有真实答案」。
 *
 * status===2 是抓包里「已作答」的值；此外只要带了非空 selected_option_ids，
 * 也认为已作答。用来区分「调用方没作答但原 block 本来就有答案（保持原样）」
 * 和「真的空着」——后者是必答题时才算错误。
 */
function hasAnswer(answer) {
  if (!answer || typeof answer !== 'object') return false
  if (answer.status === 2) return true
  return Array.isArray(answer.selected_option_ids) && answer.selected_option_ids.length > 0
}

/**
 * 构造回填请求体。
 *
 * @param {object} rawBlock 10082 interaction_ask_block，**必须原样传入**（它会被
 *   逐字序列化回服务端）；本函数不会修改它。
 * @param {Array<{questionId: string, optionIds?: string[], text?: string}>} answers
 *   调用方实际作答的问题。未出现在这里的问题保持原 answer 不动——绝不替用户编造、
 *   补默认值或猜测答案（本插件的硬性安全不变量）。
 * @returns {{ask_human_result: {tool_call_id: string, InteractionAsk: {interaction_ask_block_json: string}}}}
 */
export function buildAskHumanBody(rawBlock, answers) {
  if (rawBlock === null || typeof rawBlock !== 'object') {
    throw new ProviderError('rawBlock 必须是 10082 interaction_ask_block 对象', 400, 'invalid_block')
  }
  const list = answers == null ? [] : answers
  if (!Array.isArray(list)) {
    throw new ProviderError('answers 必须是数组', 400, 'invalid_answer')
  }

  // 深拷贝：绝不改调用方传进来的 rawBlock。
  const block = structuredClone(rawBlock)
  const questions = Array.isArray(block.questions) ? block.questions : []
  const knownById = new Map(questions.map((q) => [q?.question_id, q]))

  // 先把 answers 收进 map，顺手挡住重复作答与未知问题。
  const answersById = new Map()
  for (const a of list) {
    const qid = a?.questionId
    if (typeof qid !== 'string' || qid === '') {
      throw new ProviderError('answer 缺少合法的 questionId', 400, 'invalid_answer')
    }
    if (answersById.has(qid)) {
      throw new ProviderError(`问题 ${qid} 被重复作答`, 400, 'duplicate_answer')
    }
    if (!knownById.has(qid)) {
      throw new ProviderError(`作答了不存在的问题 ${qid}`, 400, 'unknown_question')
    }
    answersById.set(qid, a)
  }

  for (const q of questions) {
    const qid = q?.question_id
    const a = answersById.get(qid)

    if (a) {
      // 自由文本的线上字段名从未被观测到（抓包里 3 个问题都是选选项作答的），
      // 不臆造字段名把它发上去。
      if (a.text !== undefined && a.text !== null && a.text !== '') {
        throw new ProviderError(
          '自由文本答案的线上字段名尚未验证（抓包中未出现）；目前仅支持按选项作答',
          400,
          'free_text_unverified',
        )
      }
      const selected = Array.isArray(a.optionIds) ? a.optionIds : []
      const validOptions = new Set((Array.isArray(q.options) ? q.options : []).map((o) => o?.option_id))
      for (const oid of selected) {
        if (!validOptions.has(oid)) {
          throw new ProviderError(`问题 ${qid} 没有选项 ${oid}`, 400, 'invalid_answer')
        }
      }
      // 只覆盖调用方真正作答的那道题；status:2 = 已作答。
      q.answer = { status: 2, selected_option_ids: [...selected], question_id: qid }
      continue
    }

    // 没作答的问题：只要它原本就带着真实答案（status:2 或已选了选项），一律原样保留，
    // 既不编造也不改动——这是反编造不变量。真正的「未作答」只有当它没有任何答案时才成立。
    if (hasAnswer(q?.answer)) continue

    // 必答题且确实空着 → 报错，不能把空答案发上去。
    if (q?.required === true) {
      throw new ProviderError(`必答问题 ${qid} 未作答`, 400, 'required_question_unanswered')
    }
  }

  return {
    ask_human_result: {
      // 抓包里 tool_call_id 与 clarify_id 是同一个值，保持相等。
      tool_call_id: block.clarify_id,
      InteractionAsk: {
        // 整块以 JSON 字符串形式内嵌，逐字回传。
        interaction_ask_block_json: JSON.stringify(block),
      },
    },
  }
}

/**
 * 把答案回填到服务端。
 *
 * @param {object} session 现有会话对象，提供 request(path, body, signal, params, extraHeaders, timeoutMs)。
 * @returns {Promise<{ok: boolean, status: number, code: any, message: string}>}
 *   ok = 业务码 code===0。非零业务码**不抛异常**，原样返回让调用方决定；
 *   只有传输失败或非 2xx HTTP 才抛。
 */
export async function askHuman(session, rawBlock, answers, signal) {
  const body = buildAskHumanBody(rawBlock, answers)
  const response = await session.request(ASK_HUMAN_PATH, body, signal, {}, {}, DEFAULT_TIMEOUT_MS)

  if (!response.ok) {
    // session.request 正常路径下遇非 2xx 已经会抛；这里再兜一层，保证契约成立。
    let detail = ''
    try {
      const payload = await response.json()
      detail = payload?.message ?? payload?.msg ?? ''
    } catch {
      // 非 JSON 响应体，忽略
    }
    throw new ProviderError(
      detail || `回填澄清答案失败：HTTP ${response.status}`,
      response.status,
      'ask_human_http_error',
    )
  }

  let payload = {}
  try {
    payload = await response.json()
  } catch {
    payload = {}
  }

  const code = payload?.code
  return {
    ok: code === 0,
    status: response.status,
    code,
    message: payload?.message ?? payload?.msg ?? '',
  }
}
