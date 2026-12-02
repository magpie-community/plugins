export const agent = {
  id: "rhino9-ai",
  name: "Magpie-Rhino",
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

function normalizeGatewayUrl(value) {
  const invalid = () => new Error(
    "Gateway URL must be an HTTP(S) base URL without credentials, query, fragment or control characters. 网关 URL 必须是无用户信息、查询参数、片段或控制字符的 HTTP(S) 基础地址。",
  );
  if (!nonemptyString(value) || /[\u0000-\u0020\u007f-\u009f\\]/u.test(value)) {
    throw invalid();
  }
  const authority = /^https?:\/\/([^/?#]*)/i.exec(value);
  if (!authority || !authority[1] || authority[1].includes("@") || /[?#]/.test(value)) {
    throw invalid();
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    // Never attach a raw parser exception: it can contain credentials.
    throw invalid();
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw invalid();
  }
  return url.href.replace(/\/+$/, "");
}

export function connect(input = {}) {
  const { gateway, model } = input ?? {};
  if (!nonemptyString(gateway?.url) || !nonemptyString(gateway?.key) || !nonemptyString(model?.id)) {
    throw new Error(
      "Select a Magpie model and an available gateway first. 请先选择 Magpie 模型或自定义路由组，并连接有效网关。",
    );
  }
  const gatewayUrl = normalizeGatewayUrl(gateway.url);
  const baseUrl = gateway.v1 !== undefined
    ? normalizeGatewayUrl(gateway.v1)
    : gatewayUrl.endsWith("/v1") ? gatewayUrl : gatewayUrl + "/v1";

  // Magpie writes the exact selected ID to agent.model. Do not rewrite or split it.
  return { baseUrl, gatewayUrl, apiKey: gateway.key };
}
