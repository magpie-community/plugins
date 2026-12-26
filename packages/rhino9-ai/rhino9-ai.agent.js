export const agent = {
  id: "rhino9-ai",
  name: "Magpie-Rhino",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0OCIgaGVpZ2h0PSI0OCIgdmlld0JveD0iMCAwIDQ4IDQ4Ij48c3R5bGU+cmVjdHtmaWxsOiNGNUY2RkE7c3Ryb2tlOiNEMkQ2RTB9cGF0aHtzdHJva2U6IzAwNjZDQ31AbWVkaWEocHJlZmVycy1jb2xvci1zY2hlbWU6ZGFyayl7cmVjdHtmaWxsOiMxQzFFMjQ7c3Ryb2tlOiMzQTNGNEJ9cGF0aHtzdHJva2U6IzQwOUNGRn19PC9zdHlsZT48cmVjdCB4PSIzIiB5PSIzIiB3aWR0aD0iNDIiIGhlaWdodD0iNDIiIHJ4PSIxMSIgc3Ryb2tlLXdpZHRoPSIyIi8+PHBhdGggZD0iTTEzIDMzVjE2TDI0IDI2TDM1IDE2VjMzIiBmaWxsPSJub25lIiBzdHJva2Utd2lkdGg9IjMuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+PC9zdmc+",
  dir: "~/.config/miki-rhino",
  config: "~/.config/miki-rhino/magpie-connection.json",
  format: "json",
  model: "model",
  ua: [],
  notice: "Connects to MikiRhino for Rhino 8.20+ and Rhino 9. First install the miki-rhino Yak package through Rhino PackageManager or https://github.com/mikidaren/MikiRhino/releases, then restart Rhino. Connect this Agent in Magpie and open the MikiRhino panel in Rhino. The old RhinoAI and _MCPStart are no longer required. 本插件对接 MikiRhino（支持 Rhino 8.20+ 与 Rhino 9）。请先通过 Rhino PackageManager 安装 miki-rhino，或从上述 Releases 安装并重启 Rhino，然后在 Magpie 连接本 Agent，并在 Rhino 打开 MikiRhino 面板。无需旧版 RhinoAI 或 _MCPStart。",
};

function nonemptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Magpie executes agent plugins in its embedded moejs sandbox without URL or Node APIs.
function normalizeGatewayUrl(value) {
  const invalid = () => new Error(
    "Gateway URL must be an HTTP(S) base URL without credentials, query, fragment or control characters. 网关 URL 必须是无用户信息、查询参数、片段或控制字符的 HTTP(S) 基础地址。",
  );
  if (!nonemptyString(value) || /[\x00-\x20\x7f-\x9f\\]/.test(value)) {
    throw invalid();
  }
  const match = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
  if (!match || /[?#]/.test(value) || match[2].includes("@")) {
    throw invalid();
  }
  const protocol = match[1].toLowerCase();
  const authMatch = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(match[2]);
  if (!authMatch) {
    throw invalid();
  }
  const host = authMatch[1].toLowerCase();
  if (host.startsWith("[")) {
    if (host.length <= 3 || !host.includes(":")) {
      throw invalid();
    }
  } else if (!host || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    throw invalid();
  }
  let portPart = "";
  if (authMatch[2] !== undefined) {
    const portNum = Number(authMatch[2]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw invalid();
    }
    if (!((protocol === "http" && portNum === 80) || (protocol === "https" && portNum === 443))) {
      portPart = ":" + portNum;
    }
  }
  const path = (match[3] || "").replace(/\/+$/, "");
  return protocol + "://" + host + portPart + path;
}

export function connect(input = {}) {
  const selectError = () => new Error(
    "Select a Magpie model and an available gateway first. 请先选择 Magpie 模型或自定义路由组，并连接有效网关。",
  );
  if (!input || typeof input !== "object") {
    throw selectError();
  }
  const { gateway, model } = input;
  if (!gateway || typeof gateway !== "object" || !nonemptyString(gateway.key) || (gateway.url === undefined && gateway.v1 === undefined)) {
    throw selectError();
  }
  const rootUrl = gateway.url !== undefined ? normalizeGatewayUrl(gateway.url) : undefined;
  const v1Url = gateway.v1 !== undefined ? normalizeGatewayUrl(gateway.v1) : undefined;
  if (model !== undefined && model !== null && !nonemptyString(model.id)) {
    throw selectError();
  }
  const baseUrl = v1Url !== undefined
    ? v1Url
    : rootUrl.endsWith("/v1") ? rootUrl : rootUrl + "/v1";
  const gatewayUrl = rootUrl !== undefined
    ? rootUrl
    : v1Url.endsWith("/v1") ? v1Url.slice(0, -3) : v1Url;

  // Magpie writes the exact selected ID to agent.model. Do not rewrite or split it.
  return { baseUrl, gatewayUrl, apiKey: gateway.key };
}
