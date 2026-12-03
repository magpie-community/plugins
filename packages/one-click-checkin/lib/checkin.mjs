import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

export const PLUGIN_NAME = "magpie-one-click-checkin";
export const CHECKIN_ARGS = Object.freeze(["accounts", "checkin", "--json"]);
export const DEFAULT_TIMEOUT_MS = 150_000;
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const OUTCOMES = new Set([
  "claimed",
  "done",
  "ineligible",
  "inactive",
  "captcha",
  "own-app",
  "failed",
]);

// CSI and OSC escapes are enough for the terminal styling magpie may use.
const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

export class CheckinError extends Error {
  constructor(code, message, detail = "") {
    super(message);
    this.name = "CheckinError";
    this.code = code;
    this.detail = detail;
  }
}

export function stripAnsi(value) {
  return String(value ?? "").replace(ANSI_CSI, "").replace(ANSI_OSC, "");
}

function tail(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? text.slice(-limit) : text;
}

// Find complete array literals in a stream that may also carry log lines.
// The CLI prints one array at the end, but another array in a log line must
// never be mistaken for the result: more than one top-level array is
// ambiguous, and the caller rejects it rather than guessing.
function arrayCandidates(text) {
  const found = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "[") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
      } else if (char === "[") {
        depth += 1;
      } else if (char === "]") {
        depth -= 1;
        if (depth !== 0) continue;
        const raw = text.slice(start, i + 1);
        try {
          const value = JSON.parse(raw);
          if (Array.isArray(value)) {
            found.push({ start, end: i + 1, value });
          }
        } catch {
          // A log line such as "[plugin]" is not JSON; try the next "[".
        }
        break;
      }
    }
  }
  // An object inside the result can carry arrays of its own. They are
  // contained by the outer array and are not separate answers.
  return found.filter(
    (candidate) =>
      !found.some(
        (other) =>
          other !== candidate &&
          other.start <= candidate.start &&
          other.end >= candidate.end,
      ),
  );
}

// Returns the one check-in array from stdout. Leading log lines are
// tolerated, but trailing text and more than one array are rejected: an
// incomplete or ambiguous answer must never be shown as a successful run.
export function extractCheckinArray(stdout) {
  const text = stripAnsi(stdout).replace(/^\uFEFF/, "");
  const candidates = arrayCandidates(text);
  if (candidates.length === 0) {
    throw new CheckinError(
      "bad_json",
      "magpie 的输出里没有可解析的签到结果",
      tail(text.trim(), 1200),
    );
  }
  if (candidates.length > 1) {
    throw new CheckinError(
      "ambiguous_json",
      "Magpie 的输出里有多个完整数组，无法确定哪一个是签到结果",
      tail(text.trim(), 1200),
    );
  }
  const [answer] = candidates;
  const trailing = text.slice(answer.end).trim();
  if (trailing) {
    throw new CheckinError(
      "bad_json",
      "Magpie 的签到结果之后还有无法识别的输出",
      tail(trailing, 1200),
    );
  }
  return answer.value;
}

function cleanText(value, limit = 1000) {
  if (typeof value !== "string") return "";
  return stripAnsi(value).trim().slice(0, limit);
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function vendorFor(raw) {
  const vendor = cleanText(raw.vendor, 120);
  if (vendor) return vendor;
  const by = cleanText(raw.by, 120);
  if (!by) return "WorkBuddy";
  if (by === "trae") return "Trae CN";
  if (by === "minimax") return "MiniMax Code";
  if (by === "qoder") return "Qoder";
  if (by.startsWith("plugin:")) return by.slice("plugin:".length) || "Plugin";
  return by;
}

export function normalizeAccount(raw, index = 0) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const outcome = cleanText(source.outcome, 40).toLowerCase();
  const known = OUTCOMES.has(outcome);
  const credit = finiteNumber(source.credit);
  const streak = finiteNumber(source.streak);
  const tries = finiteNumber(source.tries);
  const account = {
    index,
    vendor: vendorFor(source),
    user: cleanText(source.user, 200) || "未知账号",
    outcome: known ? outcome : "unknown",
    asked: source.asked === true,
    again: source.again === true,
    offline: source.offline === true,
  };
  if (!known) account.validOutcome = false;
  if (outcome && !known) account.rawOutcome = cleanText(outcome, 40);
  if (credit !== undefined && credit > 0) account.credit = credit;
  if (streak !== undefined && streak > 0) account.streak = Math.floor(streak);
  if (tries !== undefined && tries > 0) account.tries = Math.floor(tries);
  const message = cleanText(source.msg);
  if (message) account.message = message;
  const day = cleanText(source.day, 40);
  if (day) account.day = day;
  const at = cleanText(source.at, 80);
  if (at) account.at = at;
  const until = cleanText(source.until, 80);
  if (until) account.until = until;
  const by = cleanText(source.by, 120);
  if (by) account.by = by;
  return account;
}

export function normalizeAccounts(items) {
  const accounts = [];
  const warnings = [];
  const invalidEntries = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      const reason = `第 ${i + 1} 条签到结果不是对象`;
      warnings.push(`${reason}，结果不完整`);
      invalidEntries.push({ index: i, reason });
      continue;
    }
    accounts.push(normalizeAccount(item, i));
  }

  // The CLI result has no stable account key. A duplicate provider + user
  // pair therefore cannot be told apart safely; mark it instead of letting
  // the UI show two unrelated results as if they were verified.
  const groups = new Map();
  for (const account of accounts) {
    const key = [
      String(account.by || "").toLowerCase(),
      String(account.vendor || "").toLowerCase(),
      String(account.user || "").toLowerCase(),
    ].join("\u0000");
    const group = groups.get(key);
    if (group) group.push(account);
    else groups.set(key, [account]);
  }
  let ambiguous = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    ambiguous += group.length;
    for (const account of group) account.ambiguousIdentity = true;
    warnings.push(
      `同一供应商下出现 ${group.length} 条相同账号「${group[0].user}」的结果，无法确认对应关系`,
    );
  }
  return { accounts, warnings, invalidEntries, ambiguous };
}

export function summarize(accounts, issues = {}) {
  const invalidEntries = Math.max(0, Number(issues.invalidEntries) || 0);
  const ambiguous = Math.max(0, Number(issues.ambiguous) || 0);
  const summary = {
    total: accounts.length,
    claimed: 0,
    already: 0,
    ineligible: 0,
    inactive: 0,
    captcha: 0,
    ownApp: 0,
    failed: 0,
    unknown: 0,
    needsAttention: 0,
    credit: 0,
    claimedTodayCredit: 0,
    maxStreak: 0,
    invalidEntries,
    ambiguous,
  };
  for (const account of accounts) {
    const freshClaim = account.outcome === "claimed" && account.asked === true;
    // The CLI omits `asked` for credit it read back from earlier today, so
    // this is a "credited today" figure, not a "claimed by this run" figure.
    if (
      account.credit &&
      account.again !== true &&
      (account.outcome === "claimed" || account.outcome === "done")
    ) {
      summary.claimedTodayCredit += account.credit;
    }
    switch (account.outcome) {
      case "claimed":
        if (freshClaim) summary.claimed += 1;
        else summary.already += 1;
        if (freshClaim && account.credit) summary.credit += account.credit;
        if (account.streak) summary.maxStreak = Math.max(summary.maxStreak, account.streak);
        break;
      case "done":
        summary.already += 1;
        if (account.streak) summary.maxStreak = Math.max(summary.maxStreak, account.streak);
        break;
      case "ineligible":
        summary.ineligible += 1;
        break;
      case "inactive":
        summary.inactive += 1;
        break;
      case "captcha":
        summary.captcha += 1;
        break;
      case "own-app":
        summary.ownApp += 1;
        break;
      case "failed":
        summary.failed += 1;
        break;
      default:
        summary.unknown += 1;
        break;
    }
  }
  summary.needsAttention =
    summary.failed +
    summary.captcha +
    summary.ownApp +
    summary.unknown +
    summary.invalidEntries +
    summary.ambiguous;
  return summary;
}

function validateExecutable(exe) {
  if (!exe) {
    throw new CheckinError(
      "no_exe",
      "没有找到 MAGPIE_EXE：请从 Magpie 的插件页打开本插件，或先运行 Magpie",
    );
  }
  if (!isAbsolute(exe)) {
    throw new CheckinError("bad_exe", `MAGPIE_EXE 不是绝对路径：${exe}`);
  }
  if (!existsSync(exe)) {
    throw new CheckinError("exe_not_found", `找不到 Magpie 可执行文件：${exe}`);
  }
  try {
    if (!statSync(exe).isFile()) {
      throw new CheckinError("exe_not_found", `MAGPIE_EXE 不是文件：${exe}`);
    }
  } catch (error) {
    if (error instanceof CheckinError) throw error;
    throw new CheckinError("exe_not_found", `无法读取 MAGPIE_EXE：${exe}`, error?.message || "");
  }
}

// taskkill with a fixed PID is the only way to take a Windows process tree
// down without a shell. It is best-effort: child.kill is always called too.
function killTree(child, spawnFn) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      const killer = spawnFn(
        "taskkill.exe",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore" },
      );
      killer?.on?.("error", () => {});
    }
  } catch {
    // The direct kill below is still worth trying.
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // The process may have already ended.
  }
}

export async function runCheckin(options = {}) {
  const exe = options.exe ?? process.env.MAGPIE_EXE;
  validateExecutable(exe);
  const spawnFn = options.spawn || nodeSpawn;
  const args = Array.isArray(options.args) ? options.args.map(String) : CHECKIN_ARGS;
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const maxOutput =
    Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0
      ? Math.floor(options.maxOutputBytes)
      : MAX_OUTPUT_BYTES;
  const started = Date.now();

  let child;
  try {
    child = spawnFn(exe, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NO_COLOR: "1",
        CLICOLOR: "0",
        TERM: "dumb",
        ...options.env,
      },
    });
  } catch (error) {
    throw new CheckinError(
      "spawn_failed",
      `无法启动 Magpie：${error?.message || error}`,
      String(error?.stack || ""),
    );
  }

  let stdout = "";
  let stderr = "";
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timedOut = false;
  let settled = false;
  let exitCode = null;
  let signal = null;
  let forceTimer = null;

  const append = (current, chunk, limit) => {
    const next = current + chunk;
    if (next.length <= limit) return [next, false];
    return [next.slice(-limit), true];
  };

  child.stdout?.setEncoding?.("utf8");
  child.stderr?.setEncoding?.("utf8");
  child.stdout?.on?.("data", (chunk) => {
    const [next, cut] = append(stdout, String(chunk), maxOutput);
    stdout = next;
    stdoutTruncated ||= cut;
  });
  child.stderr?.on?.("data", (chunk) => {
    const [next, cut] = append(stderr, String(chunk), maxOutput);
    stderr = next;
    stderrTruncated ||= cut;
  });

  let timer = null;

  const resolveResult = () => {
    const durationMs = Date.now() - started;
    const base = {
      exitCode,
      signal,
      timedOut,
      durationMs,
      stdoutTruncated,
      stderrTruncated,
      stderrTail: tail(stripAnsi(stderr).trim(), 1200),
    };
    if (stdoutTruncated) {
      throw new CheckinError(
        "incomplete_output",
        "Magpie 的输出超过安全上限，不能确认签到结果完整",
        base.stderrTail || tail(stripAnsi(stdout).trim(), 1200),
      );
    }
    let items;
    try {
      items = extractCheckinArray(stdout);
    } catch (error) {
      if (timedOut) {
        throw new CheckinError(
          "timeout",
          `签到在 ${Math.round(timeoutMs / 1000)} 秒内没有完成`,
          base.stderrTail || tail(stripAnsi(stdout).trim(), 1200),
        );
      }
      if (error instanceof CheckinError) {
        const detail = [error.detail, base.stderrTail].filter(Boolean).join("\n");
        throw new CheckinError(error.code, error.message, detail);
      }
      throw error;
    }
    const { accounts, warnings, invalidEntries, ambiguous } =
      normalizeAccounts(items);
    const summary = summarize(accounts, {
      invalidEntries: invalidEntries.length,
      ambiguous,
    });
    const completeResult =
      invalidEntries.length === 0 &&
      ambiguous === 0 &&
      accounts.every((account) => account.validOutcome !== false);
    const commandOk = Number.isInteger(exitCode) && exitCode === 0;
    const noAccounts = accounts.length === 0;
    const ok =
      commandOk &&
      !timedOut &&
      !signal &&
      completeResult &&
      summary.needsAttention === 0 &&
      !noAccounts;
    let error;
    if (!ok) {
      let code = "partial";
      let message = "部分账号没有签到成功";
      if (timedOut) {
        code = "timeout";
        message = `签到在 ${Math.round(timeoutMs / 1000)} 秒内没有完成`;
      } else if (signal) {
        code = "interrupted";
        message = "签到进程被中断，结果可能不完整";
      } else if (!Number.isInteger(exitCode)) {
        code = "no_exit";
        message = "签到进程没有返回退出码，结果不能确认";
      } else if (exitCode > 1) {
        code = "exit";
        message = `Magpie 签到命令异常退出（退出码 ${exitCode}）`;
      } else if (!completeResult) {
        code = "incomplete_result";
        message = "Magpie 返回了无法完整核对的账号结果";
      } else if (noAccounts) {
        // An empty array with exit 0 is not success: the user may have
        // signed out, removed every check-in account, or switched every
        // check-in off. Saying "done" here is the false success this
        // plugin must never show.
        code = exitCode === 0 ? "no_accounts" : "failed";
        message =
          exitCode === 0
            ? "没有找到可签到的账号：请先在 Magpie 里登录支持签到的供应商，并确认该账号的签到开关已打开"
            : "Magpie 的签到命令失败，没有返回任何账号";
      } else if (exitCode === 1) {
        code = "partial";
        message = "部分账号没有签到成功（Magpie 退出码 1）";
      } else if (summary.needsAttention > 0) {
        code = "attention";
        message = "有账号需要处理，本次运行不能判定为全部完成";
      }
      error = {
        code,
        message,
        detail: [
          base.stderrTail,
          warnings.join("\n"),
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, 1600),
      };
    }
    return {
      ...base,
      ok,
      commandOk,
      completeResult,
      partial: !ok && accounts.length > 0,
      accounts,
      summary,
      warnings,
      invalidEntries,
      error,
      outputBytes: Buffer.byteLength(stdout, "utf8"),
    };
  };

  return await new Promise((resolve, reject) => {
    const finish = (code, endSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      exitCode = Number.isInteger(code) ? code : null;
      signal = endSignal || null;
      try {
        resolve(resolveResult());
      } catch (error) {
        reject(error);
      }
    };
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      reject(
        new CheckinError(
          "spawn_failed",
          `无法运行 Magpie：${error?.message || error}`,
          String(error?.stack || ""),
        ),
      );
    });
    child.once("close", (code, endSignal) => finish(code, endSignal));
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child, spawnFn);
      // A wedged process must not keep the request open forever.
      forceTimer = setTimeout(() => finish(null, "SIGKILL"), 5000);
      forceTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    // A fake spawn in tests may have already closed before listeners attach.
    if (child.exitCode !== undefined && child.exitCode !== null) {
      queueMicrotask(() => child.emit?.("close", child.exitCode, null));
    }
  });
}
