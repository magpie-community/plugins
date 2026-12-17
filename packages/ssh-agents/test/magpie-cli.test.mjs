import { describe, expect, test } from "bun:test"
import {
  GATEWAY_KEY_NAME,
  maskSecret,
  matchGatewayKeyRow,
  parseGatewayKeyList,
  parseNewSecret,
} from "../lib/magpie-cli.mjs"

describe("Magpie CLI helpers", () => {
  test("parses the gateway-key list table", () => {
    const out = [
      "ID                        NAME        STATE                  GATEWAY KEY            LIMIT  MODELS  ACCOUNTS  ACCESS",
      "b664d2a744ae804efc2e7a5e  Magpie      enabled                sk-magpie-key-…543f4e  -      all     all       full",
      "0123456789abcdef01234567  SSH Agents  until 12-31 10:00      sk-magpie-key-…abcdef  10m    prov/m  all       full",
    ].join("\n")
    const rows = parseGatewayKeyList(out)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: "b664d2a744ae804efc2e7a5e", name: "Magpie", state: "enabled", masked: "sk-magpie-key-…543f4e" })
    expect(rows[1]).toMatchObject({ name: GATEWAY_KEY_NAME, state: "until 12-31 10:00", access: "full" })
  })

  test("parses add/rotate secret output and matches rows by suffix", () => {
    const secret = parseNewSecret("noise\nsk-magpie-key-newsecret123456\n")
    expect(secret).toBe("sk-magpie-key-newsecret123456")
    expect(() => parseNewSecret("✓ options set")).toThrow()
    expect(() => parseNewSecret("")).toThrow()
    expect(maskSecret("sk-magpie-key-12345678")).toBe("sk-magpie-key-…345678")
    expect(maskSecret("")).toBe("")
    const rows = [{ id: "a", name: "x", masked: "sk-magpie-key-…345678" }]
    expect(matchGatewayKeyRow(rows, "sk-magpie-key-12345678")?.id).toBe("a")
    expect(matchGatewayKeyRow(rows, "sk-magpie-key-other999")).toBeNull()
  })
})
