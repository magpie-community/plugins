// The console names an account by its security email, which only the Account
// Center query gives: ALIYUN_CONSOLE_CONFIG has ACCOUNT_NAME empty and
// /tool/user/info.json carries just the secToken.
const ENDPOINT = "https://home.qwencloud.com/data/api.json?product=AccountCenter&action=QueryBasicSettings"

export async function fetchAccountEmail({ cookie, secToken }, fetchImpl = fetch) {
  if (!cookie) return null
  try {
    const body = new URLSearchParams({ product: "AccountCenter", action: "QueryBasicSettings", sec_token: secToken ?? "" }).toString()
    const res = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { Cookie: cookie, "content-type": "application/x-www-form-urlencoded", accept: "application/json, text/plain, */*" },
      body,
    })
    const r = await res.json()
    const email = r?.data?.Data?.SecurityEmail
    return typeof email === "string" && email.includes("@") ? email : null
  } catch {
    // an account with no email set, or a failed call, keeps its id as the name
    return null
  }
}

// the account name becomes a directory under the plugin's storage: keep it to
// characters a path can hold, so a name from a remote reply can never escape it
export function safeAccountName(name) {
  return String(name ?? "").replace(/[^A-Za-z0-9@._-]/g, "_")
}
