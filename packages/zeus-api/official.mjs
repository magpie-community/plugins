import { spawn } from "node:child_process"
import { win32 } from "node:path"

// Only Magpie's native subscription commands belong here. No URLs, passwords,
// account identifiers, command strings or CLI options come from the UI.
const services = [
  ["codex", "ChatGPT"], ["claude", "Claude"],
  ["gemini", "Gemini Code Assist"], ["copilot", "GitHub Copilot"],
]

export function accountButtons() {
  return services.map(([agent, name]) => ({
    id: "add-" + agent,
    label: "Add " + name,
    labels: { zh: "添加 " + name },
    confirm: "Open a local terminal for Magpie to sign in to " + name + "? Complete authorization with the provider. No Zeus key is needed.",
    confirms: { zh: "打开本机终端，由 Magpie 启动 " + name + " 官方登录？请只在厂商页面授权，无需填写宙斯密钥。" },
  }))
}

// A plugin host uses stdin/stdout for its own protocol. Give the user an
// independent interactive terminal, never pipe back a device code or token.
export function terminalPlan(id, platform = process.platform, env = process.env) {
  const service = services.find(([agent]) => id === "add-" + agent)
  if (!service) throw new Error("未知的账号操作。")
  const [agent, name] = service
  const command = "magpie accounts add " + agent
  if (platform === "win32" && env.SystemRoot && win32.isAbsolute(env.SystemRoot)) {
    const file = win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    // $app is an absolute path returned by PowerShell, never evaluated as code.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$app = (Get-Command -Name magpie.com -CommandType Application | Select-Object -First 1).Source",
      "Start-Process -FilePath $app -ArgumentList @('accounts','add','" + agent + "') -WindowStyle Normal",
    ].join("; ")
    return { command, name, file, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script] }
  }
  if (platform === "darwin") {
    return { command, name, file: "/usr/bin/osascript", args: ["-e", 'tell application "Terminal" to do script "' + command + '"', "-e", 'tell application "Terminal" to activate'] }
  }
  if (platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY)) {
    return { command, name, file: "/usr/bin/x-terminal-emulator", args: ["-e", "magpie", "accounts", "add", agent], detached: true }
  }
  return { command, name }
}

export function launchTerminal(plan, signal, start = spawn) {
  if (!plan.file) return Promise.resolve(false)
  return new Promise(resolve => {
    let child
    try {
      child = start(plan.file, plan.args, {
        shell: false, stdio: "ignore", windowsHide: true,
        detached: !!plan.detached, signal, timeout: plan.detached ? 0 : 12000,
      })
    } catch { resolve(false); return }
    child.once("error", () => resolve(false))
    child.once("exit", code => resolve(code === 0))
    if (plan.detached) child.once("spawn", () => { child.unref(); resolve(true) })
  })
}

export async function addOfficial({ id, signal } = {}, launch = launchTerminal) {
  if (signal?.aborted) throw new Error("已取消登录。")
  const plan = terminalPlan(id)
  const opened = await launch(plan, signal)
  if (signal?.aborted) throw new Error("已取消操作，请检查本机是否仍有登录窗口。")
  const lead = opened ? "已请求打开 " + plan.name + " 登录，请在终端和厂商页面完成授权。若未打开，请运行 " : "请在本机终端运行 "
  const english = opened ? "Complete sign-in in the terminal and browser. If neither opens, run " : "Run in your local terminal: "
  return { message: english + plan.command, messages: { zh: lead + plan.command } }
}
