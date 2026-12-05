import fs from "node:fs";
import crypto from "node:crypto";
import { signedToken } from "./chatgpt-compat.mjs";

const ACCOUNT_ID = "acc-local";
const BACKUP_SUFFIX = ".codex-toolbox-virtual.bak";

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

function readAuth(file) {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text);
}

function atomicWrite(file, data) {
  const temp = file + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, file);
}

function atomicCopy(source, target) {
  atomicWrite(target, fs.readFileSync(source));
}

function nowRfc3339() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isOurs(value) {
  return value && value.auth_mode === "chatgpt" && value.tokens && value.tokens.account_id === ACCOUNT_ID;
}

export function enableVirtualAuth(location) {
  const file = location.authFile;
  const backup = file + BACKUP_SUFFIX;
  const live = readAuth(file);
  if (isOurs(live)) return { active: true, changed: false };
  if (!live || typeof live !== "object" || !live.OPENAI_API_KEY) {
    throw new Error("auth.json missing OPENAI_API_KEY");
  }
  atomicCopy(file, backup);
  const token = signedToken();
  const after = {
    ...live,
    tokens: {
      id_token: token,
      access_token: token,
      refresh_token: "local-refresh",
      account_id: ACCOUNT_ID
    },
    auth_mode: "chatgpt",
    last_refresh: nowRfc3339()
  };
  atomicWrite(file, JSON.stringify(after, null, 2) + "\n");
  return { active: true, changed: true, backup };
}

export function disableVirtualAuth(location) {
  const file = location.authFile;
  const backup = file + BACKUP_SUFFIX;
  let live;
  try { live = readAuth(file); } catch (error) {
    throw new Error("auth.json unreadable during restore: " + String(error && error.message || error));
  }
  if (!isOurs(live)) return { active: false, changed: false };
  if (fs.existsSync(backup)) {
    const original = fs.readFileSync(backup);
    atomicWrite(file, original);
    if (!fs.readFileSync(file).equals(original)) {
      throw new Error("auth.json restore verification failed");
    }
    fs.unlinkSync(backup);
  } else {
    delete live.tokens;
    delete live.last_refresh;
    live.auth_mode = "apikey";
    atomicWrite(file, JSON.stringify(live, null, 2) + "\n");
  }
  return { active: false, changed: true };
}

export function virtualAuthStatus(location) {
  const live = readJson(location.authFile);
  return {
    active: Boolean(isOurs(live)),
    hasBackup: fs.existsSync(location.authFile + BACKUP_SUFFIX)
  };
}
