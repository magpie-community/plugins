'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { loadSdk } = require('./sdk.cjs')

// Worker 使用随插件发布的代码，旧版已安装的 shim 也只提供链接和消息泵。
const dir = process.env.TURING_SDK_DIR || __dirname
const upstream = loadSdk(dir)
const pumpPath = path.join(dir, 'winpump.node')
if (!fs.existsSync(pumpPath)) {
  module.exports = upstream
} else {
  const { pump } = require(pumpPath)
  if (typeof pump !== 'function') throw new Error('Invalid message pump')
  module.exports = {
    isSupported: upstream.isSupported?.bind(upstream),
    getLoadError: upstream.getLoadError?.bind(upstream),
    configure: upstream.configure?.bind(upstream),
    async fetchDeviceToken(options) {
      const timer = setInterval(pump, 15)
      try {
        return await upstream.fetchDeviceToken(options)
      } finally {
        clearInterval(timer)
      }
    },
  }
}
