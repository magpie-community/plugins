import path from "node:path";
import os from "node:os";
import { configBool, configString, firstExisting } from "./core.mjs";

let queue = Promise.resolve();

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name !== "AbortError" && !/operation was aborted/i.test(reason.message)) {
    return reason;
  }
  return new Error("点点请求已取消");
}

export function profileDir(options = {}) {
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

async function launchAndRun(options, callback, signal) {
  const executablePath = chromePath(options);
  if (!executablePath) throw new Error("未找到 Chrome；请在插件选项里设置 chromePath");
  const { default: puppeteer } = await import("puppeteer-core");
  if (signal?.aborted) throw abortError(signal);
  let browser;
  try {
    browser = await puppeteer.launch({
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
  } catch (error) {
    if (/user data directory|profile|in use|lock/i.test(String(error?.message ?? error))) {
      throw new Error(`Chrome 启动失败：登录用的 profile 正被另一个 Chrome 窗口占用，请先关闭登录用的窗口再试。(${error?.message ?? error})`);
    }
    throw error;
  }
  try {
    return await callback(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function withBrowser(options, callback, signal) {
  const next = queue.then(() => {
    if (signal?.aborted) throw abortError(signal);
    return launchAndRun(options, callback, signal);
  });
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
