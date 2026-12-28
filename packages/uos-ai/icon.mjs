// icon.mjs — the picture for UOS AI's row in magpie's Agents page.
//
// magpie takes an agent's picture in the form it takes a plugin provider's:
// uos-ai.agent.js gives a `data:image/…` URI, and magpie decodes it, stores the SVG
// in its own icon folder and shows its copy
// (internal/provider/plugin_icon.go: "an agent a plugin adds shows it as a
// provider's does"). So nothing here writes magpie's files: this module is
// what makes that URI out of assets/uos-ai.svg, for the tests and for anyone
// updating the picture.
//
// uos-ai.agent.js keeps the URI as a literal because it runs in magpie's JS
// engine, which has no filesystem. uos-ai.test.mjs and package.json hold the
// two together: a picture changed in assets/ without the agent module (and
// the market card) following it fails the tests rather than silently
// leaving the old icon on the row.

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** The prefix a data URI for an SVG starts with. */
export const ICON_MEDIA = "data:image/svg+xml;base64,"

/** The picture this plugin ships. */
export function iconSource() {
  return fileURLToPath(new URL("./assets/uos-ai.svg", import.meta.url))
}

/** The SVG's bytes, as they are shipped. */
export function iconBytes() {
  return readFileSync(iconSource())
}

/**
 * The URI uos-ai.agent.js carries: what magpie's PluginOwnIcon decodes and keeps.
 * A plugin's agent needs a picture it can be given, and a data URI is the
 * form that needs nothing of magpie's filesystem first.
 */
export function iconDataURI() {
  return ICON_MEDIA + iconBytes().toString("base64")
}
