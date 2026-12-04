// src/home.mjs —— 解析用户主目录
//
// Node 的 os.homedir() 在 POSIX 上会读 $HOME，Bun 不一定（它可能直接问
// getpwuid）。社区 CI 用 `HOME=$(mktemp -d) bun test` 隔离测试环境：如果这里
// 不先看环境变量，插件就会读写真实 ~/.cache/magpie，测试也永远对不上。
//
// 约定：写入缓存/配置的模块一律走 homeDir()，不要直接 import os.homedir。

import { homedir } from "node:os"

export function homeDir() {
  if (process.platform === "win32") return process.env.USERPROFILE || homedir()
  return process.env.HOME || homedir()
}