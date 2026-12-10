import { describe, expect, test } from "bun:test"
import { classifyFailure, errorTextOf, signInHeaderFor } from "../lib/errors.mjs"

describe("classifyFailure", () => {
  test("a 401 about the session marks the account", () => {
    expect(classifyFailure(401, '{"error":{"message":"invalid token"}}').verdict).toBe("expired")
    expect(classifyFailure(401, "登录已失效").verdict).toBe("expired")
  })

  test("a 403 is treated as a refused account", () => {
    expect(classifyFailure(403, "forbidden").verdict).toBe("expired")
    expect(classifyFailure(403, "无权限访问").verdict).toBe("expired")
  })

  test("a 401 that only talks about the model keeps the account", () => {
    expect(classifyFailure(401, '{"error":{"code":"model_not_found"}}').verdict).toBe("kept")
    expect(classifyFailure(401, "model not available").verdict).toBe("kept")
    expect(classifyFailure(401, "模型不支持").verdict).toBe("kept")
  })

  test("anything else is left to the gateway", () => {
    expect(classifyFailure(429, "rate limited").verdict).toBe("none")
    expect(classifyFailure(500, "boom").verdict).toBe("none")
    expect(classifyFailure(400, "bad request").verdict).toBe("none")
  })
})

describe("signInHeaderFor", () => {
  test("maps a verdict to the header magpie reads", () => {
    expect(signInHeaderFor("expired")).toBe("expired")
    expect(signInHeaderFor("kept")).toBe("kept")
    expect(signInHeaderFor("none")).toBeUndefined()
  })
})

describe("errorTextOf", () => {
  test("digs the message out of the usual shapes", () => {
    expect(errorTextOf({ error: { message: "a" } })).toBe("a")
    expect(errorTextOf({ message: "b" })).toBe("b")
    expect(errorTextOf({ msg: "c" })).toBe("c")
    expect(errorTextOf({ error: "d" })).toBe("d")
    expect(errorTextOf("e")).toBe("e")
    expect(errorTextOf({ code: 7 })).toBe("code 7")
    expect(errorTextOf(null)).toBe("")
  })
})