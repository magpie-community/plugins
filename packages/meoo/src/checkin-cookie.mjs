import { selectCookies, siteCookies, withCdpTab } from "./browser-login.mjs"
import { dailyLogin, expired, webIdentity } from "./meoo.mjs"

export async function checkinWithBrowser({ cdpURL, browserContextId, url, snap, http }, save) {
  if (!cdpURL) throw expired("请配置 MEOO_BROWSER_CDP 或重新登录 Meoo")
  if (!snap.userId || !snap.cookie) throw expired()
  return withCdpTab(cdpURL, "about:blank", browserContextId, async (tab, conn) => {
    if (tab.browserContextId !== browserContextId) {
      // The saved Cookie header has no domain or expiry. Limit replay to this host and session.
      const cookies = snap.cookie.split(/;\s*/).map(pair => {
        const i = pair.indexOf("=")
        if (i <= 0) throw new Error("Meoo 网页 Cookie 格式错误")
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url, path: "/", secure: true, httpOnly: true }
      })
      await conn.send("Storage.setCookies", { browserContextId: tab.browserContextId, cookies })
    }
    await tab.goto(url)
    await tab.waitForURL(value => value.startsWith(url), { timeout: 5000 })
    const { header: cookie } = selectCookies(await siteCookies(tab, url), [])
    const who = await webIdentity(cookie, http)
    if (who.userId !== snap.userId) throw expired("Meoo 浏览器账号不匹配，请重新登录")
    const result = await dailyLogin({ ...snap, cookie }, http)
    if (cookie !== snap.cookie || tab.browserContextId !== browserContextId) await save(cookie, tab.browserContextId)
    return result
  })
}
