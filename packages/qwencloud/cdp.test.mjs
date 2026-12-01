import { test, expect } from "bun:test"
import { cookieHeader, isAuthed, findBrowser } from "./src/cdp.mjs"

test("cookieHeader keeps only cookies for the domain", () => {
  const cookies = [
    { name: "a", value: "1", domain: ".qwencloud.com" },
    { name: "b", value: "2", domain: ".other.com" },
    { name: "c", value: "3", domain: "home.qwencloud.com" },
  ]
  expect(cookieHeader(cookies, "home.qwencloud.com")).toBe("a=1; c=3")
})

test("cookieHeader of nothing is empty", () => {
  expect(cookieHeader([], "home.qwencloud.com")).toBe("")
})

test("isAuthed needs a pk and a real sec_token", () => {
  expect(isAuthed({ CURRENT_PK: "123", SEC_TOKEN: "tok" })).toBe(true)
  expect(isAuthed({ CURRENT_PK: "", SEC_TOKEN: "0" })).toBe(false)
  expect(isAuthed({ CURRENT_PK: "123", SEC_TOKEN: "0" })).toBe(false)
  expect(isAuthed({})).toBe(false)
  expect(isAuthed(null)).toBe(false)
})

test("findBrowser picks the first chromium present", () => {
  const which = (n) => (n === "chromium" ? "/usr/bin/chromium" : null)
  expect(findBrowser(which)).toBe("/usr/bin/chromium")
})

test("findBrowser falls back to vivaldi", () => {
  const which = (n) => (n === "vivaldi" ? "/usr/bin/vivaldi" : null)
  expect(findBrowser(which)).toBe("/usr/bin/vivaldi")
})

test("findBrowser returns null with no chromium", () => {
  expect(findBrowser(() => null)).toBe(null)
})