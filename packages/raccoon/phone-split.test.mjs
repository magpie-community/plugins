import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

// The endpoint takes only the login page's four regions (中国大陆 / 中国香港 /
// 中国澳门 / 日本); every other code answers COMMON_NATION_CODE_UNSUPPORTED.
test("each supported nation code is taken whole", () => {
  expect(_internal.splitPhone("+8613800138000")).toEqual({ nation: "+86", phone: "13800138000" })
  expect(_internal.splitPhone("+85291234567")).toEqual({ nation: "+852", phone: "91234567" })
  expect(_internal.splitPhone("+85366123456")).toEqual({ nation: "+853", phone: "66123456" })
  expect(_internal.splitPhone("+819012345678")).toEqual({ nation: "+81", phone: "9012345678" })
})

test("+852 is read as +852, not +85", () => {
  // longest-first: a shorter code that is a prefix of a listed one must not win
  expect(_internal.splitPhone("+85291234567").nation).toBe("+852")
})

test("a number with no code is the mainland's", () => {
  expect(_internal.splitPhone("13800138000")).toEqual({ nation: "+86", phone: "13800138000" })
})

test("spaces and hyphens are not part of the number", () => {
  expect(_internal.splitPhone("+86 138 0013 8000")).toEqual({ nation: "+86", phone: "13800138000" })
  expect(_internal.splitPhone("+852-9123-4567")).toEqual({ nation: "+852", phone: "91234567" })
  expect(_internal.splitPhone("+81 90-1234-5678")).toEqual({ nation: "+81", phone: "9012345678" })
})

test("an unsupported code is reported, never truncated to one digit", () => {
  // Before the fix +44 split as { nation: "+4", phone: "41234567890" } and
  // +886 as { nation: "+8", … } — the endpoint then refused a code nobody typed.
  for (const typed of ["+441234567890", "+886912345678", "+16505551234", "+6591234567"]) {
    expect(() => _internal.splitPhone(typed)).toThrow(/只支持 \+852 \/ \+853 \/ \+86 \/ \+81/)
  }
})

test("the refused message shows the number as typed, not a guessed code", () => {
  expect(() => _internal.splitPhone("+441234567890")).toThrow(/\+441234567890/)
  expect(() => _internal.splitPhone("+16505551234")).toThrow(/\+16505551234/)
})

test("a number too short after a listed code is refused as a bad number", () => {
  expect(() => _internal.splitPhone("+852123")).toThrow(/手机号格式不正确/)
  expect(() => _internal.splitPhone("abc")).toThrow(/手机号格式不正确/)
})

test("a password sign-in with an unsupported code fails before any request", async () => {
  // No stub server: reaching the network would throw a different error.
  await expect(_internal.passwordSignIn("+441234567890", "Secret123")).rejects.toThrow(/只支持/)
})
