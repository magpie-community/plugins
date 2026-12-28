import { endpoint } from "../config.ts";

export interface CodexSearchResult {
  backend: "codex";
  model: string;
  answer: string;
  citations: Array<{ url: string; title?: string }>;
  searchCalls: number;
  elapsedMs: number;
}

export interface CodexSearchOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  idleTimeoutMs: number;
  totalTimeoutMs: number;
}

const CITE_HINT =
  "\n\n请在回答末尾列出你实际引用的来源 URL（保留原始链接，不要编造、不要改写）。";

export class CodexSseCollector {
  answer = "";
  searchCalls = 0;
  citations: Array<{ url: string; title?: string }> = [];
  completed = false;
  failed: string | null = null;
  incomplete = false;

  private seenCitations = new Set<string>();
  private buffer = "";

  feed(chunk: string): void {
    this.buffer += chunk;
    const events = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = events.pop() || "";
    for (const ev of events) {
      this.processEvent(ev);
    }
  }

  flush(): void {
    if (this.buffer.trim()) {
      this.processEvent(this.buffer);
      this.buffer = "";
    }
  }

  private processEvent(raw: string): void {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let msg: any;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      this.processMessage(msg);
    }
  }

  private processMessage(msg: any): void {
    const type = msg?.type;
    if (type === "response.output_text.delta" && typeof msg.delta === "string") {
      this.answer += msg.delta;
    } else if (type === "response.web_search_call.in_progress" ||
               type === "response.web_search_call.searching" ||
               type === "response.web_search_call.completed") {
      if (type === "response.web_search_call.in_progress") {
        this.searchCalls += 1;
      }
    } else if (type === "response.output_text.annotation.added") {
      const ann = msg.annotation;
      if (ann?.type === "url_citation" && typeof ann.url === "string") {
        this.addCitation(ann.url, ann.title);
      }
    } else if (type === "response.completed") {
      this.completed = true;
      this.extractFromFinalResponse(msg.response);
    } else if (type === "response.failed") {
      this.failed = msg.response?.error?.message || msg.error?.message || "response.failed";
    } else if (type === "response.incomplete") {
      this.incomplete = true;
      this.extractFromFinalResponse(msg.response);
    }
  }

  private extractFromFinalResponse(response: any): void {
    if (!response || typeof response !== "object") return;
    if (!this.answer && typeof response.output_text === "string") {
      this.answer = response.output_text;
    }
    const output = Array.isArray(response.output) ? response.output : [];
    for (const item of output) {
      if (item?.type === "web_search_call") {
        if (this.searchCalls === 0) this.searchCalls += 1;
      }
      if (item?.type === "message" && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (!this.answer && typeof part?.text === "string") {
            this.answer += part.text;
          }
          if (Array.isArray(part?.annotations)) {
            for (const ann of part.annotations) {
              if (ann?.type === "url_citation" && typeof ann.url === "string") {
                this.addCitation(ann.url, ann.title);
              }
            }
          }
        }
      }
    }
  }

  private addCitation(url: string, title?: string): void {
    if (this.seenCitations.has(url)) return;
    this.seenCitations.add(url);
    this.citations.push({ url, ...(title ? { title } : {}) });
  }
}

export function parseJsonResponse(body: any): { answer: string; citations: Array<{ url: string; title?: string }>; searchCalls: number } {
  const collector = new CodexSseCollector();
  if (body && typeof body === "object") {
    (collector as any).extractFromFinalResponse(body);
    if (!collector.answer && typeof body.output_text === "string") {
      collector.answer = body.output_text;
    }
  }
  return { answer: collector.answer, citations: collector.citations, searchCalls: collector.searchCalls };
}

async function readSseWithDualTimer(
  res: Response,
  collector: CodexSseCollector,
  idleTimeoutMs: number,
  totalTimeoutMs: number,
): Promise<void> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const started = Date.now();

  let idleTimer: ReturnType<typeof setTimeout>;
  let timedOut: "idle" | "total" | null = null;

  const cancel = async (reason: "idle" | "total") => {
    if (!timedOut) {
      timedOut = reason;
      try {
        await reader.cancel();
      } catch {}
    }
  };

  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => void cancel("idle"), idleTimeoutMs);
  };
  const totalTimer = setTimeout(() => void cancel("total"), totalTimeoutMs);
  armIdle();

  try {
    for (;;) {
      if (Date.now() - started > totalTimeoutMs) {
        timedOut = timedOut || "total";
        break;
      }
      const { done, value } = await reader.read();
      if (done) break;
      armIdle();
      collector.feed(decoder.decode(value, { stream: true }));
    }
  } catch {
    // reader.cancel() rejects pending reads; timeout is already recorded.
  } finally {
    clearTimeout(idleTimer!);
    clearTimeout(totalTimer);
  }
  collector.flush();

  if (timedOut && !collector.answer) {
    throw new Error(
      timedOut === "idle"
        ? `Codex gateway idle timeout after ${idleTimeoutMs}ms without chunks`
        : `Codex gateway total timeout after ${totalTimeoutMs}ms`,
    );
  }
}

export async function searchCodex(query: string, opts: CodexSearchOptions): Promise<CodexSearchResult> {
  const started = Date.now();
  const url = endpoint(opts.baseUrl, "/v1/responses");
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({
      model: opts.model,
      input: `联网搜索。${query}${CITE_HINT}`,
      tools: [{ type: "web_search" }],
      stream: true,
    }),
    signal: AbortSignal.timeout(opts.totalTimeoutMs + 5000),
  });

  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 400);
    throw new Error(`Codex gateway HTTP ${res.status}: ${text}`);
  }

  const collector = new CodexSseCollector();
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream") && res.body) {
    await readSseWithDualTimer(res, collector, opts.idleTimeoutMs, opts.totalTimeoutMs);
  } else {
    const body = await res.json().catch(() => null);
    const parsed = parseJsonResponse(body);
    collector.answer = parsed.answer;
    collector.citations = parsed.citations;
    collector.searchCalls = parsed.searchCalls;
    collector.completed = true;
  }

  if (collector.failed) {
    throw new Error(`Codex search failed: ${collector.failed}`);
  }
  if (!collector.answer.trim()) {
    throw new Error("Codex gateway returned an empty answer");
  }

  return {
    backend: "codex",
    model: opts.model,
    answer: collector.answer.trim(),
    citations: collector.citations,
    searchCalls: collector.searchCalls,
    elapsedMs: Date.now() - started,
  };
}
