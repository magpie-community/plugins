import path from "node:path";
import os from "node:os";
import { configBool, configString, firstExisting } from "./core.mjs";

let queue = Promise.resolve();

function profileDir(options = {}) {
  const configured = configString(options, "profileDir", "DOTS_PROFILE_DIR");
  if (configured) {
    const expanded = configured.startsWith("~") ? path.join(os.homedir(), configured.slice(1)) : configured;
    return path.resolve(expanded);
  }
  return path.join(os.homedir(), ".config", "magpie", "plugin-data", "magpie-dots-search", "profile");
}

function chromePath(options = {}) {
  const configured = configString(options, "chromePath", "DOTS_CHROME_PATH");
  return firstExisting([
    configured,
    process.env.DOTS_CHROME_PATH,
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]);
}

async function launchAndRun(options, callback) {
  const executablePath = chromePath(options);
  if (!executablePath) throw new Error("未找到 Chrome；请在插件选项里设置 chromePath");
  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    headless: configBool(options, "headless", "DOTS_HEADLESS", true),
    executablePath,
    userDataDir: profileDir(options),
    defaultViewport: { width: 1366, height: 900, deviceScaleFactor: 1 },
    args: [
      "--disable-blink-features=AutomationControlled",
      "--lang=zh-CN",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-dev-shm-usage",
    ],
  });
  try {
    return await callback(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function withBrowser(options, callback) {
  const next = queue.then(() => launchAndRun(options, callback));
  queue = next.then(() => undefined, () => undefined);
  return next;
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("点点请求已取消"));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(signal.reason instanceof Error ? signal.reason : new Error("点点请求已取消"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
