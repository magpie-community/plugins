import { test, expect } from "bun:test"
import { fetchAccountEmail } from "./src/account.mjs"

const reply = (body) => async () => ({ ok: true, status: 200, json: async () => body })

test("fetchAccountEmail reads data.Data.SecurityEmail", async () => {
  const body = { code: "200", data: { Data: { SecurityEmail: "danila-763@yandex.ru", AliyunID: "danila-*******dex.ru" } } }
  expect(await fetchAccountEmail({ cookie: "c=1", secToken: "t" }, reply(body))).toBe("danila-763@yandex.ru")
})

test("fetchAccountEmail returns null when no email is set", async () => {
  const body = { code: "200", data: { Data: { SecurityEmail: "" } } }
  expect(await fetchAccountEmail({ cookie: "c=1", secToken: "t" }, reply(body))).toBe(null)
})

test("fetchAccountEmail returns null when the call fails", async () => {
  const impl = async () => { throw new Error("offline") }
  expect(await fetchAccountEmail({ cookie: "c=1", secToken: "t" }, impl)).toBe(null)
})

test("fetchAccountEmail posts the AccountCenter query with the session", async () => {
  let seen
  const impl = async (url, init) => { seen = { url: String(url), body: init.body, cookie: new Headers(init.headers).get("cookie") }; return { ok: true, status: 200, json: async () => ({ data: { Data: { SecurityEmail: "a@b.co" } } }) } }
  await fetchAccountEmail({ cookie: "c=1", secToken: "tok" }, impl)
  expect(seen.url).toContain("product=AccountCenter")
  expect(seen.url).toContain("action=QueryBasicSettings")
  expect(seen.body).toContain("sec_token=tok")
  expect(seen.cookie).toBe("c=1")
})
