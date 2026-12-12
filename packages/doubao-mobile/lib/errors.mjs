/**
 * 统一的上游错误。
 *
 * 网关按状态码决定故障切换：401 会把账号标记为需要重新登录，429 会换账号，
 * 403/404 当作「模型被拒」。所以这里必须把豆包的错误码映射准确，
 * 否则一个偶发的限流会把整批账号打成失效。
 */
export class ProviderError extends Error {
  constructor(message, status = 502, code = 'upstream_error', extra = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

/** 豆包网关错误码 → 我们的状态码 */
const CODE_MAP = {
  710012000: [401, 'sign_in_required'], // user invalid
  710012001: [401, 'sign_in_expired'],  // login invalid / 登录已过期
  710010202: [400, 'invalid_param'],    // common invalid param
  710020202: [400, 'invalid_param'],    // 同一类的业务参数拒绝（常见于会话 id 复用）
  710022004: [403, 'captcha_required'], // 风控验证码
  710012004: [429, 'rate_limited'],
};

/**
 * 上游的错误消息对人没什么用（比如风控拦下来也回 "rate limited"），
 * 加上一句能照着做的提示，不然用户只能看到 rate limited 以为是限流。
 */
const CODE_HINT = {
  captcha_required: '豆包要求人工验证：打开 https://www.doubao.com/chat/ 手动发一句话，过掉验证后再试。',
  invalid_param: '豆包拒绝了请求参数（常见原因是单笔请求过大，插件已自动压缩）。若仍出现，把诊断目录 %LOCALAPPDATA%\\magpie-doubao\\diagnostics\\ 下最新的 json 和 magpie 请求记录一起发到插件仓库。',
  rate_limited: '豆包侧限流，稍等一会儿再试。',
};

/**
 * 从上游 payload 里读出 `decision`（JSON 字符串或对象）。
 * 风控拦截时豆包会带这个字段，里面的 `subtype` 说明为什么拦。
 */
function readDecision(payload) {
  const raw = payload?.extra?.decision ?? payload?.decision;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return undefined; }
  }
  if (raw && typeof raw === 'object') return raw;
  return undefined;
}

/**
 * 这次失败是不是「要人工过验证」的风控拦截。
 *
 * 豆包有两条风控出口，状态码不同但性质一样：
 *
 *   710022004 → 403  一直是按验证码处理的
 *   710012004 → 429  之前当普通限流，结果 magpie 按可重试处理，一开就是 8 连发，
 *                    每打一次都把解除时间往后推（Issue #22）
 *
 * 后者 message 也是 "rate limited"，光看状态码分不出来，得看 decision：
 * 带了 decision 就是服务端明确要人工处理，不是真限流。
 */
function isChallenge(code, payload) {
  if (code === 710022004) return true;
  if (code !== 710012004) return false;
  // 710012004 平时就是普通限流，只有带 decision 时才是风控。
  return readDecision(payload) !== undefined;
}

/**
 * 从风控决定里读出具体原因，给一句对症的话。
 *
 * 上游 `710022004` 都带一个 `decision`（JSON 字符串），里面的 `subtype` 说明为什么拦：
 * 有的是要人工过验证码（`semantic_reasoning`），有的是请求本身不可信。
 * 全按「去网页验证」提示会误导人——那种情况在网页上怎么点都没用。
 */
function challengeHint(payload) {
  const decision = readDecision(payload);
  const subtype = String(decision?.subtype ?? '');
  if (/device|session|fingerprint/i.test(subtype)) {
    return '这次请求缺设备标识，被判定成异常会话。重新登录一次插件（用浏览器登录或粘贴完整 Cookie）通常就好了，去网页点验证没用。';
  }
  if (/rate|frequen|speed/i.test(subtype)) {
    return '请求太密被限流了。停几分钟再用，期间别一直重试——越试恢复越慢。';
  }
  return CODE_HINT.captcha_required;
}

export function upstreamError(payload, fallbackStatus) {
  const code = payload?.error?.code ?? payload?.error_code ?? payload?.code;
  const message = payload?.error?.message ?? payload?.error_msg ?? payload?.message ?? payload?.msg ?? '豆包返回未知错误';
  const [status, ourCode] = CODE_MAP[code] || [fallbackStatus || 502, 'upstream_error'];

  // 风控拦截可能走 403 也可能走 429，统一当成「要求人工验证」处理：
  // 文案要给对，refused 要带上，冷却也要进——三条都得一致，
  // 否则 429 那条路会退化成「可重试」，越试封得越久（Issue #22）。
  const challenge = isChallenge(code, payload);
  const effectiveCode = challenge ? 'captcha_required' : ourCode;
  const hint = challenge ? challengeHint(payload) : CODE_HINT[ourCode];
  const text = hint ? `${message}（${hint}）` : String(message);
  const error = new ProviderError(text.slice(0, 500), status, effectiveCode);
  // 只有登录类错误才让 magpie 标记账号；验证码不标记，避免账号被永久停用
  if (ourCode === 'sign_in_required' || ourCode === 'sign_in_expired') error.signIn = 'expired';
  // 风控不标 refused。这点踩过坑：
  //
  // 最初的想法是「风控了就别重试，越试封得越久」，于是带 X-Magpie-Refused。
  // 但 magpie 看到这个头会**直接放弃整次请求**，连带不再尝试同一供应商的其他账号
  // （fallback.go 的 settle()：refused → 停止轮换）。
  // 结果就是有三个账号也只用被风控的那一个，白白挨饿。
  //
  // 正确做法是让它继续换账号：插件这边按账号各自记冷却（session.noteChallenge），
  // 被限的那个账号下一次请求直接在本地返回提示，不打上游；其他账号照常服务。
  return error;
}

export function errorResponse(error) {
  const status = error instanceof ProviderError ? error.status : 502;
  const code = error instanceof ProviderError ? error.code : 'plugin_error';
  const body = {
    error: {
      message: error?.message || '插件内部错误',
      type: code,
      code,
      // 工作任务需要人工澄清时，把问题与选项原样带出去（不编造答案）。
      ...(error?.clarifyId ? { clarify_id: error.clarifyId } : {}),
      ...(Array.isArray(error?.questions) && error.questions.length ? { questions: error.questions } : {}),
    },
  };
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (error?.signIn) headers['X-Magpie-Sign-In'] = error.signIn;
  // 风控拦截不是「换个账号就能成」的失败。magpie 的 retryable() 把 401/402/403/404/408/429
  // 和 5xx 都判成可重试，于是同一个请求会连着打好几次，每次都撞在风控上，
  // 反而把解除时间往后推（Issue #22 里就是这样被封了两天）。
  // 带上 X-Magpie-Refused 后，magpie 的 settle() 会把它读成 refusedStatus，跳过重试。
  // 那个判定只看 status >= 400 和这个头，与具体状态码无关——所以风控走 429 时同样有效。
  // HTTP 头只能是 ASCII，中文说明得编码后再放。
  if (error?.refused) headers['X-Magpie-Refused'] = encodeURIComponent(String(error.refused).slice(0, 200));
  return new Response(JSON.stringify(body), { status, headers });
}
