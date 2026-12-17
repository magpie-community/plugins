export const PROVIDER = "monid";
export const DEFAULT_MCP_URL = "https://mcp.monid.ai/v1";
export const USER_AGENT = "monid-magpie/0.1.0";
export const SCOPES = "openid profile email offline_access user:org:read";

export function serviceURL(value, label = "Monid") {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `${label} endpoints must use HTTPS (HTTP is allowed on loopback for local testing).`,
    );
  }
  return url;
}
