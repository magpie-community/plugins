import { readFileSync } from "node:fs"

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
export const BRIDGE_INFO = Object.freeze({ name: "magpie-google-ai-plan", version })
