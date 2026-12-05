import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { patchCodexConfig, restoreManagedConfig, topLevelValue } from "./toml.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function pluginPackage() {
  try {
    return JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
  } catch {
    return {};
  }
}

function pluginVersion() {
  return String(pluginPackage().version || "unknown");
}

function panelPort() {
  const pkg = pluginPackage();
  const port = Number(pkg?.magpie?.options?.port ?? pkg?.magpie?.page?.service?.port);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 4399;
}

function refuseOwnPanelPort(gateway) {
  let port;
  try {
    const parsed = new URL(gateway);
    port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  } catch {
    throw new Error("magpie gateway is not a valid URL: " + gateway);
  }
  if (port === panelPort()) {
    throw new Error("magpie gateway points at the plugin's own panel port " + port + "; fix gateway.json or MAGPIE_GATEWAY first");
  }
}

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(temp, file);
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  fs.writeFileSync(temp, text, "utf8");
  fs.renameSync(temp, file);
}

function copyFile(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  fs.copyFileSync(source, temp);
  fs.renameSync(temp, target);
}

export function paths(env = process.env) {
  const magpieDir = env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie");
  const codexDir = env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return {
    magpieDir,
    codexDir,
    gatewayFile: path.join(magpieDir, "gateway.json"),
    settingsFile: path.join(magpieDir, "settings.json"),
    stateFile: path.join(magpieDir, "codex-toolbox-state.json"),
    configFile: path.join(codexDir, "config.toml"),
    backupFile: path.join(codexDir, "config.toml.codex-toolbox.bak"),
    authFile: path.join(codexDir, "auth.json")
  };
}

export function gatewayBase(env = process.env) {
  const override = String(env.MAGPIE_GATEWAY || "").trim();
  if (override) return override.replace(/\/+$/, "");
  const gateway = readJson(paths(env).gatewayFile);
  const address = String(gateway.addr || "[::]:3425");
  const match = address.match(/:(\d+)$/);
  return "http://127.0.0.1:" + (match ? match[1] : "3425");
}

function pickModel(configText, env) {
  const fromConfig = topLevelValue(configText, "model");
  if (fromConfig) return fromConfig;
  const settings = readJson(paths(env).settingsFile);
  if (settings.codexSubagentModel) return String(settings.codexSubagentModel);
  const picked = settings.pickedModels && settings.pickedModels.codex;
  if (Array.isArray(picked) && picked.length) return String(picked[0]);
  return "group/dp";
}

function readConfig(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

function readBackup(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

function configInjected(configText, gateway) {
  const provider = topLevelValue(configText, "model_provider");
  const baseUrl = topLevelValue(configText, "openai_base_url");
  // 光看 provider / openai_base_url 不够：magpie 自己的 login 也会写这两项，
  // 会把「已关断」误报成 injected。chatgpt_base_url 只有本插件会写，用它作签名。
  const chatgptBase = topLevelValue(configText, "chatgpt_base_url");
  return provider === "magpie" && String(baseUrl || "").startsWith(gateway) &&
    String(chatgptBase || "") === "https://localhost:8000/backend-api/";
}

export function state(env = process.env) {
  const location = paths(env);
  const configText = readConfig(location.configFile);
  const stored = readJson(location.stateFile, null);
  const gateway = gatewayBase(env);
  const model = pickModel(configText, env);
  const injected = configInjected(configText, gateway);
  const storedEnabled = stored && typeof stored.enabled === "boolean" ? stored.enabled : null;
  return {
    injected,
    enabled: storedEnabled === null ? injected : storedEnabled,
    configOk: injected,
    gateway,
    model,
    configFile: location.configFile,
    backupFile: location.backupFile,
    authFile: location.authFile,
    hasBackup: fs.existsSync(location.backupFile),
    appliedAt: stored && stored.appliedAt ? stored.appliedAt : null,
    version: pluginVersion()
  };
}

export function setInjection(enabled, env = process.env) {
  const location = paths(env);
  const gateway = gatewayBase(env);
  const hadConfig = fs.existsSync(location.configFile);
  const configText = hadConfig ? fs.readFileSync(location.configFile, "utf8") : "";
  const model = pickModel(configText, env);
  const alreadyInjected = configInjected(configText, gateway);
  const stored = readJson(location.stateFile, null);
  const storedOriginal = stored && typeof stored.original === "string" ? stored.original : null;

  if (enabled) {
    refuseOwnPanelPort(gateway);
    const originalText = alreadyInjected ? (storedOriginal || readBackup(location.backupFile) || configText) : configText;
    if (hadConfig && !alreadyInjected && !fs.existsSync(location.backupFile)) {
      copyFile(location.configFile, location.backupFile);
    }
    writeText(location.configFile, patchCodexConfig(configText, gateway, model));
    writeJson(location.stateFile, {
      enabled: true,
      gateway,
      model,
      original: originalText,
      backup: fs.existsSync(location.backupFile) ? location.backupFile : null,
      appliedAt: new Date().toISOString()
    });
    return state(env);
  }

  if (hadConfig) {
    const originalText = storedOriginal || readBackup(location.backupFile);
    const restoreGateway = stored && typeof stored.gateway === "string" && stored.gateway ? stored.gateway : gateway;
    const restoreModel = stored && typeof stored.model === "string" && stored.model ? stored.model : model;
    if (originalText !== null && configInjected(configText, restoreGateway)) {
      writeText(location.configFile, restoreManagedConfig(configText, originalText, restoreGateway, restoreModel));
    }
  }
  writeJson(location.stateFile, {
    enabled: false,
    gateway,
    model,
    original: null,
    backup: fs.existsSync(location.backupFile) ? location.backupFile : null,
    appliedAt: new Date().toISOString()
  });
  return state(env);
}
