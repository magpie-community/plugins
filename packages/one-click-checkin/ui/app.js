(() => {
  const token = document.querySelector('meta[name="checkin-token"]')?.content || "";
  const version = document.querySelector('meta[name="checkin-version"]')?.content || "";
  const zh = String(document.documentElement.lang || "").toLowerCase().startsWith("zh");
  const locale = zh ? "zh-CN" : "en-GB";
  const SECOND = 1000;
  const POLL_MS = 2000;
  const MAX_POLLS = 100;

  const T = zh
    ? {
        title: "一键签到",
        tagline: "每天一次，检查所有能签到的账号",
        notRun: "尚未运行",
        eyebrow: "每日免费积分",
        heroTitle: "一次点击，领取今日免费积分",
        heroText:
          "依次检查所有已登录、且供应商提供签到入口的账号。不会重复领取，也不会绕过验证码。",
        firstHint: "只在本机运行",
        button: "一键签到",
        buttonRunning: "正在签到…",
        buttonAgain: "再检查一次",
        buttonQueued: "已排队，等待当前检查完成",
        checking: "正在逐个账号检查，请稍候…",
        close: "关闭",
        statCredit: "本次领取",
        creditUnit: "积分 / 额度",
        statClaimed: "新签到",
        statAlready: "今日已签",
        statAttention: "需要处理",
        accountUnit: "个账号",
        todayTotalLabel: "本次查询已确认到账",
        todayUnitNote: "各供应商的积分或额度单位不同，这里只按返回值做数值汇总。",
        summaryKicker: "本次结果",
        summaryKickerLast: "上次结果",
        summaryDone: "本次检查完成，没有失败账号",
        summaryPartial: "本次结果不完整，或部分账号需要你处理",
        summaryLast: "上次运行结果（点击可重新检查）",
        summaryIncomplete: "本次运行没有完整完成",
        summaryEmpty: "没有发现可签到的账号",
        summaryLine: (summary, duration) =>
          `命令返回 ${summary.total} 个账号 · 用时 ${duration}`,
        summaryLineEmpty: "Magpie 本次命令没有返回可签到的账号。",
        emptyTitle: "没有可签到的账号",
        emptyText:
          "请先在 Magpie 的供应商页登录支持签到的账号（WorkBuddy、Trae CN、MiniMax Code、Qoder，或带 auth.checkin 的插件），并在设置里确认这个账号的签到开关是打开的。没有签到入口的供应商不会出现在这里。",
        notesTitle: "它是怎么工作的",
        note1: "只处理已登录、且供应商提供每日签到入口的账号；每个账号每天只领一次。",
        note2: "验证码和“必须在官方客户端签到”的限制不会被绕过，会明确标成需要处理。",
        note3: "失败不会自动反复重试，避免触发供应商限流；确认网络或客户端后再点一次。",
        note4: "只在本机运行 Magpie 官方的 accounts checkin 命令，不读取、保存或上传登录凭据。",
        diagnostics: "诊断信息",
        footerLocal: "仅在本机运行 · 127.0.0.1",
        footerAgent: "调用 Magpie 官方签到命令",
        groups: {
          fresh: "本次新领取",
          attention: "需要你处理",
          done: "今日已签到",
          unavailable: "暂时不可参与",
          other: "其他结果",
        },
        outcomes: {
          claimed: "已领取",
          done: "今日已签到",
          ineligible: "不符合条件",
          inactive: "当前无活动",
          captcha: "需要验证码",
          ownApp: "需在官方客户端",
          failed: "失败",
          unknown: "未知",
        },
        creditDetail: (credit) => `本次 +${credit} 积分`,
        claimedTodayDetail: (credit) => `今天已领取${credit ? ` +${credit} 积分` : ""}`,
        alreadyDetail: "今天已经签过",
        ineligibleDetail: "这个账号不能参加当前签到活动",
        inactiveDetail: "当前没有可用的签到活动",
        captchaDetail: "供应商要求验证码；请在供应商自己的应用里完成签到",
        ownAppDetail: "供应商只允许在自家 App 内签到",
        failedDetail: "没有成功，确认网络或客户端后再试",
        unknownDetail: "Magpie 返回了尚未识别的结果",
        streak: (days) => `连续 ${days} 天`,
        againNote: "供应商可能尚未跨日，稍后会再确认",
        offlineNote: "网络没有到达供应商",
        partialTitle: (count) => `${count} 个账号需要处理`,
        partialText:
          "验证码、官方客户端限制、网络失败、无法识别的返回或命令异常都不会显示成成功。处理完成后可以再点一次；已经领过的账号不会重复领取。",
        queuedTitle: "已排队一次新的检查",
        queuedText:
          "当前检查结束后，会按当时的供应商和账号重新运行一次；不会复用上一轮结果。",
        timeoutTitle: "签到没有在预期时间内完成",
        timeoutText:
          "结果可能不完整。已经返回的账号列在下面；稍后可以再检查一次。",
        lastRun: (time) => `上次 · ${time}`,
        failedRun: (time) => `上次尝试失败 · ${time}`,
        errorTitle: "无法完成签到",
        errorBadToken: "插件页已经过期，请关闭并重新打开“一键签到”页面。",
        errorNetwork: "无法连接本地签到服务，请确认 Magpie 仍在运行。",
        errorAbort: "请求等待超时，请稍后重试。",
        errorHttp: "本地签到服务返回了错误。",
        errors: {
          no_exe: "没有找到 Magpie 可执行文件（MAGPIE_EXE）。请从 Magpie 的插件页打开本插件。",
          exe_not_found: "找不到 MAGPIE_EXE 指向的文件，请重启 Magpie 后再试。",
          bad_exe: "MAGPIE_EXE 不是有效的绝对路径，请重启 Magpie。",
          timeout: "签到命令超时。",
          bad_json: "Magpie 的签到命令没有返回可解析的结果。",
          ambiguous_json: "Magpie 返回了多个数组，插件无法确认哪一个是签到结果。",
          incomplete_output: "Magpie 的输出被截断，插件无法确认结果完整。",
          interrupted: "签到进程被中断，结果可能不完整。",
          no_exit: "签到进程没有返回退出码，结果不能确认。",
          exit: "Magpie 签到命令异常退出。",
          partial: "部分账号没有签到成功，结果已按实际返回展示。",
          incomplete_result: "Magpie 返回了无法完整核对的账号结果。",
          attention: "有账号需要处理，本次运行不能判定为全部完成。",
          spawn_failed: "无法启动 Magpie 的签到命令。",
          internal: "插件内部发生错误。",
          network: "无法连接本地签到服务，请确认 Magpie 仍在运行。",
          bad_token: "插件页令牌已失效，请重新打开本页。",
        },
        seconds: (value) => `${value}s`,
      }
    : {
        title: "One-click check-in",
        tagline: "One pass over every account that can check in",
        notRun: "Not run yet",
        eyebrow: "Daily free credits",
        heroTitle: "One click to check and claim today's credits",
        heroText:
          "Checks every signed-in account whose provider offers a daily check-in. It never claims twice and never bypasses a captcha.",
        firstHint: "Runs locally",
        button: "Check in all",
        buttonRunning: "Checking in…",
        buttonAgain: "Check again",
        buttonQueued: "Queued; waiting for the current run",
        checking: "Checking each account. This can take a moment…",
        close: "Close",
        statCredit: "Claimed now",
        creditUnit: "credits / quota",
        statClaimed: "New check-ins",
        statAlready: "Already done",
        statAttention: "Needs action",
        accountUnit: "accounts",
        todayTotalLabel: "Confirmed by this run",
        todayUnitNote:
          "Providers use different credit or quota units; this is a numeric summary of their returned values only.",
        summaryKicker: "This run",
        summaryKickerLast: "Last run",
        summaryDone: "This run completed with no failed accounts",
        summaryPartial: "This result is incomplete, or accounts need your action",
        summaryLast: "Last run's result (click to check again)",
        summaryIncomplete: "This run did not complete cleanly",
        summaryEmpty: "No check-in was available",
        summaryLine: (summary, duration) =>
          `${summary.total} accounts returned · ${duration}`,
        summaryLineEmpty: "Magpie returned no account with a check-in this time.",
        emptyTitle: "Nothing to check in",
        emptyText:
          "Sign in on Magpie's Providers page to an account that offers a daily check-in (WorkBuddy, Trae CN, MiniMax Code, Qoder, or a plugin with auth.checkin), and make sure that account's check-in switch is on in Settings. Providers without a check-in entry do not appear here.",
        notesTitle: "How it works",
        note1:
          "Only signed-in accounts whose provider offers a daily check-in are touched; each account claims at most once a day.",
        note2:
          "Captchas and accounts that must check in inside the vendor's own app are never bypassed; they are marked as needing action.",
        note3:
          "Failures are not retried in a loop, so vendors are not rate-limited. Try again after fixing the network or opening the vendor app.",
        note4:
          "Runs Magpie's official accounts checkin command locally. It never reads, stores, or uploads your sign-in credentials.",
        diagnostics: "Diagnostics",
        footerLocal: "Local only · 127.0.0.1",
        footerAgent: "Runs Magpie's official check-in command",
        groups: {
          fresh: "Claimed this run",
          attention: "Needs your action",
          done: "Already checked in",
          unavailable: "Not available",
          other: "Other results",
        },
        outcomes: {
          claimed: "Claimed",
          done: "Already done",
          ineligible: "Ineligible",
          inactive: "No campaign",
          captcha: "Captcha",
          ownApp: "Use vendor app",
          failed: "Failed",
          unknown: "Unknown",
        },
        creditDetail: (credit) => `+${credit} credits this run`,
        claimedTodayDetail: (credit) => `Claimed today${credit ? ` +${credit}` : ""}`,
        alreadyDetail: "Already checked in today",
        ineligibleDetail: "This account cannot join the current check-in",
        inactiveDetail: "There is no active check-in right now",
        captchaDetail: "The vendor asks for a captcha; finish it in the vendor's own app",
        ownAppDetail: "This vendor only gives check-in credits inside its own app",
        failedDetail: "Not completed; check the network or vendor app and try again",
        unknownDetail: "Magpie returned a result this page does not recognise",
        streak: (days) => `${days}-day streak`,
        againNote: "The vendor's day may not have turned yet; Magpie will ask again later",
        offlineNote: "The network did not reach the vendor",
        partialTitle: (count) => `${count} account${count === 1 ? "" : "s"} need action`,
        partialText:
          "Captchas, vendor-app limits, network failures, unrecognised output, and command failures are never shown as success. After fixing them, click again; accounts already claimed today will not be claimed twice.",
        queuedTitle: "A fresh run is queued",
        queuedText:
          "When the current run ends, the plugin runs again against the providers and accounts present then. It never reuses the previous snapshot.",
        timeoutTitle: "The check-in did not finish in time",
        timeoutText:
          "The result may be incomplete. Accounts that did return are listed below; try again later.",
        lastRun: (time) => `Last run · ${time}`,
        failedRun: (time) => `Last attempt failed · ${time}`,
        errorTitle: "Check-in could not finish",
        errorBadToken: "This plugin page is out of date. Close and reopen One-click check-in.",
        errorNetwork: "Cannot reach the local check-in service. Make sure Magpie is running.",
        errorAbort: "The request timed out. Please try again.",
        errorHttp: "The local check-in service returned an error.",
        errors: {
          no_exe: "MAGPIE_EXE is missing. Open this plugin from Magpie's plugin page.",
          exe_not_found: "The file MAGPIE_EXE points to is missing. Restart Magpie.",
          bad_exe: "MAGPIE_EXE is not an absolute path. Restart Magpie.",
          timeout: "The check-in command timed out.",
          bad_json: "Magpie's check-in command did not return a parseable result.",
          ambiguous_json: "Magpie returned more than one array, so the result is ambiguous.",
          incomplete_output: "Magpie's output was truncated, so completeness cannot be confirmed.",
          interrupted: "The check-in process was interrupted; the result may be incomplete.",
          no_exit: "The check-in process returned no exit code, so the result cannot be confirmed.",
          exit: "Magpie's check-in command exited abnormally.",
          partial: "Some accounts were not checked in; the actual returned result is shown.",
          incomplete_result: "Magpie returned account results that cannot be fully verified.",
          attention: "Some accounts need action; this run cannot be treated as complete.",
          spawn_failed: "Magpie's check-in command could not be started.",
          internal: "The plugin hit an internal error.",
          network: "Cannot reach the local check-in service. Make sure Magpie is running.",
          bad_token: "This plugin page's token is no longer valid. Reopen the page.",
        },
        seconds: (value) => `${value}s`,
      };

  const state = {
    ready: false,
    running: false,
    queued: false,
    autoPending: false,
    autoAfter: false,
    last: null,
    pollTimer: null,
    polls: 0,
    pollFailures: 0,
  };

  const $ = (selector) => document.querySelector(selector);

  function setText(selector, text) {
    const node = $(selector);
    if (node) node.textContent = text;
  }

  function formatNumber(value) {
    const number = Number(value) || 0;
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits: Number.isInteger(number) ? 0 : 2,
    }).format(number);
  }

  function formatDuration(ms) {
    const value = Math.max(0, Number(ms) || 0);
    if (value < 1000) return zh ? `${(value / 1000).toFixed(1)} 秒` : `${(value / 1000).toFixed(1)}s`;
    const seconds = value / 1000;
    return zh ? `${seconds.toFixed(1)} 秒` : `${seconds.toFixed(1)}s`;
  }

  function isCreditEcho(account) {
    const credit = Number(account?.credit);
    if (!(credit > 0) || typeof account.message !== "string") return false;
    const message = account.message.replace(/\s+/g, " ").trim();
    const numbers =
      message.match(/[+-]?(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?/g) || [];
    if (!numbers.some((raw) => Number(raw.replace(/[,，]/g, "")) === credit)) {
      return false;
    }
    const remainder = message
      .replace(/积分|credit(s)?|point(s)?/gi, "")
      .replace(/[+\-.,，\s]/g, "");
    return remainder === "";
  }

  function formatTime(value) {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }

  function applyStaticText() {
    document.documentElement.lang = zh ? "zh-CN" : "en";
    document.title = T.title;
    for (const node of document.querySelectorAll("[data-i18n]")) {
      const key = node.dataset.i18n;
      if (key && typeof T[key] === "string") node.textContent = T[key];
    }
    setText("#version", version && version !== "0" ? `v${version}` : "");
  }

  function setService(ok) {
    $("#service-dot")?.classList.toggle("bad", !ok);
  }

  function setButton() {
    const button = $("#checkin");
    const label = $("#checkin-label");
    const glyph = button?.querySelector(".btn-glyph");
    if (!button || !label) return;
    if (!state.ready) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      label.textContent = T.button;
      if (glyph) glyph.textContent = "✓";
      return;
    }
    button.classList.toggle("loading", state.running);
    if (state.running) {
      button.disabled = true;
      label.textContent = state.queued ? T.buttonQueued : T.buttonRunning;
      if (glyph) glyph.textContent = "↻";
      button.setAttribute("aria-busy", "true");
      return;
    }
    button.removeAttribute("aria-busy");
    button.disabled = false;
    label.textContent = state.last ? T.buttonAgain : T.button;
    if (glyph) glyph.textContent = "✓";
  }

  function showNotice(kind, title, text) {
    const notice = $("#notice");
    if (!notice) return;
    notice.hidden = false;
    notice.classList.toggle("warn", kind === "warn");
    setText("#notice-title", title);
    setText("#notice-text", text);
  }

  function hideNotice() {
    const notice = $("#notice");
    if (notice) notice.hidden = true;
  }

  function setDiagnostics(lines) {
    const details = $("#diagnostics");
    const pre = $("#diagnostics-text");
    if (!details || !pre) return;
    const text = lines.filter(Boolean).join("\n\n").trim();
    details.hidden = !text;
    pre.textContent = text;
  }

  function errorMessage(error) {
    const code = error?.code || "internal";
    return T.errors[code] || error?.message || T.errorHttp;
  }

  function showError(error, result) {
    const code = error?.code || "internal";
    const text = errorMessage(error);
    showNotice("error", T.errorTitle, text || T.errorHttp);
    setService(false);
    const summary = $("#summary");
    if (summary && !summary.hidden) setText("#summary-kicker", T.summaryKickerLast);
    if (result?.finishedAt) {
      setText("#last-run", T.failedRun(formatTime(result.finishedAt)));
    }
    const diagnostics = [];
    if (error?.detail) diagnostics.push(error.detail);
    if (result?.stderrTail) diagnostics.push(result.stderrTail);
    if (result?.warnings?.length) diagnostics.push(result.warnings.join("\n"));
    setDiagnostics(diagnostics);
    setButton();
  }

  let reloadScheduled = false;

  function expirePage(message) {
    state.ready = false;
    state.running = false;
    stopPolling();
    showNotice("error", T.errorTitle, message || T.errorBadToken);
    setService(false);
    setButton();
    if (reloadScheduled) return;
    reloadScheduled = true;
    setTimeout(() => location.reload(), 900);
  }

  function accountHue(vendor) {
    let hash = 0;
    for (const char of String(vendor || "")) {
      hash = (hash * 31 + char.codePointAt(0)) % 360;
    }
    return hash;
  }

  function outcomeChip(account) {
    switch (account.outcome) {
      case "claimed":
        return ["success", T.outcomes.claimed];
      case "done":
        return ["done", T.outcomes.done];
      case "captcha":
        return ["warn", T.outcomes.captcha];
      case "own-app":
        return ["warn", T.outcomes.ownApp];
      case "failed":
        return ["error", T.outcomes.failed];
      case "unknown":
        return ["error", T.outcomes.unknown];
      case "inactive":
        return ["muted", T.outcomes.inactive];
      case "ineligible":
        return ["muted", T.outcomes.ineligible];
      default:
        return ["muted", T.outcomes.unknown];
    }
  }

  function detailFor(account) {
    const parts = [];
    const credit = account.credit ? formatNumber(account.credit) : "";
    switch (account.outcome) {
      case "claimed":
        parts.push(
          account.asked !== true
            ? T.claimedTodayDetail(credit)
            : credit
              ? T.creditDetail(credit)
              : T.outcomes.claimed,
        );
        break;
      case "done":
        parts.push(T.alreadyDetail);
        break;
      case "captcha":
        parts.push(T.captchaDetail);
        break;
      case "own-app":
        parts.push(T.ownAppDetail);
        break;
      case "failed":
        parts.push(T.failedDetail);
        break;
      case "inactive":
        parts.push(T.inactiveDetail);
        break;
      case "ineligible":
        parts.push(T.ineligibleDetail);
        break;
      default:
        parts.push(T.unknownDetail);
        break;
    }
    if (
      account.message &&
      !isCreditEcho(account) &&
      !parts.includes(account.message)
    ) {
      parts.push(account.message);
    }
    if (account.again) parts.push(T.againNote);
    if (account.offline) parts.push(T.offlineNote);
    if (account.rawOutcome) parts.push(`(${account.rawOutcome})`);
    return parts.join(" · ");
  }

  function fillAccount(node, account) {
    const avatar = node.querySelector(".avatar");
    const vendor = node.querySelector(".vendor");
    const user = node.querySelector(".user");
    const chip = node.querySelector(".chip");
    const message = node.querySelector(".message");
    const credit = node.querySelector(".credit");
    const streak = node.querySelector(".streak");

    const first = Array.from(String(account.vendor || "?"))[0] || "?";
    if (avatar) {
      avatar.textContent = first.toUpperCase();
      avatar.style.setProperty("--h", String(accountHue(account.vendor)));
    }
    if (vendor) vendor.textContent = account.vendor || "—";
    if (user) user.textContent = account.user || "—";
    const [kind, label] = outcomeChip(account);
    if (chip) {
      chip.className = `chip ${kind}`;
      chip.textContent = label;
    }
    if (message) message.textContent = detailFor(account);
    if (credit) {
      credit.textContent =
        account.credit && account.again !== true
          ? `+${formatNumber(account.credit)}`
          : "";
    }
    if (streak) {
      streak.textContent = account.streak ? T.streak(account.streak) : "";
    }
  }

  function groupFor(account) {
    if (account.outcome === "claimed") {
      return account.asked === true ? "fresh" : "done";
    }
    if (["failed", "captcha", "own-app", "unknown"].includes(account.outcome)) {
      return "attention";
    }
    if (account.outcome === "done") return "done";
    if (["inactive", "ineligible"].includes(account.outcome)) return "unavailable";
    return "other";
  }

  function renderTodayGains(accounts, summary) {
    const box = $("#today-gains");
    const total = $("#today-total");
    const list = $("#vendor-gains");
    if (!box || !total || !list) return;

    const gains = new Map();
    for (const account of accounts) {
      if (
        !["claimed", "done"].includes(account.outcome) ||
        account.again === true ||
        !(Number(account.credit) > 0)
      ) {
        continue;
      }
      const vendor = account.vendor || "—";
      gains.set(vendor, (gains.get(vendor) || 0) + Number(account.credit));
    }

    list.replaceChildren();
    const todayCredit = Number(summary.claimedTodayCredit) || 0;
    box.hidden = !(todayCredit > 0);
    if (!todayCredit) return;

    total.textContent = `+${formatNumber(todayCredit)}`;
    const rows = Array.from(gains.entries()).sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    );
    for (const [vendor, credit] of rows) {
      const chip = document.createElement("span");
      chip.className = "vendor-gain";
      const name = document.createElement("span");
      name.textContent = vendor;
      const value = document.createElement("strong");
      value.textContent = `+${formatNumber(credit)}`;
      chip.append(name, value);
      list.append(chip);
    }
  }

  function renderAccounts(accounts) {
    const container = $("#groups");
    const groupTemplate = $("#group-template");
    const accountTemplate = $("#account-template");
    if (!container || !groupTemplate || !accountTemplate) return;
    container.replaceChildren();
    const order = ["fresh", "attention", "done", "unavailable", "other"];
    const buckets = new Map(order.map((key) => [key, []]));
    for (const account of accounts) {
      const key = groupFor(account);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(account);
    }
    for (const key of order) {
      const items = buckets.get(key) || [];
      if (!items.length) continue;
      const group = groupTemplate.content.cloneNode(true);
      const title = group.querySelector(".group-title");
      const count = group.querySelector(".group-count");
      const list = group.querySelector(".group-list");
      if (title) title.textContent = T.groups[key] || key;
      if (count) count.textContent = String(items.length);
      for (const account of items) {
        const row = accountTemplate.content.cloneNode(true);
        const node = row.querySelector(".account");
        if (node) fillAccount(node, account);
        list?.append(row);
      }
      container.append(group);
    }
  }

  function summaryTitle(summary, result, fromStatus) {
    if (!summary?.total) return T.summaryEmpty;
    if (fromStatus) return T.summaryLast;
    if (result?.ok !== true) return T.summaryIncomplete;
    if (summary.needsAttention > 0) return T.summaryPartial;
    return T.summaryDone;
  }

  function renderResult(result, options = {}) {
    if (!result) return;
    if (result.ok === false && !result.summary) {
      showError(result.error, result);
      return;
    }
    state.last = result;
    state.queued = false;
    const summary = result.summary || {
      total: 0,
      claimed: 0,
      already: 0,
      needsAttention: 0,
      credit: 0,
    };
    const duration = formatDuration(result.durationMs);

    hideNotice();
    const summaryNode = $("#summary");
    const emptyNode = $("#empty");
    const accountsNode = $("#accounts");
    if (summaryNode) summaryNode.hidden = false;
    if (emptyNode) emptyNode.hidden = summary.total > 0;
    if (accountsNode) accountsNode.hidden = summary.total === 0;

    setText("#summary-kicker", options.fromStatus ? T.summaryKickerLast : T.summaryKicker);
    setText(
      "#summary-title",
      summaryTitle(summary, result, options.fromStatus === true),
    );
    setText("#summary-time", formatTime(result.finishedAt));
    setText(
      "#stat-credit",
      summary.credit > 0 ? `+${formatNumber(summary.credit)}` : "0",
    );
    setText("#stat-claimed", formatNumber(summary.claimed || 0));
    setText("#stat-already", formatNumber(summary.already || 0));
    setText("#stat-attention", formatNumber(summary.needsAttention || 0));
    setText(
      "#summary-line",
      summary.total > 0 ? T.summaryLine(summary, duration) : T.summaryLineEmpty,
    );
    renderTodayGains(result.accounts || [], summary);
    setText("#last-run", T.lastRun(formatTime(result.finishedAt)));

    renderAccounts(result.accounts || []);
    setService(true);
    setText("#hint", T.firstHint);

    if (result.timedOut) {
      showNotice("warn", T.timeoutTitle, T.timeoutText);
    } else if (summary.total > 0 && result.ok !== true) {
      const why = result.error?.message || "";
      showNotice(
        "warn",
        summary.needsAttention > 0
          ? T.partialTitle(summary.needsAttention)
          : T.errorTitle,
        [T.partialText, why].filter(Boolean).join(" "),
      );
    } else if (summary.total > 0 && summary.needsAttention > 0) {
      showNotice(
        "warn",
        T.partialTitle(summary.needsAttention),
        T.partialText,
      );
    }

    const diagnostics = [];
    if (result.warnings?.length) diagnostics.push(result.warnings.join("\n"));
    if (result.error?.detail) diagnostics.push(result.error.detail);
    else if (result.ok !== true && result.error?.message) {
      diagnostics.push(result.error.message);
    }
    if (result.stderrTail) diagnostics.push(result.stderrTail);
    setDiagnostics(diagnostics);
    setButton();
  }

  function offlineError(message) {
    return {
      ok: false,
      error: { code: "network", message: message || T.errorNetwork },
      finishedAt: new Date().toISOString(),
    };
  }

  async function fetchStatus() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch("./api/status", {
        headers: { "x-checkin-token": token },
        cache: "no-store",
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) {
        const error = body?.error || { code: "internal", message: T.errorHttp };
        throw Object.assign(new Error(error.message), error);
      }
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  async function poll() {
    if (state.pollTimer) return;
    state.polls = 0;
    state.pollFailures = 0;
    state.pollTimer = setInterval(async () => {
      state.polls += 1;
      try {
        const status = await fetchStatus();
        state.pollFailures = 0;
        if (!status.running && !status.queued) {
          stopPolling();
          state.running = false;
          state.queued = false;
          if (status.last) renderResult(status.last, { fromStatus: true });
          setButton();
          if (state.autoAfter) {
            state.autoAfter = false;
            void checkin();
          }
        } else {
          state.running = true;
          state.queued = status.queued === true;
          setButton();
        }
      } catch (error) {
        state.pollFailures += 1;
        if (error?.code === "bad_token") {
          expirePage(T.errorBadToken);
          return;
        }
        if (state.pollFailures >= 5) {
          stopPolling();
          state.running = false;
          setService(false);
          showError(offlineError().error);
        }
      }
      if (state.polls >= MAX_POLLS) {
        stopPolling();
        state.running = false;
        showNotice("warn", T.timeoutTitle, T.timeoutText);
        setButton();
      }
    }, POLL_MS);
  }

  function stopPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  function requestAutoRun() {
    if (!state.ready) {
      state.autoPending = true;
      return;
    }
    if (state.running) {
      state.autoAfter = true;
      state.queued = true;
      setButton();
      showNotice("warn", T.queuedTitle, T.queuedText);
      void poll();
      return;
    }
    void checkin();
  }

  async function checkin() {
    if (!state.ready) return;
    if (state.running) return;
    if (!token) {
      showError({ code: "bad_token", message: T.errorBadToken });
      return;
    }
    hideNotice();
    state.running = true;
    setButton();
    setText("#hint", T.checking);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 170000);
    let keepRunning = false;
    try {
      const response = await fetch("./api/checkin", {
        method: "POST",
        headers: { "x-checkin-token": token },
        cache: "no-store",
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (!body) {
        showError({ code: "internal", message: T.errorHttp });
        return;
      }
      if (body.queued) {
        keepRunning = true;
        state.running = true;
        state.queued = true;
        setButton();
        showNotice("warn", T.queuedTitle, T.queuedText);
        void poll();
        return;
      }
      if (body.error && !body.summary) {
        if (body.error.code === "bad_token") {
          expirePage(T.errorBadToken);
          return;
        }
        showError(body.error, body);
        return;
      }
      renderResult(body);
    } catch (error) {
      if (error?.name === "AbortError") {
        showError({ code: "timeout", message: T.errorAbort });
      } else {
        showError(offlineError(T.errorNetwork).error);
      }
    } finally {
      clearTimeout(timer);
      if (!keepRunning) {
        state.running = false;
        state.queued = false;
        setButton();
      }
    }
  }

  async function init() {
    const query = new URLSearchParams(location.search);
    if (query.get("autostart") === "1") {
      state.autoPending = true;
      query.delete("autostart");
      const rest = query.toString();
      history.replaceState(
        null,
        "",
        `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`,
      );
    }
    applyStaticText();
    setButton();
    $("#notice-close")?.addEventListener("click", hideNotice);
    $("#checkin")?.addEventListener("click", checkin);
    addEventListener("magpie:checkin-action", requestAutoRun);
    // An action that arrived while this page was loading: bridge.js kept
    // it for exactly this moment.
    if (window.magpiePendingCheckinAction?.()) state.autoPending = true;
    try {
      const status = await fetchStatus();
      state.ready = true;
      setService(true);
      if (status.running || status.queued) {
        state.running = true;
        state.queued = status.queued === true;
        setButton();
        setText(
          "#hint",
          state.queued ? T.buttonQueued : T.checking,
        );
        void poll();
      } else {
        if (status.last) renderResult(status.last, { fromStatus: true });
        setButton();
      }
      if (state.autoPending) {
        state.autoPending = false;
        if (state.running) state.autoAfter = true;
        else void checkin();
      }
    } catch (error) {
      setService(false);
      if (error?.code === "bad_token") {
        expirePage(T.errorBadToken);
      } else if (error?.code) {
        showError(error);
      } else {
        showError(offlineError().error);
      }
    }
  }

  init();
})();
