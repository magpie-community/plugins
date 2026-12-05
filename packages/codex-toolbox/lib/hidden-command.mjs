import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VBS = path.join(HERE, "..", "compat", "run-hidden.vbs");
const WSCRIPT = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "wscript.exe");

export function hiddenCommand(script) {
  return '"' + WSCRIPT + '" "' + VBS + '" "' + process.execPath + '" "' + script + '"';
}
