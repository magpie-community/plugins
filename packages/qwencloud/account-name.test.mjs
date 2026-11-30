import { test, expect } from "bun:test"
import { safeAccountName } from "./src/account.mjs"

test("a clean name is kept as it is", () => {
  expect(safeAccountName("user@example.com")).toBe("user@example.com")
  expect(safeAccountName("danila-763@yandex.ru")).toBe("danila-763@yandex.ru")
})

test("a name that had to change carries a hash and keeps its shape", () => {
  expect(safeAccountName("../../etc/passwd")).toMatch(/^\.\._\.\._etc_passwd-[0-9a-f]{8}$/)
  expect(safeAccountName("a/b c")).toMatch(/^a_b_c-[0-9a-f]{8}$/)
})

test("dot-only and empty names never name a place that walks the tree", () => {
  for (const bad of [".", "..", "...", " . ", "", null, undefined]) {
    const out = safeAccountName(bad)
    expect(out).not.toBe(".")
    expect(out).not.toBe("..")
    expect(out.length).toBeGreaterThan(2)
  }
})

test("distinct remote names never share one directory", () => {
  expect(safeAccountName("a/b")).not.toBe(safeAccountName("a:b"))
  expect(safeAccountName("...")).not.toBe(safeAccountName(".._"))
})

test("the same name always lands in the same directory", () => {
  expect(safeAccountName("a/b")).toBe(safeAccountName("a/b"))
})