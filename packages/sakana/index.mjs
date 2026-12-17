import { createSakanaProviderHooks } from "./src/provider.mjs"

export const SakanaBridgePlugin = async (input = {}, options = {}) => {
  return createSakanaProviderHooks(input, options)
}
