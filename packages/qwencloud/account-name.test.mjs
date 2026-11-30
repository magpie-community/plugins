import { test, expect } from "bun:test"
import { safeAccountName } from "./src/account.mjs"

test("an account name is safe to use as a directory", () => {
  expect(safeAccountName("user@example.com")).toBe("user@example.com")
  expect(safeAccountName("../../etc/passwd")).toBe(".._.._etc_passwd")
  expect(safeAccountName("a/b c")).toBe("a_b_c")
  expect(safeAccountName("")).toBe("")
  expect(safeAccountName(null)).toBe("")
})