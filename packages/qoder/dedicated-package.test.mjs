// magpie-community/plugins#2058 (wcqqq1214): a personal_ultra account's two
// dedicated credit packages showed in magpie by their internal ids
// (act-20261203-307, act-20261201-170) and with no expiry, while Qoder's own
// panel said "SOTA Exclusive Credits — Expires on Dec 7, 2026" and "QBot
// Exclusive Credits — Expires on Dec 17, 2026". testdata/usage-2058.json is
// the reporter's captured /sash/api/v2/me/usage body, ids redacted by them.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { _internal } from "./index.mjs"

const BODY = JSON.parse(readFileSync(new URL("./testdata/usage-2058.json", import.meta.url), "utf8"))
const clone = () => JSON.parse(JSON.stringify(BODY))

test("a dedicated package is named and dated as Qoder's panel does (#2058)", () => {
  const u = _internal.parseUsage(BODY)
  const pkgs = u.windows.filter((w) => w.runsOutAt || /Exclusive|act-/.test(w.name))
  expect(pkgs).toEqual([
    {
      name: "SOTA Exclusive Credits", used: 0, display: "0 / 10000 credits", amount: 0, limit: 10000, unit: "credits",
      aside: true, runsOutAt: "2026-12-07T15:58:59.000Z", runsOut: 10000,
    },
    {
      name: "QBot Exclusive Credits", used: 0, display: "0 / 1000 credits", amount: 0, limit: 1000, unit: "credits",
      aside: true, runsOutAt: "2026-12-17T15:58:59.000Z", runsOut: 1000,
    },
  ])
  // no window goes by an internal id
  expect(u.windows.map((w) => w.name).filter((n) => n.startsWith("act-"))).toEqual([])
})

test("the plan's pools are read as before, and only they are counted (#2058)", () => {
  const u = _internal.parseUsage(BODY)
  expect(u.plan).toBe("personal_ultra")
  // the plan's 13,489 left and the add-on's 100, together; the packages
  // are spent first on Sonus and QBot alone, so they stop nothing else
  const counted = u.windows.filter((w) => !w.aside)
  expect(counted.map((w) => [w.name, w.amount, w.limit, w.resetsAt])).toEqual([["Total credits", 6511, 20100, "2027-01-01T16:00:00.000Z"]])
  // a package used up leaves the account its plan's credits
  const spent = clone()
  for (const p of spent.qoderUsage.dedicatedResourcePackages) Object.assign(p, { used: p.total, remaining: 0 })
  const s = _internal.parseUsage(spent)
  expect(s.windows.filter((w) => !w.aside).map((w) => Math.round(100 - w.used))).toEqual([68])
  // and nothing left lapses: no expiry told for a package with none left
  expect(s.windows.filter((w) => w.runsOutAt)).toEqual([])
})

test("a dedicated package's 9999-12-31 expiresAt is no lapse date, a real one still is", () => {
  const pkg = (expiresAt) => _internal.parseUsage({
    displayMode: "qoder",
    qoderUsage: {
      userType: "personal_ultra",
      dedicatedResourcePackages: [{ name: "SOTA", total: 1000, used: 0, remaining: 1000, unit: "credits", expiresAt }],
    },
  }).windows[0]
  // Qoder marks "no end" with 9999-12-31: it is not a date to lapse or route on
  for (const sentinel of [253402214400000, 253402214400, "9999-12-31T00:00:00Z"]) {
    expect(pkg(sentinel)).toEqual({ name: "SOTA", used: 0, display: "0 / 1000 credits", amount: 0, limit: 1000, unit: "credits", aside: true })
  }
  // a real expiry still lapses what is left
  expect(pkg("2026-12-07T15:58:59.000Z")).toEqual({
    name: "SOTA", used: 0, display: "0 / 1000 credits", amount: 0, limit: 1000, unit: "credits", aside: true,
    runsOutAt: "2026-12-07T15:58:59.000Z", runsOut: 1000,
  })
  // the edge of the sanity cut: 2998 is a date, 3000 no more than the sentinel
  expect(pkg("2998-12-31T00:00:00.000Z").runsOutAt).toBe("2998-12-31T00:00:00.000Z")
  expect(pkg("3000-01-01T00:00:00.000Z").runsOutAt).toBeUndefined()
})

test("a package's title: English first, else the language it has, else its name, else Dedicated credits", () => {
  const pkg = (labels, name = "act-1") => ({
    displayMode: "qoder",
    qoderUsage: { dedicatedResourcePackages: [{ name, total: 10, used: 1, unit: "credits", ...(labels ? { displayLabels: labels } : {}) }] },
  })
  const nameOf = (body) => _internal.parseUsage(body).windows.map((w) => w.name)
  const title = (valueI18n) => [{ dimension: "description", value: "d", valueI18n: { "en-US": "not this" } }, { dimension: "title", value: "sota model series", valueI18n }]
  expect(nameOf(pkg(title({ "zh-CN": "SOTA 专属积分", "en-US": "SOTA Exclusive Credits" })))).toEqual(["SOTA Exclusive Credits"])
  expect(nameOf(pkg(title({ zh_CN: "SOTA 专属积分", en: " SOTA " })))).toEqual(["SOTA"])
  expect(nameOf(pkg(title({ "zh-CN": "SOTA 专属积分" })))).toEqual(["SOTA 专属积分"])
  // the bare value is a key Qoder's client looks up, not a name it shows
  expect(nameOf(pkg(title({})))).toEqual(["act-1"])
  expect(nameOf(pkg(title({ "en-US": "  " })))).toEqual(["act-1"])
  expect(nameOf(pkg([{ dimension: "TITLE", value: "x", value_i18n: { "en-US": "Snake" } }]))).toEqual(["Snake"])
  expect(nameOf(pkg(undefined))).toEqual(["act-1"])
  expect(nameOf(pkg("not a list"))).toEqual(["act-1"])
  expect(nameOf(pkg(undefined, ""))).toEqual(["Dedicated credits"])
})

test("two packages under one title are two windows", () => {
  const body = clone()
  const [a, b] = body.qoderUsage.dedicatedResourcePackages
  b.displayLabels = a.displayLabels
  const names = _internal.parseUsage(body).windows.map((w) => w.name)
  expect(names.filter((n) => n.startsWith("SOTA"))).toEqual(["SOTA Exclusive Credits", "SOTA Exclusive Credits 2"])
})

test("a free plan of 0 beside a dedicated package still reads as out of credits", () => {
  // the plan's pools hold nothing, so every model but the package's own is
  // refused: the account's own Credits window says so, the package beside it
  const u = _internal.parseUsage({
    displayMode: "qoder",
    qoderUsage: {
      userType: "personal_standard",
      userQuota: { total: 0, used: 0, remaining: 0, unit: "credits" },
      dedicatedResourcePackages: [clone().qoderUsage.dedicatedResourcePackages[1]],
    },
  })
  expect(u.windows.map((w) => [w.name, w.used, !!w.aside])).toEqual([["Credits", 100, false], ["QBot Exclusive Credits", 0, true]])
})
