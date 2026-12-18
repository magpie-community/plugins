import monoize from "./index.mjs"

const OpenCodeMonoize = async (...args) => {
  const hooks = await monoize.server(...args)
  const [method] = hooks.auth.methods
  // Keep the key in OpenCode 2's key method; the adapter renders prompts as text.
  hooks.auth.methods = [{ type: "api", label: method.label, prompts: [method.prompts[0]] }]
  return hooks
}

export default { id: "monoize", server: OpenCodeMonoize }
