import { startPortalSession } from "./browser.mjs";

const PORTAL = "https://www.tokenplus.cn";
const KEY_PAGE = `${PORTAL}/workspace/keys`;
const RECHARGE = `${PORTAL}/account/recharge`;
const SESSION = "/portal/api/v1/auth/session";
const PLAN = "按量付费";
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function accountUrl(accountId, suffix) {
  if (typeof accountId !== "string" || !UUID.test(accountId)) return null;
  return `${PORTAL}/portal/api/v1/accounts/${accountId}${suffix}`;
}

function fundUrl(accountId) {
  return accountUrl(accountId, "/fund");
}

function vouchersUrl(accountId, page) {
  return accountUrl(accountId, `/vouchers?page=${page}&page_size=100`);
}

function decimal(value) {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function money(value, currency) {
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency }).format(value);
}

async function portalData(url, cookie, signal, label) {
  const timeout = AbortSignal.timeout(8_000);
  const response = await fetch(url, {
    method: "GET",
    headers: { accept: "application/json", cookie },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw new Error("余额登录已过期，请重新选择浏览器登录");
    if (response.status === 403) throw new Error("当前 TokenPlus 网页账户没有查看余额的权限");
    throw new Error(`TokenPlus ${label}查询失败（HTTP ${response.status}）`);
  }
  const result = await response.json().catch(() => null);
  return result?.data;
}

// 现金余额、代金券预留与累计充值都来自同一个资金接口，币种和账户由它确定。
async function readFund(accountId, cookie, signal) {
  const url = fundUrl(accountId);
  if (!url || typeof cookie !== "string" || !cookie || /[\r\n]/.test(cookie)) {
    throw new Error("余额登录信息无效，请重新选择浏览器登录");
  }
  const data = await portalData(url, cookie, signal, "余额");
  const currency = data?.currency_code;
  const balance = decimal(data?.balance_amount);
  if (data?.account_id !== accountId || balance === null ||
      typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("TokenPlus 余额响应格式不匹配");
  }
  return {
    currency,
    // balance_amount 是当前可用总额（含代金券），cash_balance_amount 是其中现金部分。
    balance,
    cash: decimal(data?.cash_balance_amount) ?? balance,
    recharged: decimal(data?.recharge_summary?.total_amount) ?? 0,
  };
}

// 代金券只用于还原“有效额度 / 总额度”，读取失败时退化为只显示余额。
async function readVouchers(accountId, cookie, signal) {
  if (!accountId || !UUID.test(accountId)) return null;
  try {
    let face = 0;
    let remaining = 0;
    let redeemed = 0;
    const seen = [];
    for (let page = 1; page <= 10; page += 1) {
      const data = await portalData(vouchersUrl(accountId, page), cookie, signal, "代金券");
      const items = Array.isArray(data?.items) ? data.items : null;
      if (!items) return null;
      seen.push(...items);
      const total = Number(data?.total);
      if (items.length === 0 || !Number.isFinite(total) || seen.length >= total) break;
    }
    for (const item of seen) {
      // 作废、退回的券不再计入总额度；过期券的面额曾经可用，但剩余部分已不能使用。
      if (item?.reclaimed_at || item?.status === "void") continue;
      const expired = item?.status === "expired";
      face += decimal(item?.face_amount) ?? 0;
      redeemed += decimal(item?.redeemed_amount) ?? 0;
      if (!expired) remaining += decimal(item?.remaining_amount) ?? 0;
    }
    return { face, remaining, redeemed };
  } catch (error) {
    signal?.throwIfAborted();
    return null;
  }
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function quotaOf(fund, vouchers) {
  const { currency } = fund;
  const format = (value) => money(value, currency);
  const cash = fund.cash;
  const voucherRemaining = Math.max(0, vouchers?.remaining ?? 0);
  // 有效额度：现金与可用代金券之和。资金接口已把代金券并入 balance_amount，
  // 取两者较大值可同时兼容只报现金余额的响应；欠费时保留负余额。
  const effective = fund.balance > 0
    ? Math.max(fund.balance, Math.max(0, cash) + voucherRemaining)
    : fund.balance;
  // 已消费：累计充值中已不在现金部分的金额，加上代金券已核销的金额。
  const spent = Math.max(0, fund.recharged - cash) + Math.max(0, vouchers?.redeemed ?? 0);
  const limit = effective + spent;

  const windows = [];
  if (effective > 0 && limit > 0) {
    const used = round((spent / limit) * 100, 1);
    const remaining = round(100 - used, 1);
    windows.push({
      name: "额度",
      used,
      remaining,
      amount: round(spent, 2),
      limit: round(limit, 2),
      unit: currency.toLowerCase(),
      display: `${format(effective)} / ${format(limit)} · 剩余 ${remaining.toFixed(1)}%`,
    });
  }
  windows.push({ name: "现金余额", display: format(cash), aside: true });
  if (vouchers && vouchers.face > 0) {
    windows.push({
      name: "代金券",
      display: voucherRemaining > 0
        ? `${format(voucherRemaining)} / ${format(vouchers.face)}`
        : `${format(0)} / ${format(vouchers.face)}（已用完）`,
      aside: true,
    });
  }
  return { balance: format(effective), windows };
}

export function balanceSignIn(openBrowser = startPortalSession) {
  return {
    type: "oauth",
    label: "TokenPlus 项目 API Key（可选余额）",
    prompts: [
      {
        type: "secret",
        key: "projectKey",
        message: `在 ${KEY_PAGE} 点「添加」，名称填 magpie，再粘贴生成的项目 API Key`,
        placeholder: "sk-…",
        validate: (value) => typeof value === "string" && value.trim() ? undefined : "请输入项目 API Key",
      },
      {
        type: "select",
        key: "balance",
        message: "第二步（可跳过）：登录网页读余额？仅用于显示余额，对话始终使用项目 Key",
        options: [
          { label: "打开浏览器登录（显示余额）", value: "browser" },
          { label: "跳过，不查询余额", value: "skip" },
        ],
      },
    ],
    async authorize(inputs = {}, { signal } = {}) {
      const apiKey = typeof inputs.projectKey === "string" ? inputs.projectKey.trim() : "";
      if (!apiKey) return { type: "failed", error: "请输入项目 API Key" };
      // 跳过余额时只保存项目 Key，不打开浏览器；之后仍可重新登录补上余额。
      if (inputs.balance !== "browser") return { type: "success", key: apiKey };
      const session = await openBrowser({ page: RECHARGE, sessionPath: SESSION, fundUrl, signal });
      return {
        opened: true,
        url: "",
        method: "auto",
        instructions: "请在已打开的独立浏览器窗口登录 TokenPlus。浏览器登录只用于读取当前账户余额，可关闭窗口取消。",
        async callback(_code, { signal } = {}) {
          const { accountId, cookie } = await session.finish(signal);
          await readFund(accountId, cookie, signal);
          // 网页会话与项目密钥独立保存，网页退出或过期不会停用对话账户。
          return { type: "success", access: cookie, refresh: "", expires: 0, apiKey, balanceAccountId: accountId };
        },
      };
    },
  };
}

export async function usage(getAuth, _provider, { signal } = {}) {
  const auth = await getAuth();
  if (auth?.type !== "oauth" || !auth.balanceAccountId) return { plan: PLAN };
  try {
    const fund = await readFund(auth.balanceAccountId, auth.access, signal);
    const vouchers = await readVouchers(auth.balanceAccountId, auth.access, signal);
    return { plan: PLAN, ...quotaOf(fund, vouchers) };
  } catch (error) {
    signal?.throwIfAborted();
    return { plan: PLAN, signIn: "kept", error: error?.message ?? "TokenPlus 余额查询失败" };
  }
}
