import { expect, test } from "bun:test"
import { parseOrder } from "./lib/order.mjs"

test("reads the last order line, a key with a space and the slow mark included", () => {
  const text = [
    "2026/12/09 19:00:00 masking: something else",
    "2026/12/09 19:43:50 middleware /x [info]: latency-aware order: officeace=0.9s > trae-cn@Slow User=3.2s > workbuddy=untried > loomy=21.9s*",
  ].join("\n")
  const got = parseOrder(text)
  expect(got.at).toBe("2026/12/09 19:43:50")
  expect(got.pace).toBe(false)
  expect(got.seats).toEqual([
    { key: "officeace", how: "0.9s", slow: false },
    { key: "trae-cn@Slow User", how: "3.2s", slow: false },
    { key: "workbuddy", how: "untried", slow: false },
    { key: "loomy", how: "21.9s", slow: true },
  ])
})

test("knows a pace-mode line, and ignores everything else", () => {
  expect(parseOrder("no order here")).toBeNull()
  const line = "2026/12/09 19:44:00 middleware /x [info]: latency-aware order (pace): a=untried > b=resting"
  const got = parseOrder(line)
  expect(got.pace).toBe(true)
  expect(got.seats).toEqual([
    { key: "a", how: "untried", slow: false },
    { key: "b", how: "resting", slow: false },
  ])
})
