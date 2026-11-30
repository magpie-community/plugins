import { test, expect } from "bun:test"
import { safeAccountName } from "./src/account.mjs"

test("an account name is safe to use as a directory", () => {
  expect(safeAccountName("user@example.com")).toBe("user@example.com")
  expect(safeAccountName("../../etc/passwd")).toBe(".._.._etc_passwd")
  expect(safeAccountName("a/b c")).toBe("a_b_c")
  expect(safeAccountName("")).toBe("_")
  expect(safeAccountName(null)).toBe("_")
})
test("dot-only names never pass through", () => {
  for (const bad of [".", "..", "...", " . "]) {
    const out = safeAccountName(bad)
    expect(out).not.toBe(".")
    expect(out).not.toBe("..")
    expect(out.length).toBeGreaterThan(0)
  }
})
