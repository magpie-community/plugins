// Windows' own programs by their full paths. Node looks for a bare name in the child's cwd first, and that is often the
// project's folder: a powershell.exe lying there would be started instead of the system's.
import path from "node:path";

export type Env = Record<string, string | undefined>;

/** A program of Windows' own folder: winProgram("System32", "cmd.exe"). */
export function winProgram(env: Env, ...rel: string[]): string {
  const key = Object.keys(env).find((k) => /^systemroot$/i.test(k)) ?? Object.keys(env).find((k) => /^windir$/i.test(k));
  const root = key ? env[key] : "";
  return path.win32.join(root && path.win32.isAbsolute(root) ? root : "C:\\Windows", ...rel);
}

export const winPowerShell = (env: Env = process.env) => winProgram(env, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const winTaskkill = (env: Env = process.env) => winProgram(env, "System32", "taskkill.exe");
export const winExplorer = (env: Env = process.env) => winProgram(env, "explorer.exe");

/** cmd.exe: what ComSpec names when that is a whole path. */
export function winCmd(env: Env = process.env): string {
  const key = Object.keys(env).find((k) => /^comspec$/i.test(k));
  const said = (key && env[key]) || "";
  return path.win32.isAbsolute(said) ? said : winProgram(env, "System32", "cmd.exe");
}
