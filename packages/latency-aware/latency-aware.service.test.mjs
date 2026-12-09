import { expect, test } from "bun:test"
import { parseOrders } from "./lib/order.mjs"

const log = [
  "2026/12/09 19:00:00 masking: something else",
  "2026/12/09 19:13:50 middleware /x [info]: latency-aware order: officeace=0.9s > trae-cn@Slow User=3.2s > workbuddy=untried > loomy=21.9s*",
  "2026/12/09 19:28:50 middleware /x [info]: latency-aware order: officeace=1.1s > trae-cn@Slow User=3.4s",
  "2026/12/09 19:43:50 middleware /x [info]: latency-aware order (pace): a=untried > b=resting",
].join("\n")

test("reads the last orders, newest first", () => {
  const got = parseOrders(log, 2)
  expect(got).toHaveLength(2)
  expect(got[0].at).toBe("2026/12/09 19:43:50")
  expect(got[0].pace).toBe(true)
  expect(got[1].at).toBe("2026/12/09 19:28:50")
})

test("a key with a space and the slow mark read back whole", () => {
  const [newest] = parseOrders(log, 1).length ? parseOrders(log, 3).slice(-1) : []
  expect(newest.seats).toEqual([
    { key: "officeace", how: "0.9s", slow: false },
    { key: "trae-cn@Slow User", how: "3.2s", slow: false },
    { key: "workbuddy", how: "untried", slow: false },
    { key: "loomy", how: "21.9s", slow: true },
  ])
})

test("nothing to read is an empty list", () => {
  expect(parseOrders("no order here")).toEqual([])
})
