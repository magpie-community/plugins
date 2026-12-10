import { createComateProviderHooks } from "./src/provider.mjs"

export const BaiduComateBridgePlugin = async (input = {}, options = {}) => {
  return createComateProviderHooks(input, options)
}
