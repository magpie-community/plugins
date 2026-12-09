import { withBrowser, sleep } from "./browser.mjs";

export async function dotsNote({
  noteId,
  xsecToken = "",
  timeoutMs = 45_000,
  maxComments = 0,
  signal,
  options = {},
} = {}) {
  const id = String(noteId ?? "").trim();
  if (!id) throw new Error("noteId 不能为空");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("笔记请求超时")), Math.max(1_000, timeoutMs));
  const onOuterAbort = () => controller.abort(new Error("笔记请求已取消"));
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  const localSignal = controller.signal;
  const deadline = Date.now() + Math.max(5_000, timeoutMs - 3_000);

  try {
    return await withBrowser(options, async (browser) => {
      const page = await browser.newPage();
      try {
        await page.setUserAgent((await browser.userAgent()).replace("HeadlessChrome", "Chrome"));
        const token = String(xsecToken ?? "").trim();
        const suffix = token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : "";
        await page.goto(`https://www.xiaohongshu.com/explore/${id}${suffix}`, {
          waitUntil: "domcontentloaded",
          timeout: Math.min(30_000, Math.max(5_000, timeoutMs - 5_000)),
          signal: localSignal,
        });
        await waitForNote(page, id, localSignal);
        await loadMoreComments(page, id, maxComments, localSignal, deadline);
        const state = await readState(page, id);
        if (!state?.note) throw new Error("未找到笔记详情；请检查 noteId 或 xsecToken");
        return normalizeNote(state, id, maxComments);
      } finally {
        await page.close().catch(() => {});
      }
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

async function waitForNote(page, noteId, signal) {
  const deadline = Date.now() + 15_000;
  let sawNoteBody = false;
  while (Date.now() < deadline && !signal.aborted) {
    if (/\/login\b|website-login|captcha/i.test(page.url())) {
      throw new Error("小红书登录态已失效或触发验证，请用 D:\\ai\\apps\\magpie-dots-search\\profile 启动 Chrome 重新扫码登录");
    }
    const status = await page.evaluate((id) => {
      const detail = window.__INITIAL_STATE__?.note?.noteDetailMap?.[id];
      if (detail?.note) {
        return detail?.comments?.firstRequestFinish !== false ? "ready" : "note_only";
      }
      if (document.querySelector('[class*="login-container"], .login-modal, [class*="qrcode"]')) {
        return "login";
      }
      const bodyText = document.body?.innerText ?? "";
      if (/当前笔记暂时无法浏览|笔记不存在|页面不见了/.test(bodyText)) {
        return "unavailable";
      }
      return "loading";
    }, noteId);
    if (status === "ready") return;
    if (status === "note_only") sawNoteBody = true;
    if (status === "login") {
      throw new Error("小红书登录态已失效或触发验证，请用 D:\\ai\\apps\\magpie-dots-search\\profile 启动 Chrome 重新扫码登录");
    }
    if (status === "unavailable") {
      throw new Error("笔记不可访问或已被删除（请确认 note_id 与 xsec_token 是否有效）");
    }
    if (sawNoteBody && deadline - Date.now() <= 4_000) return;
    await sleep(400, signal);
  }
  if (sawNoteBody) return;
  throw new Error("笔记详情加载超时");
}

async function loadMoreComments(page, noteId, maxComments, signal, deadline) {
  const limit = Number(maxComments) > 0 ? Number(maxComments) : Number.POSITIVE_INFINITY;
  let previous = null;
  let stagnant = 0;

  for (let round = 0; round < 240; round += 1) {
    if (signal.aborted || Date.now() >= deadline) return;
    const progress = await readCommentProgress(page, noteId);
    if (!progress) return;
    if (progress.total >= limit) return;
    if (commentsComplete(progress)) return;

    if (previous && progress.total === previous.total) stagnant += 1;
    else stagnant = 0;
    previous = progress;
    if (stagnant >= 6 && !progress.hasMore) return;

    await page.evaluate(() => {
      const expandPattern = /展开\s*\d*\s*条?回复|查看更多回复|展开更多回复|更多回复|展开更多/;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = (node.textContent || "").trim();
        if (text && text.length <= 30 && expandPattern.test(text) && node.parentElement) {
          try {
            node.parentElement.click();
          } catch {
            // ignore
          }
        }
        node = walker.nextNode();
      }
      for (const selector of [".note-scroller", ".comments-container", ".comments-el"]) {
        const element = document.querySelector(selector);
        if (!element) continue;
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
      window.scrollTo(0, document.body.scrollHeight);
    });
    await waitForCommentProgress(page, noteId, progress, signal, Math.min(1_600, deadline - Date.now()));
  }
}

function commentsComplete(progress) {
  if (progress.hasMore) return false;
  if (progress.declared <= 0) return progress.sub_has_more === 0;
  return progress.total >= progress.declared || progress.top_level >= progress.declared;
}

async function readCommentProgress(page, noteId) {
  return page.evaluate((id) => {
    const detail = window.__INITIAL_STATE__?.note?.noteDetailMap?.[id];
    const comments = detail?.comments;
    if (!comments) return null;
    const list = comments.list ?? [];
    const subComments = list.reduce((sum, comment) => sum + (comment.subComments?.length ?? 0), 0);
    return {
      top_level: list.length,
      sub_comments: subComments,
      total: list.length + subComments,
      declared: Number(detail?.note?.interactInfo?.commentCount ?? 0) || 0,
      hasMore: Boolean(comments.hasMore),
      sub_has_more: list.filter((comment) => comment.subCommentHasMore).length,
      cursor: comments.cursor ?? "",
    };
  }, noteId);
}

async function waitForCommentProgress(page, noteId, before, signal, maxWaitMs) {
  const until = Date.now() + Math.max(300, maxWaitMs);
  while (Date.now() < until && !signal.aborted) {
    await sleep(250, signal);
    const now = await readCommentProgress(page, noteId);
    if (!now) return;
    if (now.total > before.total || now.hasMore !== before.hasMore) return;
  }
}

async function readState(page, noteId) {
  return page.evaluate((id) => {
    const detail = window.__INITIAL_STATE__?.note?.noteDetailMap?.[id];
    if (!detail) return null;
    return JSON.parse(JSON.stringify(detail));
  }, noteId);
}

function normalizeNote(state, requestedId, maxComments) {
  const note = state.note ?? {};
  const comments = state.comments ?? {};
  const allComments = comments.list ?? [];
  const limit = Number(maxComments) > 0 ? Number(maxComments) : allComments.length;
  const selectedComments = allComments.slice(0, limit);
  const loadedSubComments = allComments.reduce((sum, comment) => sum + (comment.subComments?.length ?? 0), 0);
  const returnedSubComments = selectedComments.reduce((sum, comment) => sum + (comment.subComments?.length ?? 0), 0);
  const declaredCount = Number(note.interactInfo?.commentCount ?? 0) || 0;
  const loadedTotal = allComments.length + loadedSubComments;
  const complete = !comments.hasMore
    && (declaredCount <= 0 || loadedTotal >= declaredCount || allComments.length >= declaredCount);
  const images = (note.imageList ?? []).map((image) => {
    const preferred = image.urlDefault || image.urlPre
      || image.infoList?.find((item) => item.imageScene === "WB_DFT")?.url
      || image.infoList?.find((item) => item.imageScene === "WB_PRV")?.url
      || "";
    return {
      url: preferred,
      width: image.width ?? null,
      height: image.height ?? null,
      live_photo: Boolean(image.livePhoto),
    };
  }).filter((image) => image.url);
  return {
    note_id: note.noteId || requestedId,
    type: note.type ?? "normal",
    title: note.title ?? "",
    content: note.desc ?? "",
    author: {
      id: note.user?.userId ?? "",
      nickname: note.user?.nickname ?? "",
      avatar: note.user?.avatar ?? "",
    },
    publish_time: isoTime(note.time),
    ip_location: note.ipLocation ?? "",
    tags: (note.tagList ?? []).map((tag) => tag.name).filter(Boolean),
    images,
    interactions: {
      liked_count: note.interactInfo?.likedCount ?? "",
      collected_count: note.interactInfo?.collectedCount ?? "",
      comment_count: note.interactInfo?.commentCount ?? "",
      share_count: note.interactInfo?.shareCount ?? "",
    },
    xsec_token: note.xsecToken || "",
    comments: {
      complete: complete && selectedComments.length === allComments.length,
      declared_count: declaredCount,
      loaded_top_level: allComments.length,
      loaded_sub_comments: loadedSubComments,
      loaded_total: loadedTotal,
      returned_top_level: selectedComments.length,
      returned_sub_comments: returnedSubComments,
      has_more: !complete || selectedComments.length < allComments.length,
      cursor: comments.cursor ?? "",
      items: selectedComments.map(normalizeComment),
    },
  };
}

function normalizeComment(comment) {
  return {
    id: comment.id ?? "",
    author: {
      id: comment.userInfo?.userId ?? "",
      nickname: comment.userInfo?.nickname ?? "",
      avatar: comment.userInfo?.image ?? "",
    },
    content: comment.content ?? "",
    create_time: isoTime(comment.createTime),
    ip_location: comment.ipLocation ?? "",
    like_count: comment.likeCount ?? "",
    is_author: Boolean(comment.showTags?.includes("is_author")),
    is_top: Boolean(comment.showTags?.includes("user_top")),
    sub_comment_count: Number(comment.subCommentCount ?? comment.subComments?.length ?? 0) || 0,
    sub_comment_has_more: Boolean(comment.subCommentHasMore),
    pictures: (comment.pictures ?? []).map((picture) => picture?.urlDefault || picture?.urlPre || picture?.url).filter(Boolean),
    sub_comments: (comment.subComments ?? []).map(normalizeComment),
  };
}

function isoTime(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return new Date(number).toISOString();
}
