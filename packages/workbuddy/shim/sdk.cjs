'use strict'

const fs = require('node:fs')
const path = require('node:path')
const realpath = fs.realpathSync.native || fs.realpathSync

function nativeFile(dir) {
  if (!dir) return ''
  for (const folder of [path.join(dir, 'build', 'Release'), dir]) {
    let files
    try {
      files = fs.readdirSync(folder).filter(name => /^turing.*\.node$/i.test(name))
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue
      throw error
    }
    if (!files.length) continue
    const name = files.find(name => name.toLowerCase() === 'turing_sdk.node') || (files.length === 1 && files[0])
    if (!name) throw new Error('Ambiguous WorkBuddy SDK binaries')
    const file = realpath(path.join(folder, name))
    if (!fs.statSync(file).isFile()) throw new Error('Expected a native WorkBuddy SDK file')
    return file
  }
  return ''
}

// 从已选中的原生文件反查安装目录，避免校验后再按环境变量选中另一个 SDK。
function sdkRoot(file) {
  const folder = path.dirname(file)
  return /[\\/]build[\\/]Release$/i.test(folder) ? path.dirname(path.dirname(folder)) : folder
}

function isDomesticSdk(dir, file) {
  try {
    if (file === undefined) file = nativeFile(dir)
    const roots = new Set([dir])
    if (file) roots.add(sdkRoot(file))
    for (const root of roots) {
      for (const folder of [root, path.join(root, 'build', 'Release')]) {
        const variant = path.join(folder, 'turing-sdk-variant.json')
        try {
          if (JSON.parse(fs.readFileSync(variant, 'utf8')).variant !== 'domestic') return false
        } catch (error) {
          if (error.code !== 'ENOENT') return false
        }
      }
    }
    return true
  } catch {
    return false
  }
}

function loadSdk(dir) {
  const file = nativeFile(dir)
  if (!file) throw new Error('WorkBuddy SDK binary not found')
  if (process.env.TURING_NATIVE_FILE) {
    let expected = process.env.TURING_NATIVE_FILE
    try {
      expected = realpath(expected)
    } catch {}
    if (file !== expected) {
      throw new Error('WorkBuddy SDK changed after validation')
    }
  }
  if (!isDomesticSdk(dir, file)) throw new Error('Invalid or non-domestic WorkBuddy SDK variant')
  const root = sdkRoot(file)
  if (process.platform === 'win32') {
    process.env.PATH = [path.dirname(file), root, process.env.PATH].join(path.delimiter)
  }
  // 优先使用官方 JS 入口。已存在的入口加载失败时保留原始错误，不能绕过它。
  let entry = file
  const manifest = path.join(root, 'package.json')
  const main = fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).main
  if (main || fs.existsSync(path.join(root, 'index.js'))) {
    entry = require.resolve(root + path.sep)
  } else if (fs.existsSync(path.join(root, 'index.cjs'))) {
    entry = path.join(root, 'index.cjs')
  }
  const relative = path.relative(root, realpath(entry))
  if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('SDK entry outside the selected installation')
  return require(entry)
}

module.exports = { nativeFile, isDomesticSdk, loadSdk }

// 安装时只核对文件和元数据，不加载原生模块。
if (require.main === module) {
  if (parseInt(process.versions.node, 10) < 20) throw new Error('Node.js 20 or later is required')
  const dir = process.argv[2]
  const file = nativeFile(dir)
  if (!file || !isDomesticSdk(dir, file)) throw new Error('Missing, invalid or non-domestic WorkBuddy SDK')
}
