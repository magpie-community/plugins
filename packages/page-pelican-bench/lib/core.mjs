export const DEFAULT_PROMPT = `请制作一只鹈鹕骑自行车的 SVG 动画。

要求：
1. 鹈鹕应当有明显的长嘴、喉囊和鸟的体态，坐在自行车上，双脚持续踩踏。
2. 自行车的两个车轮、曲柄和脚踏要持续转动，运动关系尽可能自然、协调。
3. 画面完整、美观，有地面和简洁背景，动画可循环播放。
4. 只输出一个可直接在浏览器运行的完整 HTML 文档或完整 SVG，不要解释，不要 Markdown 代码围栏。
5. 所有样式和脚本必须内联，使用 SVG/CSS/原生 JavaScript；不要请求网络，不要引用外部图片、字体、库或资源。`;

export const MAX_OUTPUT_CHARS = 1_000_000;

export function extractArtwork(value) {
  const text = String(value ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: null, code: "", error: "模型没有返回可展示的内容。" };
  const fences = [...text.matchAll(/```(?:html|svg|xml)?[^\S\r\n]*\r?\n([\s\S]*?)```/gi)];
  const candidates = [...fences.map((match) => match[1].trim()), text];
  for (const candidate of candidates) {
    const htmlStart = candidate.search(/<!doctype\s+html\b|<html(?:\s|>)/i);
    const htmlEnd = candidate.toLowerCase().lastIndexOf("</html>");
    if (htmlStart !== -1 && htmlEnd > htmlStart) {
      return { kind: "html", code: candidate.slice(htmlStart, htmlEnd + 7), error: null };
    }
    if (htmlStart !== -1) continue;
    const svgStart = candidate.search(/<svg(?:\s|>)/i);
    const svgEnd = candidate.toLowerCase().lastIndexOf("</svg>");
    if (svgStart !== -1 && svgEnd > svgStart) {
      // Preserve inline CSS/JS in fenced HTML fragments, but never prose outside a fence.
      const fragment = fences.some((match) => match[1].trim() === candidate)
        && /<(?:style|script|div|body)(?:\s|>)/i.test(candidate);
      return { kind: fragment ? "html" : "svg", code: fragment ? candidate : candidate.slice(svgStart, svgEnd + 6), error: null };
    }
  }
  return { kind: null, code: "", error: /<(?:svg|html)(?:\s|>)/i.test(text)
    ? "输出包含未闭合的 HTML/SVG，可能达到输出上限；保留原文供检查。"
    : "模型已返回，但没有找到完整的 HTML 或 SVG；请查看原始输出。" };
}

export const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

export function previewDocument(artwork) {
  if (!artwork?.kind || typeof artwork.code !== "string") throw new Error("没有可预览的作品");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;min-height:100%;background:#f5f7fa}body{overflow:auto}svg{max-width:100%;height:auto}</style></head><body>${artwork.code}</body></html>`;
}

export function normalizeModels(payload) {
  const list = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(list)) throw new Error("Magpie 模型目录格式不正确。");
  const seen = new Set();
  return list.flatMap((item) => {
    const id = typeof item?.id === "string" ? item.id : "";
    if (!id || id.length > 512 || /[\s\p{Cc}]/u.test(id) || seen.has(id)) return [];
    seen.add(id);
    const provider = typeof item.owned_by === "string" && item.owned_by
      ? item.owned_by : id.includes("/") ? id.split("/")[0] : "Magpie";
    const label = item.display_name || item.magpie_label || item.name;
    return [{ id, name: typeof label === "string" && label ? label : id, provider }];
  }).sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
}

function abortError(message = "已停止") {
  return new DOMException(message, "AbortError");
}

// Also bound a generator which fails to honour its AbortSignal. The caller must pass
// the signal down to fetch so a timed-out upstream request is actually disconnected.
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason ?? abortError());
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    // Always observe the generator promise, including synchronous cancellation.
    Promise.resolve(promise).then((value) => {
      signal.removeEventListener("abort", aborted);
      resolve(value);
    }, (error) => {
      signal.removeEventListener("abort", aborted);
      reject(error);
    });
  });
}

export async function runBenchmark({ models, prompt = DEFAULT_PROMPT, concurrency = 3,
  timeoutMs = 600_000, maxTotalOutputChars = 6_000_000, generate, onChange = () => {}, signal }) {
  if (!Array.isArray(models) || !models.length) throw new Error("请至少选择一个模型。");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32_000) throw new Error("题目不能为空且不能超过 32,000 字符。");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error("并发数应为 1–8。");
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000) throw new Error("等待上限不能超过 60 分钟。");
  if (!Number.isInteger(maxTotalOutputChars) || maxTotalOutputChars < 1 || maxTotalOutputChars > 16_000_000) throw new Error("整轮结果预算不能超过 16,000,000 字符。");
  if (typeof generate !== "function") throw new Error("未连接 Magpie 模型调用接口。");
  const unique = [...new Map(models.map((model) => [model.id, model])).values()];
  const records = unique.map((model) => ({ model, status: "queued", output: "", error: null,
    artwork: null, startedAt: null, endedAt: null, finishReason: null, usage: null }));
  const notify = () => onChange(records.map((row) => ({ ...row })));
  let cursor = 0;
  let totalOutputChars = 0;
  let budgetExhausted = false;
  const active = new Set();
  notify();
  await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, async () => {
    while (cursor < records.length) {
      const row = records[cursor++];
      if (budgetExhausted) {
        row.status = "failed";
        row.error = "整轮输出已达到安全预算上限；未继续调用后续模型。";
        row.endedAt = Date.now();
        notify();
        continue;
      }
      if (signal?.aborted) {
        row.status = "cancelled";
        row.endedAt = Date.now();
        notify();
        continue;
      }
      const controller = new AbortController();
      active.add(controller);
      const stop = () => controller.abort(abortError());
      signal?.addEventListener("abort", stop, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(abortError("等待模型完成已超时"));
      }, timeoutMs);
      row.status = "running";
      row.startedAt = Date.now();
      notify();
      try {
        const result = await abortable(generate({ model: row.model, prompt, signal: controller.signal,
          onText: (text) => {
            if (controller.signal.aborted) return;
            if (row.output.length + text.length > MAX_OUTPUT_CHARS) {
              const error = Object.assign(new Error("模型输出超过 1,000,000 字符安全上限。"), { code: "OUTPUT_BUDGET" });
              controller.abort(error);
              throw error;
            }
            if (totalOutputChars + text.length > maxTotalOutputChars) {
              budgetExhausted = true;
              const error = Object.assign(new Error("本轮所有模型的总输出达到安全预算上限，已停止剩余生成。"), { code: "OUTPUT_BUDGET" });
              for (const running of active) running.abort(error);
              throw error;
            }
            totalOutputChars += text.length;
            row.output += text;
            notify();
          } }), controller.signal);
        if (controller.signal.aborted) throw controller.signal.reason;
        if (typeof result?.text === "string") {
          if (result.text.length > MAX_OUTPUT_CHARS) throw new Error("模型输出超过安全上限。");
          if (row.output && row.output !== result.text) throw new Error("模型流式响应与最终响应不一致，已停止展示。");
          if (!row.output) {
            if (totalOutputChars + result.text.length > maxTotalOutputChars) {
              budgetExhausted = true;
              const error = Object.assign(new Error("本轮所有模型的总输出达到安全预算上限，已停止剩余生成。"), { code: "OUTPUT_BUDGET" });
              for (const running of active) running.abort(error);
              throw error;
            }
            row.output = result.text;
            totalOutputChars += result.text.length;
          }
        }
        row.finishReason = result?.finishReason ?? null;
        row.usage = result?.usage ?? null;
        row.artwork = extractArtwork(row.output);
        row.status = row.artwork.kind ? "completed" : "no-artwork";
        row.error = row.artwork.error;
        if (["length", "max_tokens"].includes(row.finishReason)) {
          row.error = "模型达到输出上限，作品可能不完整；请查看原始输出。";
        }
      } catch (error) {
        const budgetError = controller.signal.reason?.code === "OUTPUT_BUDGET" || error?.code === "OUTPUT_BUDGET";
        row.status = budgetError ? "failed" : timedOut ? "timeout" : signal?.aborted ? "cancelled" : "failed";
        row.error = String(error?.message || "模型调用失败。").slice(0, 800);
      } finally {
        clearTimeout(timer);
        active.delete(controller);
        signal?.removeEventListener("abort", stop);
        row.endedAt = Date.now();
        notify();
      }
    }
  }));
  return records;
}
