import { describe, expect, test } from "bun:test"
import {
  cookieHeaderOf,
  cookieValueOf,
  decodeAccount,
  encodeAccount,
  looksSignedIn,
  parseSetCookie,
  selectSiteCookies,
} from "../lib/cookies.mjs"

describe("parseSetCookie", () => {
  test("reads name, value and attributes", () => {
    const [c] = parseSetCookie("zw.ticket=abc123; Path=/; Domain=.qq.com; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Secure; HttpOnly")
    expect(c.name).toBe("zw.ticket")
    expect(c.value).toBe("abc123")
    expect(c.domain).toBe(".qq.com")
    expect(c.path).toBe("/")
    expect(c.secure).toBe(true)
    expect(c.httpOnly).toBe(true)
    expect(c.expires).toBeGreaterThan(0)
  })

  test("accepts an array and ignores empty entries", () => {
    const out = parseSetCookie(["a=1", "", "b=2; Path=/"])
    expect(out.map((c) => c.name)).toEqual(["a", "b"])
  })

  test("ignores strings without a name=value pair", () => {
    expect(parseSetCookie("Path=/; Secure")).toEqual([])
    expect(parseSetCookie(undefined)).toEqual([])
  })

  test("understands Max-Age", () => {
    const [c] = parseSetCookie("k=v; Max-Age=60")
    const now = Math.floor(Date.now() / 1000)
    expect(c.expires).toBeGreaterThanOrEqual(now + 59)
  })
})

describe("selectSiteCookies", () => {
  test("keeps workrally and parent-domain cookies, drops unrelated hosts", () => {
    const map = selectSiteCookies([
      { name: "keep1", value: "1", domain: ".qq.com" },
      { name: "keep2", value: "2", domain: "workrally.qq.com" },
      { name: "drop", value: "3", domain: "example.com" },
    ])
    expect([...map.keys()].sort()).toEqual(["keep1", "keep2"])
  })

  test("drops expired cookies and lets the later duplicate win", () => {
    const now = Date.now()
    const map = selectSiteCookies(
      [
        { name: "gone", value: "x", expires: Math.floor(now / 1000) - 10 },
        { name: "dup", value: "old" },
        { name: "dup", value: "new" },
      ],
      now,
    )
    expect(map.has("gone")).toBe(false)
    expect(map.get("dup")).toBe("new")
  })
})

describe("cookieHeaderOf", () => {
  test("joins a map, records and an object", () => {
    expect(cookieHeaderOf(new Map([["a", "1"], ["b", "2"]]))).toBe("a=1; b=2")
    expect(cookieHeaderOf([{ name: "c", value: "3" }])).toBe("c=3")
    expect(cookieHeaderOf({ d: "4", skip: "" })).toBe("d=4")
  })
})

describe("looksSignedIn", () => {
  test("recognises the usual Tencent sign-in cookies", () => {
    expect(looksSignedIn("uin=o123; skey=@abc").ok).toBe(true)
    expect(looksSignedIn("zw.ticket=abcdefgh").ok).toBe(true)
  })

  test("recognises the cookies a real WorkRally sign-in sets", () => {
    // Measured from an actual sign-in: the callback response carries no
    // Set-Cookie; the front end writes these afterwards.
    const real =
      "_qimei_fingerprint=0123456789abcdef; _qimei_h38=abc; _qimei_uuid42=abc; " +
      "koa:sess=eyJzZWNyZXQiOiJ4In0; koa:sess.sig=lB8; zaccesstoken=<len 354>; zaccesstoken.sig=s; " +
      "zdeviceid=0123456789abcdef; zdeviceid.sig=s; zuid=0123456789abcdef0123456789abcdef; zuid.sig=s"
    expect(looksSignedIn(real).ok).toBe(true)
    expect(looksSignedIn(real, { strict: true }).ok).toBe(true)
    expect(looksSignedIn("zaccesstoken=abcdefgh; zuid=0123").matched).toBe("zaccesstoken")
    expect(looksSignedIn("zuid=0123456789abcdef").matched).toBe("zuid")
  })

  test("a signature cookie is never reported as the match", () => {
    // `zuid.sig` is a signature of `zuid`; the plain name is what matched.
    const jar = "zuid.sig=kIpOjMF2Qb4zxPp0CQwJhLo56M; zuid=18c31f33c4edbcc47262173e3791d1a2"
    expect(looksSignedIn(jar).matched).toBe("zuid")
    expect(looksSignedIn(jar, { strict: true }).matched).toBe("zuid")
    // A lone signature is not a session.
    expect(looksSignedIn("zuid.sig=kIpOjMF2Qb4zxPp0CQwJhLo56M").ok).toBe(false)
  })

  test("rejects a browser that never signed in", () => {
    const anonymous =
      "koa:sess=eyJzZWNyZXQiOiJ4In0; koa:sess.sig=lB8-r1BMJAywOlChL0R8JynpJEY; _qimei_uuid42=1ac0a10120f1008f0d7fc7acec508028; _qimei_h38=883eb8150d7fc7ac; pgv_pvid=1234; _ga=GA1.2.3.4; lang=zh"
    expect(looksSignedIn(anonymous).ok).toBe(false)
    expect(looksSignedIn("").ok).toBe(false)
  })

  test("a login callback is proof on its own", () => {
    expect(looksSignedIn("koa:sess=x", { callbackSeen: true }).ok).toBe(true)
  })

  test("accepts a long non-anonymous cookie", () => {
    expect(looksSignedIn("pgv_pvid=1; workrally_user=0123456789ab").ok).toBe(true)
  })

  test("strict mode refuses visitor tracking cookies", () => {
    // _qimei_fingerprint is set by merely loading the page; the login flow
    // must never take it (or any unnamed cookie) for a session.
    expect(looksSignedIn("_qimei_fingerprint=0123456789abcdef", { strict: true }).ok).toBe(false)
    expect(looksSignedIn("_qimei_fingerprint=0123456789abcdef", { strict: false }).ok).toBe(false)
    expect(looksSignedIn("visitor=0123456789abcdef", { strict: true }).ok).toBe(false)
    expect(looksSignedIn("zw.ticket=abcdefgh", { strict: true }).ok).toBe(true)
  })
})

describe("cookieValueOf", () => {
  test("returns the value of one cookie", () => {
    expect(cookieValueOf("a=1; b=2", "b")).toBe("2")
    expect(cookieValueOf("a=1", "c")).toBe("")
  })
})

describe("encodeAccount / decodeAccount", () => {
  test("round-trips a signed-in account", () => {
    const key = encodeAccount({ cookie: "zw.ticket=t", accountId: "me@example.com", ecell: "me@example.com", userId: "42", name: "Me" })
    const auth = { type: "api", key }
    const back = decodeAccount(auth)
    expect(back.cookie).toBe("zw.ticket=t")
    expect(back.accountId).toBe("me@example.com")
    expect(back.ecell).toBe("me@example.com")
    expect(back.userId).toBe("42")
  })

  test("falls back through the fields when the account id is missing", () => {
    const back = decodeAccount({ key: encodeAccount({ cookie: "a=b", ecell: "x@y.z" }) })
    expect(back.accountId).toBe("x@y.z")
  })

  test("rejects junk instead of throwing", () => {
    expect(decodeAccount({ key: "not json" })).toBeNull()
    expect(decodeAccount({ key: JSON.stringify({ cookie: "" }) })).toBeNull()
    expect(decodeAccount({ key: JSON.stringify({ cookie: "no-equals-sign" }) })).toBeNull()
    expect(decodeAccount(undefined)).toBeNull()
    expect(decodeAccount({})).toBeNull()
  })
})