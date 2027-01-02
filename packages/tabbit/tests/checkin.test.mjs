// The daily sign-in: what Tabbit's own answers come to.

import test from "node:test"
import assert from "node:assert/strict"
import { checkinOf, _internal } from "../src/checkin.mjs"
import { replySaid } from "../src/api.mjs"

const creds = { header: "token=t; user_id=u", token: "t", uid: "u" }

// stub answers the status and the sign-in with what the test wants.
function stub({ status, claim } = {}) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url)
    calls.push({ path: url.pathname, query: url.search, method: init.method ?? "GET", body: init.body })
    if (url.pathname.endsWith("/sign-in/status")) return Response.json(status ?? {})
    if (url.pathname.endsWith("/sign-in")) return Response.json(claim ?? {})
    return new Response("nope", { status: 404 })
  }
  return { calls, restore: () => (globalThis.fetch = original) }
}

const open = (extra) => ({
  sign_in_date: "2026-11-03",
  results: [{ scene_code: "desktop_pet", activity_open: true, signed_today: false, signed_days: 0, total_signed_days: 0, required_days: 3, usage_reward_result: null, pet_entitlement_result: "not_eligible", ...extra }],
})

test("a day already signed is 'done', and nothing is claimed", async () => {
  const { calls, restore } = stub({ status: open({ signed_today: true, signed_days: 1 }) })
  try {
    const out = await checkinOf(creds)
    assert.equal(out.outcome, "done")
    assert.equal(out.streak, 1)
    assert.equal(calls.filter((c) => c.method === "POST").length, 0)
  } finally {
    restore()
  }
})

test("a fresh day is claimed, with the request number Tabbit wants", async () => {
  const { calls, restore } = stub({
    status: open(),
    claim: { sign_in_date: "2026-11-03", results: [{ scene_code: "desktop_pet", activity_open: true, sign_in_result: "signed", signed_days: 1, required_days: 3, usage_reward_result: { amount: 5 } }] },
  })
  try {
    const out = await checkinOf(creds)
    assert.equal(out.outcome, "claimed")
    assert.equal(out.credit, 5)
    assert.equal(out.streak, 1)
    const post = calls.find((c) => c.method === "POST")
    const body = JSON.parse(post.body)
    assert.deepEqual(body.scene_codes, ["desktop_pet"])
    assert.match(body.request_no, /^[0-9a-f-]{36}$/)
  } finally {
    restore()
  }
})

test("a race that lands on 'already_signed' is 'done', not a failure", async () => {
  const { restore } = stub({
    status: open(),
    claim: { results: [{ scene_code: "desktop_pet", activity_open: true, sign_in_result: "already_signed", signed_days: 1 }] },
  })
  try {
    assert.equal((await checkinOf(creds)).outcome, "done")
  } finally {
    restore()
  }
})

test("a closed activity is 'inactive'", async () => {
  const { restore } = stub({ status: { results: [{ scene_code: "desktop_pet", activity_open: false, signed_today: false }] } })
  try {
    assert.equal((await checkinOf(creds)).outcome, "inactive")
  } finally {
    restore()
  }
})

test("no result for the scene is 'ineligible'", async () => {
  const { restore } = stub({ status: { sign_in_date: "2026-11-03", results: [] } })
  try {
    assert.equal((await checkinOf(creds)).outcome, "ineligible")
  } finally {
    restore()
  }
})

test("a word this file hasn't seen is reported, not guessed as a success", async () => {
  const { restore } = stub({ status: open(), claim: { results: [{ scene_code: "desktop_pet", sign_in_result: "throttled" }] } })
  try {
    const out = await checkinOf(creds)
    assert.equal(out.outcome, "failed")
    assert.match(out.message, /throttled/)
  } finally {
    restore()
  }
})

test("a refused sign-in throws with magpie's expired mark", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: "invalid bearer token" }), { status: 401 })
  try {
    await assert.rejects(() => checkinOf(creds), (error) => error.signIn === "expired")
  } finally {
    globalThis.fetch = original
  }
})

test("an HTML error page's 403 fails the check-in without the expired mark (#1199)", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('<!DOCTYPE html>\n<html lang="en">\n<head><title>Service Unavailable</title></head><body></body></html>', {
      status: 403,
      headers: { "content-type": "text/html" },
    })
  try {
    await assert.rejects(
      () => checkinOf(creds),
      (error) => error.signIn === undefined && /Service Unavailable/.test(error.message) && !/refused the sign-in/.test(error.message),
    )
  } finally {
    globalThis.fetch = original
  }
})

test("the status call asks for the scene the service takes", async () => {
  const { calls, restore } = stub({ status: open({ signed_today: true }) })
  try {
    await checkinOf(creds)
    assert.match(calls[0].query, /scene_codes=desktop_pet/)
  } finally {
    restore()
  }
})

test("a failed status call names itself and keeps the body's words", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response("status gateway down", { status: 500 })
  try {
    await assert.rejects(
      () => checkinOf(creds),
      (error) => /sign-in status call/.test(error.message) && /status gateway down/.test(error.message),
    )
  } finally {
    globalThis.fetch = original
  }
})

test("a failed sign-in call names itself and keeps the body's words", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url)
    return url.pathname.endsWith("/sign-in/status")
      ? Response.json(open())
      : new Response("claim gateway down", { status: 502 })
  }
  try {
    await assert.rejects(
      () => checkinOf(creds),
      (error) => /sign-in call/.test(error.message) && /claim gateway down/.test(error.message),
    )
  } finally {
    globalThis.fetch = original
  }
})

test("a reward's number is read out of whatever shape it arrives in", () => {
  assert.equal(_internal.rewardOf({ usage_reward_result: { amount: 3 } }), 3)
  assert.equal(_internal.rewardOf({ usage_reward_result: { credit: "7" } }), 7)
  assert.equal(_internal.rewardOf({ usage_reward_result: 12 }), 12)
  assert.equal(_internal.rewardOf({ usage_reward_result: null }), undefined)
  assert.equal(_internal.rewardOf({}), undefined)
})

test("call() masks cookie values, JWTs and Bearer tokens and strips HTML tags in failure bodies (#2396)", async () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1LTEyMyJ9", "c2lnbmF0dXJl"].join(".")
  const secretCookie = "sess_secret_987654"
  const richCreds = {
    header: `token=${jwt}; sid=${secretCookie}; user_id=u-123`,
    token: jwt,
    uid: "u-123",
    site: "https://web.tabbit.com",
  }
  const otherJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJvdGhlciJ9", "b3RoZXJzaWc"].join(".")
  const original = globalThis.fetch
  try {
    // 1) !res.ok (502 HTML echoing cookies, another JWT and Bearer)
    globalThis.fetch = async () =>
      new Response(`<html><body><h1>502 Bad Gateway</h1><p>echo ${jwt} ${secretCookie} ${otherJwt} Bearer liveBearer999</p></body></html>`, { status: 502 })
    await assert.rejects(
      () => checkinOf(richCreds),
      (e) =>
        /502 Bad Gateway/.test(e.message) &&
        /Bearer …/.test(e.message) &&
        !e.message.includes(jwt) &&
        !e.message.includes("eyJzdWIi") &&
        !e.message.includes(secretCookie) &&
        !e.message.includes("liveBearer999") &&
        !/<[a-z/]/i.test(e.message),
    )

    // 2) 401 sign-in refusal echoing token
    globalThis.fetch = async () =>
      Response.json({ detail: { message: `bad token ${jwt} sid=${secretCookie}` } }, { status: 401 })
    await assert.rejects(
      () => checkinOf(richCreds),
      (e) =>
        e.signIn === "expired" &&
        /Tabbit refused the sign-in \(HTTP 401\)/.test(e.message) &&
        !e.message.includes(jwt) &&
        !e.message.includes(secretCookie),
    )

    // 3) 403 HTML error page with no <title> echoing cookie and tags
    globalThis.fetch = async () =>
      new Response(`<html><body><div>Upstream WAF blocked ${secretCookie} Bearer wafSecret123</div></body></html>`, { status: 403 })
    await assert.rejects(
      () => checkinOf(richCreds),
      (e) =>
        e.signIn === undefined &&
        /with an error page: Upstream WAF blocked … Bearer …/.test(e.message) &&
        !e.message.includes(secretCookie) &&
        !e.message.includes("wafSecret123") &&
        !/<[a-z/]/i.test(e.message),
    )
  } finally {
    globalThis.fetch = original
  }
})

test("replySaid masks URL-encoded credentials in query strings, including across the cut (#2396)", () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const richCreds = { header: `sid=${b64Secret}; user_id=u-1`, token: b64Secret }
  const encoded = encodeURIComponent(b64Secret)
  for (const body of [
    `redirect https://web.tabbit.com/cb?access_token=${encoded}`,
    `${"x".repeat(170)} cb?access_token=${encoded} tail`,
  ]) {
    const out = replySaid(body, richCreds, 200)
    assert.ok(!out.includes("Zq9"), `leaked in: ${out}`)
    assert.ok(!out.includes("xYw7"), `leaked in: ${out}`)
  }
})

test("replySaid decodes HTML entities before masking credentials (#2396)", () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const richCreds = { header: `sid=${b64Secret}; user_id=u-1`, token: b64Secret }
  for (const body of [
    `<html><body><p>bad Zq9&#43;fK3&#x2F;xYw7mN2pQ8rT5v&#61;&#61;</p></body></html>`,
    `error: Zq9&#43;fK3&#x2f;xYw7mN2pQ8rT5v&#61;&#61;`,
    `error: Zq9&plus;fK3&sol;xYw7mN2pQ8rT5v&equals;&equals;`,
  ]) {
    const out = replySaid(body, richCreds, 200)
    assert.ok(!out.includes("Zq9"), `leaked in: ${out}`)
    assert.ok(!out.includes("xYw7"), `leaked in: ${out}`)
  }
})

test("call() masks JSON \\/-escaped credentials in failure bodies (#2396)", async () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const richCreds = {
    header: `token=${b64Secret}; user_id=u-1`,
    token: b64Secret,
    uid: "u-1",
    site: "https://web.tabbit.com",
  }
  const rawJson = `{"detail":{"message":"bad Zq9+fK3\\/xYw7mN2pQ8rT5v=="}}`
  const original = globalThis.fetch
  try {
    for (const status of [401, 502]) {
      globalThis.fetch = async () => new Response(rawJson, { status, headers: { "content-type": "application/json" } })
      await assert.rejects(
        () => checkinOf(richCreds),
        (e) => !e.message.includes("Zq9") && !e.message.includes("xYw7"),
      )
    }
  } finally {
    globalThis.fetch = original
  }
})
