import { withBrowser, sleep } from "./browser.mjs";
import { appendSources, chunkUrl, cleanAnswer, compactSources, normalizeDotsQuery, utf8Chunks } from "./parse.mjs";

const AI_CHAT = "https://www.xiaohongshu.com/ai_chat_tab";
const DETAIL_ENDPOINT = "https://edith.xiaohongshu.com/api/sns/agentspark/web/conversation/detail";
const AI_SENDER = "diandian-agent";

export async function dotsSearch({
  query,
  timeoutMs = 50_000,
  maxSources = 15,
  maxPages = 8,
  signal,
  options = {},
} = {}) {
  const text = normalizeDotsQuery(query);
  if (!text) throw new Error("query 不能为空");
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("点点请求超时")), Math.max(1_000, timeoutMs));
  const onOuterAbort = () => controller.abort(new Error("点点请求已取消"));
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  const localSignal = controller.signal;

  try {
    return await withBrowser(options, async (browser) => {
      const page = await browser.newPage();
      try {
        await page.setUserAgent((await browser.userAgent()).replace("HeadlessChrome", "Chrome"));
        let sessionFromRequest = "";
        const posted = new Promise((resolve) => {
          page.on("request", (request) => {
            if (!request.url().includes("/receive_up_link") || request.method() !== "POST") return;
            const body = request.postData() ?? "";
            const match = body.match(/"session_id"\s*:\s*"([^"]+)"/);
            if (match) sessionFromRequest = match[1];
            resolve(true);
          });
        });
        const softDeadline = startedAt + Math.max(6_000, timeoutMs - 2_000);
        const gotoTimeout = Math.min(18_000, Math.max(5_000, softDeadline - Date.now() - 4_000));
        await page.goto(`${AI_CHAT}?searchKeyWord=${encodeURIComponent(text)}`, {
          waitUntil: "domcontentloaded",
          timeout: gotoTimeout,
          signal: localSignal,
        });
        assertLoggedInPage(page);
        const postedOrTimeout = await Promise.race([
          posted.then(() => true),
          sleep(5_500, localSignal).then(() => false),
        ]);
        if (!postedOrTimeout) {
          assertLoggedInPage(page);
          await typeAndSend(page, text, localSignal, softDeadline);
        }
        const sessionId = sessionFromRequest || (await waitForSessionId(page, localSignal, softDeadline, () => sessionFromRequest));
        if (!sessionId) throw new Error("未获取到点点会话 ID；请检查登录态或稍后重试");
        const conversationUrl = `${AI_CHAT}?searchKeyWord=${encodeURIComponent(text)}&conversationId=${sessionId}`;
        const answer = await waitForAnswer(page, sessionId, text, softDeadline, localSignal, signal);
        const sources = compactSources(answer.sources, maxSources);
        const body = cleanAnswer(answer.markdown, sources);
        const suffix = answer.finished
          ? ""
          : "\n\n（点点仍在生成中，已先返回当前内容；如需完整回答可调用 xhs_dots_search。）";
        const markdown = appendSources(`${body}${suffix}`, sources);
        const full = {
          query: text,
          conversation_url: conversationUrl,
          session_id: sessionId,
          finished: Boolean(answer.finished),
          answer_markdown: markdown,
          sources,
        };
        const pageLimit = Math.max(1, Number(maxPages) || Number(options.searchChunkLimit) || 8);
        return { full, pages: searchPages(full, pageLimit) };
      } finally {
        await page.close().catch(() => {});
      }
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

function assertLoggedInPage(page) {
  const current = page.url();
  if (/\/login\b|website-login|captcha/i.test(current)) {
    throw new Error("小红书登录态已失效或触发验证，请用 D:\\ai\\apps\\magpie-dots-search\\profile 启动 Chrome 重新扫码登录");
  }
}

async function typeAndSend(page, text, signal, softDeadline) {
  for (const selector of ["textarea", "[contenteditable=\"true\"]", "[contenteditable=\"plaintext-only\"]", "input[type=\"text\"]"]) {
    const element = await page.$(selector);
    if (!element) continue;
    await element.click();
    await page.keyboard.type(text, { delay: 20 });
    await sleep(500, signal);
    await page.keyboard.press("Enter");
    return;
  }
  const hasLoginBox = await page.evaluate(() => Boolean(document.querySelector('[class*="login-container"], .login-modal, [class*="qrcode"]'))).catch(() => false);
  if (hasLoginBox) {
    throw new Error("小红书登录态已失效，请用 D:\\ai\\apps\\magpie-dots-search\\profile 启动 Chrome 重新扫码登录");
  }
  if (Date.now() >= softDeadline) {
    throw new Error("点点页面加载超时");
  }
  throw new Error("未找到点点输入框");
}

async function waitForSessionId(page, signal, softDeadline, getRequestSessionId) {
  const deadline = Math.min(Date.now() + 15_000, softDeadline - 2_000);
  while (Date.now() < deadline && !signal.aborted) {
    const fromRequest = getRequestSessionId?.();
    if (fromRequest) return fromRequest;
    const match = page.url().match(/[?&]conversationId=([0-9a-f-]{36})/i);
    if (match) return match[1];
    await sleep(300, signal);
  }
  return getRequestSessionId?.() || "";
}

async function waitForAnswer(page, sessionId, query, softDeadline, signal, outerSignal) {
  let stableCount = 0;
  let lastSignature = "";
  let answer = null;
  let errorStreak = 0;
  let delay = 900;
  while (!signal.aborted) {
    const remaining = softDeadline - Date.now();
    if (remaining <= 0 && answer?.markdown) break;
    if (remaining > 0) {
      try {
        await sleep(Math.min(delay, remaining), signal);
      } catch (error) {
        if (answer?.markdown && !outerSignal?.aborted) {
          return { ...answer, finished: false };
        }
        throw error;
      }
    }
    delay = 1_200;
    const detail = await fetchDetail(page, sessionId);
    if (detail?.success === false || (typeof detail?.code === "number" && detail.code !== 0)) {
      const msg = String(detail?.msg || detail?.message || `code=${detail?.code}`);
      if (detail?.code === -100 || detail?.code === 401 || detail?.code === 461 || /登录|验证|captcha/i.test(msg)) {
        throw new Error(`小红书登录态异常（${msg}），请用 D:\\ai\\apps\\magpie-dots-search\\profile 重新扫码登录`);
      }
      errorStreak += 1;
      if (errorStreak >= 3) throw new Error(`点点会话接口异常：${msg}`);
      if (Date.now() >= softDeadline) break;
      continue;
    }
    errorStreak = 0;
    answer = parseConversation(detail, query);
    if (answer.finished) break;
    const signature = `${answer.markdown.length}:${detail?.data?.messages?.length ?? 0}`;
    stableCount = signature === lastSignature ? stableCount + 1 : 0;
    lastSignature = signature;
    if (answer.markdown && stableCount >= 3) break;
    if (Date.now() >= softDeadline) break;
  }
  if (!answer?.markdown) throw new Error("点点未在时间内返回回答");
  return answer;
}

async function fetchDetail(page, sessionId) {
  const url = `${DETAIL_ENDPOINT}?session_id=${encodeURIComponent(sessionId)}&biz=xhs_dots_pc&count=20&in_order=false`;
  return page.evaluate(async (endpoint) => {
    const response = await fetch(endpoint, { credentials: "include" });
    if (response.status === 401 || response.status === 403 || response.status === 461) {
      return { success: false, code: response.status, msg: `HTTP ${response.status}` };
    }
    if (!response.ok) throw new Error(`conversation detail HTTP ${response.status}`);
    return response.json();
  }, url);
}

function parseConversation(detail, query) {
  const messages = detail?.data?.messages ?? [];
  const userText = (message) => (message.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 4)
    .flatMap((payload) => payload.inputs ?? [])
    .map((input) => input?.info?.text ?? "")
    .join(" ");
  const users = messages.filter((message) => message.sender_id !== AI_SENDER && userText(message));
  const user = users.find((message) => userText(message).includes(query)) ?? users[0];
  const aiMessages = messages.filter((message) => message.sender_id === AI_SENDER && (!user || message.reply_to === user.msg_id));
  const answerMessage = aiMessages.find((message) => (message.msg_info?.payloads ?? []).some((payload) => payload.content_type === 8));
  const thinkingMessage = aiMessages.find((message) => (message.msg_info?.payloads ?? []).some((payload) => payload.content_type === 9));
  const markdown = (answerMessage?.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 8)
    .flatMap((payload) => payload.elements ?? [])
    .filter((element) => element.element_type === "markdown")
    .map((element) => element.markdown?.text ?? "")
    .join("\n\n")
    .trim();
  const sources = (thinkingMessage?.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 9)
    .flatMap((payload) => payload.thinking?.response ?? []);
  const finished = answerMessage?.msg_info?.extra?.finish_reason === "stop";
  return { markdown, sources, finished };
}

function searchPages(full, maxPages) {
  const chunks = utf8Chunks(full.answer_markdown, 1400, maxPages);
  return chunks.map((text, index) => ({
    title: `点点 AI 总结（${index + 1}/${chunks.length}）：${full.query}`,
    url: chunkUrl(full.conversation_url, index),
    text,
    age: "",
  }));
}
