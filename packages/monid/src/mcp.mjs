
function parseMessages(raw) {
  const messages = [];
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return [parsed];
  } catch {}
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (!data.length) continue;
    for (const item of data) {
      try {
        const parsed = JSON.parse(item);
        if (parsed && typeof parsed === "object") messages.push(parsed);
      } catch {}
    }
    if (data.length > 1) {
      try {
        const parsed = JSON.parse(data.join("\n"));
        if (parsed && typeof parsed === "object") messages.push(parsed);
      } catch {}
    }
  }
  return messages;
}

function errorText(result) {
  const text = Array.isArray(result?.content)
    ? result.content
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
        .trim()
    : "";
  if (text) return text;
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    return JSON.stringify(result.structuredContent);
  }
  return "";
}

export async function callMcpTool({
  url,
  token,
  name,
  args,
  signal,
  timeoutMs,
  userAgent,
}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
        "User-Agent": userAgent,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args ?? {} },
      }),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`Monid ${name} request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw error;
  }
  const raw = await response.text();
  if (!response.ok) {
    const expired = response.status === 401 || response.status === 403;
    throw Object.assign(
      new Error(
        expired
          ? `Monid refused the sign-in or API key (HTTP ${response.status}). Sign in again or check the key.`
          : `Monid request failed (HTTP ${response.status}).`,
      ),
      { status: response.status },
    );
  }
  const messages = parseMessages(raw);
  const message =
    messages.find(
      (item) =>
        item?.jsonrpc === "2.0" && (item.result !== undefined || item.error !== undefined),
    ) ?? messages.at(-1);
  if (!message || message.jsonrpc !== "2.0") {
    throw new Error("Monid MCP returned an invalid response.");
  }
  if (message.error) {
    const code = message.error.code ?? "unknown";
    const said = typeof message.error.message === "string" ? `: ${message.error.message}` : "";
    throw new Error(`Monid MCP error (${code})${said}`);
  }
  const result = message.result;
  if (!result || typeof result !== "object") {
    throw new Error("Monid MCP returned no result.");
  }
  if (result.isError === true) {
    const said = errorText(result);
    throw new Error(`Monid tool failed${said ? `: ${said}` : ""}`);
  }
  return result;
}
