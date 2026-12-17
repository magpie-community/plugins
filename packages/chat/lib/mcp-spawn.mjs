// stdio MCP 服务器的命令怎么启动。
//
// npm、uv、pip 装出来的可执行文件（npx、uvx）是 .cmd/.bat 包装脚本，Node 和
// Bun 不带 shell 拒绝启动它们（CVE-2024-27980 之后 spawn 当场抛 EINVAL）；
// 只写命令名（npx）也找不到，因为不带 shell 的查找只试 .exe/.com，不试旁边的
// .cmd，用户看到的却是「命令不存在」。
// 所以 Windows 上按 PATH + PATHEXT 找命令，找到 .cmd/.bat 就交给 cmd.exe 跑，
// 引号用 cross-spawn 的规则。同一套做法见 packages/agy-cli/platform.mjs 的
// agySpawnSpec，和 packages/cursor 的 cmdLine()/cursorExecutable()。
import { existsSync } from "node:fs";
import path from "node:path";

// cmd.exe 的元字符，在它跑的命令行里用 ^ 转义（cross-spawn 的做法）
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

// Windows 上能直接启动的扩展名：.vbs/.js 要脚本宿主，这里起不来
const DEFAULT_EXTENSIONS = [".com", ".exe", ".bat", ".cmd"];

// pathExtensions 是这次查找要试的扩展名：PATHEXT 里的，只留能直接启动的。
// Windows 的文件名不认大小写，扩展名统一写成小写。
export function pathExtensions(env = process.env) {
  const listed = String(env.PATHEXT ?? env.Pathext ?? "")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^\.(?:com|exe|bat|cmd)$/.test(e));
  return listed.length ? [...new Set(listed)] : DEFAULT_EXTENSIONS;
}

// resolveCommand 按 Windows 的办法找一个命令名的文件：PATH 的目录 + PATHEXT。
// 名字自带路径的照旧（那样 spawn 会说它不在），PATH 上找不到的也照旧。
export function resolveCommand(command, { env = process.env, exists = existsSync } = {}) {
  const name = String(command ?? "");
  if (!name) return name;
  if (/[\\/]/.test(name)) return path.win32.normalize(name);
  const dirs = String(env.PATH ?? env.Path ?? "")
    .split(";")
    .map((d) => d.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  // 名字自带扩展名时不再补 PATHEXT，和 cmd.exe 一样
  const suffixes = /\.[A-Za-z0-9]+$/.test(path.win32.basename(name))
    ? [""]
    : pathExtensions(env);
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.win32.join(dir, name + suffix);
      if (exists(candidate)) return candidate;
    }
  }
  return name;
}

// cmdArgument 是给 cmd.exe 跑的一个参数：先按 C 运行时的规则处理引号和末尾的
// 反斜杠，再把 cmd 的元字符用 ^ 转义
export function cmdArgument(value, doubleEscape = false) {
  let argument = String(value);
  if (/[\0\r\n]/.test(argument)) throw new Error("a Windows command argument contains a line break or NUL");
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  argument = argument.replace(/(?=(\\+?)?)\1$/, "$1$1");
  argument = `"${argument}"`.replace(CMD_META, "^$1");
  // npm 的 cmd 包装脚本转发 %* 时 cmd 会再展开一次
  return doubleEscape ? argument.replace(CMD_META, "^$1") : argument;
}

// cmdLine 是 cmd.exe 要跑的一行：外层的引号由 /s 去掉，路径不单独加引号
export function cmdLine(file, args = [], doubleEscape = false) {
  const line = [
    path.win32.normalize(file).replace(CMD_META, "^$1"),
    ...args.map((a) => cmdArgument(a, doubleEscape)),
  ].join(" ");
  return `"${line}"`;
}

// spawnSpec 决定 stdio MCP 服务器怎么起：Windows 上 .cmd/.bat 交给 cmd.exe，
// 别处照旧 spawn。返回 { file, args, options }，options 直接给 spawn。
export function spawnSpec(command, args, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const list = (Array.isArray(args) ? args : []).map(String);
  if (platform !== "win32") return { file: String(command ?? ""), args: list, options: {} };
  const file = resolveCommand(command, { env, exists });
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args: list, options: {} };
  if (/[\0\r\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL");
  // npm 装在 node_modules/.bin 里的包装脚本转发 %*，cmd 会再展开一次
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const comspec = env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe";
  return {
    file: comspec,
    args: ["/d", "/v:off", "/s", "/c", cmdLine(file, list, doubleEscape)],
    options: { windowsVerbatimArguments: true },
  };
}
