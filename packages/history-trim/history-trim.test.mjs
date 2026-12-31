import * as mod from "./history-trim.middleware.js"
import { check } from "../../scripts/middleware.mjs"
import { expect, test } from "bun:test"

check(import.meta.dir, mod)

function foldHistory(content, options = {}) {
  const body = {
    model: "m",
    messages: [
      { role: "user", content },
      { role: "assistant", content: "ok" },
    ],
  }
  const out = mod.onRequest(body, { protocol: "chat", options, state: {} }) ?? body
  return out.messages[0].content
}

test("#3193: fenced code blocks keep blank runs and trailing whitespace", () => {
  const input = "line1  \nline2\n\n\n\n```js\nconst a = 1  \n\n\n\nconst b = 2\t\n```"
  expect(foldHistory(input)).toBe("line1  \nline2\n\n```js\nconst a = 1  \n\n\n\nconst b = 2\t\n```")
})

test("#3193: fence as first line, tilde fences, longer closing fences, and info strings", () => {
  const firstLine = "```diff\n-a  \n+b\n\n\n\n+c\n```\n\n\n\nafter"
  expect(foldHistory(firstLine)).toBe("```diff\n-a  \n+b\n\n\n\n+c\n```\n\nafter")

  const tilde = "~~~\nx  \n\n\n\n```\n\n\n\n~~~\n\n\n\nend"
  expect(foldHistory(tilde)).toBe("~~~\nx  \n\n\n\n```\n\n\n\n~~~\n\nend")

  const longer = "````md\n```\n\n\n\n```\n\n\n\n`````\n\n\n\ndone"
  expect(foldHistory(longer)).toBe("````md\n```\n\n\n\n```\n\n\n\n`````\n\ndone")

  // Backtick info strings containing another backtick do not open a fence (CommonMark).
  const inline = "```not`a`fence\n\n\n\nx"
  expect(foldHistory(inline)).toBe("```not`a`fence\n\nx")
})

test("#3193: Markdown hard breaks preserve two trailing spaces outside whitespace-only lines", () => {
  expect(foldHistory("a  \nb    \nc\t  \nd \ne\t\n   \nf")).toBe("a  \nb  \nc  \nd\ne\n\nf")
  // Trailing spaces at EOF with no following line still preserve two if keepHardBreaks is on.
  expect(foldHistory("a   ")).toBe("a  ")
})

test("#3193: CRLF blank runs stay unfolded and single space before CRLF trims as before", () => {
  expect(foldHistory("a \r\nb")).toBe("a\r\nb")
  expect(foldHistory("a\r\n\r\n\r\nb")).toBe("a\r\n\r\n\r\nb")
  expect(foldHistory("```js\r\na  \r\n\r\n\r\nb\r\n```\r\n\r\n\r\nc")).toBe("```js\r\na  \r\n\r\n\r\nb\r\n```\r\n\r\n\r\nc")
})

test("#3193: codeAware: false and keepHardBreaks: false restore 0.2.0 output", () => {
  const input = "line1  \nline2\n\n\n\n```js\nconst a = 1  \n\n\n\nconst b = 2\n```"
  expect(foldHistory(input, { codeAware: false, keepHardBreaks: false })).toBe(
    "line1\nline2\n\n```js\nconst a = 1\n\nconst b = 2\n```",
  )
  expect(foldHistory(input, { codeAware: false, keepHardBreaks: true })).toBe(
    "line1  \nline2\n\n```js\nconst a = 1  \n\nconst b = 2\n```",
  )
  expect(foldHistory(input, { codeAware: true, keepHardBreaks: false })).toBe(
    "line1\nline2\n\n```js\nconst a = 1  \n\n\n\nconst b = 2\n```",
  )
})