// The legacy Antigravity export and agy use this same Google OAuth client.
const CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com"

export const IMPORT_FROM = {
  en: "Paste an Antigravity Google refresh token (1//…), or choose a JSON export with refresh_token. agy renews the token and lists the account's models before it is added.",
  froms: {
    zh: "粘贴 Antigravity 的 Google 刷新令牌（以 1// 开头），或选择含 refresh_token 的 JSON 文件。agy 会先续签并读取模型列表，再添加账号。",
    "zh-TW": "貼上 Antigravity 的 Google 重新整理權杖（以 1// 開頭），或選擇含 refresh_token 的 JSON 檔。agy 會先更新權杖並讀取模型清單，再加入帳號。",
    ja: "Antigravity の Google 更新トークン（1// で始まる文字列）を貼り付けるか、refresh_token を含む JSON ファイルを選択してください。agy がトークンを更新し、モデル一覧を取得してからアカウントを追加します。",
  },
}

export function refreshTokenOf(text) {
  let value = String(text ?? "").trim()
  if (value.startsWith("{")) {
    let record
    try { record = JSON.parse(value) } catch { throw new Error("The Antigravity credential is not valid JSON.") }
    if (record.client_id !== undefined && record.client_id !== CLIENT_ID) {
      throw new Error("This refresh token belongs to a different OAuth client. Use a token issued to Antigravity.")
    }
    value = typeof record.refresh_token === "string" ? record.refresh_token.trim() : ""
  }
  if (!/^1\/\/[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Expected an Antigravity Google refresh token (1//…) or a JSON export with refresh_token.")
  }
  return value
}

export function refreshTokenFile(refreshToken) {
  return JSON.stringify({
    auth_method: "consumer",
    token: {
      access_token: "",
      token_type: "Bearer",
      refresh_token: refreshToken,
      expiry: new Date(0).toISOString(),
    },
  })
}
