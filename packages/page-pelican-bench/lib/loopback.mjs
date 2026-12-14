import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

function responseStream(source, incoming = source) {
  let settled = false;
  return new ReadableStream({
    start(controller) {
      source.on("data", (chunk) => {
        if (settled) return;
        controller.enqueue(new Uint8Array(chunk));
        if (controller.desiredSize <= 0) source.pause();
      });
      const fail = (error) => {
        if (settled) return;
        settled = true;
        controller.error(error);
        source.destroy();
        if (incoming !== source) incoming.destroy();
      };
      source.once("end", () => {
        if (settled) return;
        settled = true;
        controller.close();
      });
      source.on("error", fail);
      if (incoming !== source) incoming.on("error", fail);
      incoming.once("aborted", () => fail(new Error("本机响应流提前中断。")));
      incoming.once("close", () => {
        if (!incoming.complete) fail(new Error("本机响应连接提前关闭。"));
      });
      source.pause();
    },
    pull() { if (!settled) source.resume(); },
    cancel() { settled = true; source.destroy(); if (incoming !== source) incoming.destroy(); },
  }, { highWaterMark: 65_536, size: (chunk) => chunk.byteLength });
}

// fetch in supported Bun versions still consults HTTP(S)_PROXY when proxy is
// null or "". These local capabilities must never reach a proxy. The built-in
// HTTP clients do not use proxy environment variables, and agent:false avoids
// retaining a connection to a retired listener across a cooperative handover.
// No environment variable or shared host connection pool is changed here.
export function loopbackFetch(input, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol)
      || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password) throw new Error("回环传输仅允许本机 HTTP(S) 地址。");
    // Avoid hostname resolution for localhost; it is always a loopback request.
    const servername = url.hostname === "localhost" ? "localhost" : undefined;
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    const { signal, body } = options;
    signal?.throwIfAborted();
    if (body !== undefined && body !== null && typeof body !== "string" && !(body instanceof Uint8Array)) {
      throw new TypeError("回环请求体必须为字符串或字节数组。");
    }
    const headers = Object.fromEntries(new Headers(options.headers));
    headers.connection = "close";
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: options.method || "GET", headers, agent: false,
      ...(url.protocol === "https:" && servername ? { servername } : {}),
    });
    let responseBody;
    const abort = () => {
      const reason = signal.reason || new DOMException("请求已取消。", "AbortError");
      request.destroy(reason);
      responseBody?.destroy(reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    let responded = false;
    const cleanup = () => signal?.removeEventListener("abort", abort);
    request.once("close", () => { if (!responded) cleanup(); });
    request.once("error", (error) => { cleanup(); reject(error); });
    request.once("response", (incoming) => {
      responded = true;
      incoming.on("error", () => {}); // Cancellation before a body adapter is installed is still observed.
      if (options.redirect === "error" && incoming.headers.location
        && [301, 302, 303, 307, 308].includes(incoming.statusCode)) {
        incoming.destroy();
        cleanup();
        reject(new Error("本机请求不允许重定向。"));
        return;
      }
      try {
        const noBody = options.method === "HEAD" || [204, 205, 304].includes(incoming.statusCode);
        const responseHeaders = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
          responseHeaders.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
        }
        const encoding = String(incoming.headers["content-encoding"] || "identity").trim().toLowerCase();
        const decoders = new Map([["gzip", createGunzip], ["x-gzip", createGunzip], ["deflate", createInflate], ["br", createBrotliDecompress]]);
        const decode = decoders.get(encoding);
        if (!noBody && encoding !== "identity" && !decode) throw new Error("本机响应使用了不支持的内容编码。");
        responseBody = !noBody && decode ? incoming.pipe(decode()) : incoming;
        responseBody.once("close", cleanup);
        if (decode && !noBody) { responseHeaders.delete("content-encoding"); responseHeaders.delete("content-length"); }
        // Node 20.0 Readable.toWeb can close an already cancelled controller
        // when IncomingMessage subsequently closes. Settle our adapter once.
        const stream = noBody ? null : responseStream(responseBody, incoming);
        if (noBody) incoming.resume();
        resolve(new Response(stream, { status: incoming.statusCode, statusText: incoming.statusMessage || "", headers: responseHeaders }));
      } catch (error) { incoming.destroy(); cleanup(); reject(error); }
    });
    // Abort may have happened between the initial check and listener setup.
    if (signal?.aborted) abort();
    else request.end(body);
  });
}
