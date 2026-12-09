// magpie and OpenCode both take a plugin's function from the default export's
// `server` (v1 shape); `MiraPlugin` keeps the named export older loaders read.
import plugin from "./provider.mjs"

export const MiraPlugin = plugin.server
export default { id: plugin.id, server: plugin.server }
