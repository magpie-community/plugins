/**
 * Universal view-model builder: merges local ledger.json with live Magpie
 * quota windows and supports both direct card subscriptions and multi-tier
 * billing accounts (App Store / Google Play / Direct / PayPal).
 */
import { CURRENCY_SYMBOLS, DEFAULT_RATES_TO_CNY, SUPPORTED_CURRENCIES } from "./config.mjs";
import { inferProductFromMagpieProvider } from "./store.mjs";

export function formatMoney(amount, currency = "USD") {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "";
  const cur = String(currency || "USD").toUpperCase();
  const sym = CURRENCY_SYMBOLS[cur] || "";
  const n = Number(amount);
  const formatted = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return sym ? `${sym}${formatted} ${cur}` : `${formatted} ${cur}`;
}

export function convertCurrency(amount, fromCur, toCur, ratesToCny) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return null;
  const from = String(fromCur || "USD").toUpperCase();
  const to = String(toCur || "CNY").toUpperCase();
  const n = Number(amount);
  if (from === to) return n;
  const fromRate = from === "CNY" ? 1 : ratesToCny?.[from] ?? DEFAULT_RATES_TO_CNY[from];
  const toRate = to === "CNY" ? 1 : ratesToCny?.[to] ?? DEFAULT_RATES_TO_CNY[to];
  if (!fromRate || !toRate) return null;
  return (n * fromRate) / toRate;
}

export function formatEquivalent(amount, currency = "CNY") {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "";
  const cur = String(currency || "CNY").toUpperCase();
  const sym = CURRENCY_SYMBOLS[cur] || `${cur} `;
  const n = Number(amount);
  if (["CNY", "JPY", "TRY"].includes(cur)) {
    return `${sym}${Math.round(n)}`;
  }
  const rounded = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return `${sym}${rounded}`;
}

export function daysUntilDayOfMonth(day, now = new Date()) {
  if (!day || day < 1 || day > 31) return null;
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = new Date(y, m, now.getDate());
  const clamp = (yr, mo, d) => {
    const last = new Date(yr, mo + 1, 0).getDate();
    return new Date(yr, mo, Math.min(d, last));
  };
  let target = clamp(y, m, day);
  if (target < today) target = clamp(y, m + 1, day);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function startOfLocalDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseLocalDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatLocalDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 加 months 个月，日取 day（缺省为原日期的日），超过当月天数时取月末
function addMonthsClamped(date, months, day = date.getDate()) {
  const y = date.getFullYear();
  const mo = date.getMonth() + months;
  const last = new Date(y, mo + 1, 0).getDate();
  return new Date(y, mo, Math.min(day, last));
}

const CYCLE_MONTHS = { quarterly: 3, yearly: 12 };

/**
 * 下一次续费：{ date: "YYYY-MM-DD", days } 或 null（不会续费或无法推算）。
 * - 月付（以及没写结束日期的试用）按每月 renewDay 续费；
 * - 季付、年付、周付以 nextRenewDate 为起点，没有时以最近一笔已付流水的日期加一个周期为起点，
 *   再按周期往后推到今天或之后；季付、年付写了 renewDay 时取它作为当月的续费日；
 * - 写了 nextRenewDate 的试用在那天转为付费，过期后不再推算；
 * - 一次性和按量付费没有续费。
 */
export function nextRenewal(service, transactions = [], now = new Date()) {
  const s = service;
  if (s.status !== "active" || !s.autoRenew) return null;
  const today = startOfLocalDay(now);
  const result = (d) => ({ date: formatLocalDate(d), days: Math.round((d - today) / 86400000) });
  const explicit = parseLocalDate(s.nextRenewDate);
  const cycle = s.billingCycle;

  if (cycle === "payg" || cycle === "one-time") return null;
  if (cycle === "trial" && explicit) return explicit >= today ? result(explicit) : null;
  if (cycle === "monthly" || cycle === "trial") {
    if (!s.renewDay) return null;
    const days = daysUntilDayOfMonth(s.renewDay, now);
    if (days === null) return null;
    return result(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
  }

  const months = CYCLE_MONTHS[cycle];
  if (!months && cycle !== "weekly") return null;
  // day 单独记住：月末被截短（如 31 日落到 2 月 28 日）后，下一期仍回到原来的日
  const step = (d, day) =>
    months ? addMonthsClamped(d, months, day) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7);

  let anchor;
  let day;
  if (explicit) {
    anchor = explicit;
    day = explicit.getDate();
  } else {
    const lastPaid = transactions
      .filter((t) => t.status === "paid")
      .map((t) => parseLocalDate(t.date))
      .filter(Boolean)
      .sort((a, b) => b - a)[0];
    if (!lastPaid) return null;
    day = s.renewDay || lastPaid.getDate();
    anchor = step(lastPaid, day);
  }
  for (let i = 0; anchor < today && i < 1000; i++) anchor = step(anchor, day);
  return anchor < today ? null : result(anchor);
}

/**
 * 1-to-1 priority matching ensuring each live Magpie account matches at most one service:
 * 1) explicit magpieProvider + magpieUser
 * 2) exact email + matching product
 * 3) active service alias/email stem match (for setup-token accounts)
 */
function assignMagpieMatches(rawServices, magpieAccounts) {
  const matchByServiceId = new Map();
  const claimedKeys = new Set();
  if (!magpieAccounts.length || !rawServices.length) {
    return { matchByServiceId, claimedKeys };
  }

  const keyOf = (ma) => `${String(ma.provider || "").toLowerCase()}::${String(ma.user || "").toLowerCase()}`;
  const isAlive = (s) => s.status !== "banned" && s.status !== "deleted";

  const prioritized = [...rawServices].sort((a, b) => {
    const rank = (s) => (s.status === "active" ? 3 : isAlive(s) ? 2 : 1);
    return rank(b) - rank(a);
  });

  // Pass 1: explicit Magpie provider + user
  for (const svc of prioritized) {
    if (!svc.magpieUser) continue;
    const hit = magpieAccounts.find(
      (a) =>
        !claimedKeys.has(keyOf(a)) &&
        a.user.toLowerCase() === svc.magpieUser.toLowerCase() &&
        (!svc.magpieProvider || a.provider.toLowerCase() === svc.magpieProvider.toLowerCase()),
    );
    if (hit) {
      matchByServiceId.set(svc.id, hit);
      claimedKeys.add(keyOf(hit));
    }
  }

  // Pass 2: exact email + product match
  for (const svc of prioritized) {
    if (matchByServiceId.has(svc.id)) continue;
    const email = String(svc.email || "").trim().toLowerCase();
    if (!email) continue;
    const hit = magpieAccounts.find(
      (a) =>
        !claimedKeys.has(keyOf(a)) &&
        inferProductFromMagpieProvider(a.provider) === svc.product &&
        a.user.toLowerCase() === email,
    );
    if (hit) {
      matchByServiceId.set(svc.id, hit);
      claimedKeys.add(keyOf(hit));
    }
  }

  // Pass 3: alias first-token stem match (alive services only)
  for (const svc of prioritized) {
    if (matchByServiceId.has(svc.id) || !isAlive(svc)) continue;
    const email = String(svc.email || "").trim().toLowerCase();
    if (!email) continue;
    const localPart = email.split("@")[0] || "";
    const stem = localPart.replace(/\d+$/, "");
    const hit = magpieAccounts.find((a) => {
      if (claimedKeys.has(keyOf(a))) return false;
      if (inferProductFromMagpieProvider(a.provider) !== svc.product) return false;
      const token = String(a.alias || "")
        .trim()
        .toLowerCase()
        .split(/[\s(（]+/)[0];
      if (!token || token.length < 3) return false;
      return localPart === token || (stem && stem === token);
    });
    if (hit) {
      matchByServiceId.set(svc.id, hit);
      claimedKeys.add(keyOf(hit));
    }
  }

  return { matchByServiceId, claimedKeys };
}

function toCny(amount, currency, ratesToCny) {
  return convertCurrency(amount, currency, "CNY", ratesToCny);
}

function monthlyAmountCny(svc, ratesToCny) {
  if (svc.status !== "active" || !svc.autoRenew) return 0;
  if (svc.price === null || svc.price <= 0) return 0;
  const cny = toCny(svc.price, svc.currency, ratesToCny);
  if (cny === null) return 0;
  if (svc.billingCycle === "monthly") return cny;
  if (svc.billingCycle === "quarterly") return cny / 3;
  if (svc.billingCycle === "yearly") return cny / 12;
  if (svc.billingCycle === "weekly") return (cny * 52) / 12;
  return 0;
}

export function buildViewModel({ ledger, magpieLive, now = new Date(), onlyRouted } = {}) {
  const rates = { ...DEFAULT_RATES_TO_CNY, ...(ledger.settings?.ratesToCny || {}) };
  const rawDisp = String(ledger.settings?.displayCurrency || "CNY").toUpperCase();
  const displayCurrency = SUPPORTED_CURRENCIES.includes(rawDisp) ? rawDisp : "CNY";
  const warnThreshold = ledger.settings?.cardWarnThreshold || 5;
  const magpieAccounts = magpieLive?.accounts || [];
  const wantOnlyRouted =
    onlyRouted !== undefined ? Boolean(onlyRouted) : ledger.settings?.onlyRouted !== false;
  const routedScopeActive = Boolean(
    wantOnlyRouted && magpieLive?.connected && magpieAccounts.length > 0,
  );

  const cardById = new Map(ledger.cards.map((c) => [c.id, c]));
  const deviceById = new Map(ledger.devices.map((d) => [d.id, d]));
  const maintainerById = new Map(ledger.maintainers.map((m) => [m.id, m]));

  const { matchByServiceId, claimedKeys } = assignMagpieMatches(ledger.services, magpieAccounts);

  // 1. Assemble all service views
  const allServices = ledger.services.map((s) => {
    const ma = matchByServiceId.get(s.id) || null;
    const txs = ledger.transactions
      .filter(
        (t) =>
          t.serviceId === s.id ||
          (!t.serviceId && t.accountEmail && s.email && t.accountEmail === s.email && t.product === s.product),
      )
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

    const devices = (s.deviceIds || []).map((id) => deviceById.get(id)).filter(Boolean);
    const cards = (s.cardIds || []).map((id) => cardById.get(id)).filter(Boolean);
    const mCny = monthlyAmountCny(s, rates);
    const mDisplay = convertCurrency(mCny, "CNY", displayCurrency, rates) ?? 0;
    const renewal = nextRenewal(s, txs, now);
    const daysUntilRenew = renewal ? renewal.days : null;
    // 页面据此决定续费日显示成「每月 N 日」还是具体日期
    const renewsMonthly =
      Boolean(s.renewDay) &&
      (s.billingCycle === "monthly" || (s.billingCycle === "trial" && !parseLocalDate(s.nextRenewDate)));

    let priceKind = "none";
    let priceText = "";
    if (s.billingCycle === "payg") {
      priceKind = "payg";
      priceText = s.price !== null && s.price > 0 ? formatMoney(s.price, s.currency) : "Pay-as-you-go";
    } else if (s.price !== null && s.price > 0) {
      priceKind = "paid";
      priceText = formatMoney(s.price, s.currency);
      if (String(s.currency || "USD").toUpperCase() !== displayCurrency) {
        const eq = convertCurrency(s.price, s.currency, displayCurrency, rates);
        if (eq !== null) {
          priceText += ` (≈${formatEquivalent(eq, displayCurrency)})`;
        }
      }
    } else if (s.billingCycle === "trial") {
      priceKind = "trial";
      priceText = "Trial";
    } else if (s.status === "free") {
      priceKind = "free";
      priceText = "Free";
    }

    const alerts = [];
    if (s.alertText) {
      alerts.push({
        level: s.status === "banned" || s.status === "deleted" ? "critical" : "warn",
        title: s.alertText,
      });
    } else if (s.status === "cancelled") {
      alerts.push({
        level: "warn",
        code: s.nextRenewDate ? "service_cancelled_until" : "service_cancelled",
        params: s.nextRenewDate ? { date: s.nextRenewDate } : {},
        title: s.nextRenewDate
          ? `Auto-renew cancelled, expires ${s.nextRenewDate}`
          : "Auto-renew cancelled",
      });
    }

    const mnt = s.maintainerId ? maintainerById.get(s.maintainerId) : null;
    return {
      ...s,
      daysUntilRenew,
      renewsOn: renewal ? renewal.date : "",
      renewsMonthly,
      priceKind,
      priceText,
      monthlyCny: Number(mCny.toFixed(2)),
      monthlyDisplay: Number(mDisplay.toFixed(2)),
      maintainerEmail: mnt?.email || "",
      maintainerChannel: mnt?.channel || "",
      maintainerRegion: mnt?.region || "",
      cards,
      devices,
      transactions: txs,
      alerts,
      magpie: ma
        ? {
            provider: ma.provider,
            providerName: ma.providerName,
            user: ma.user,
            alias: ma.alias,
            plan: ma.plan,
            asOf: ma.asOf,
            readAt: ma.readAt,
            readError: ma.readError,
            windows: ma.windows,
          }
        : null,
    };
  });

  // 2. Apply Magpie routed-scope filtering
  const services = routedScopeActive ? allServices.filter((s) => Boolean(s.magpie)) : allServices;
  const visibleServiceIds = new Set(services.map((s) => s.id));
  const visibleServiceEmailProducts = new Set(
    services.filter((s) => s.email).map((s) => `${s.product}::${s.email}`),
  );
  const visibleMaintainerIds = routedScopeActive
    ? new Set(services.map((s) => s.maintainerId).filter(Boolean))
    : new Set(ledger.maintainers.map((m) => m.id));

  // Compute global active bindings per card (maintainers + direct-bound services)
  const globalActiveByCard = new Map();
  const maintainerCardSetById = new Map(
    ledger.maintainers.map((m) => [m.id, new Set(m.cardIds || [])]),
  );
  for (const m of ledger.maintainers) {
    const isAct =
      m.status === "active" ||
      m.status === "warning" ||
      m.status === "locked" ||
      allServices.some((s) => s.maintainerId === m.id && (s.status === "active" || Boolean(s.magpie)));
    if (!isAct) continue;
    for (const cid of m.cardIds || []) {
      globalActiveByCard.set(cid, (globalActiveByCard.get(cid) || 0) + 1);
    }
  }
  for (const s of allServices) {
    if (s.status !== "active" && !s.magpie) continue;
    const mCards = s.maintainerId ? maintainerCardSetById.get(s.maintainerId) : null;
    for (const cid of s.cardIds || []) {
      if (mCards?.has(cid)) continue;
      globalActiveByCard.set(cid, (globalActiveByCard.get(cid) || 0) + 1);
    }
  }

  // 3. Assemble billing accounts (maintainers) & direct/unmatched services
  const servicesByMaintainer = new Map();
  const unmatchedServices = [];
  for (const s of services) {
    if (s.maintainerId && maintainerById.has(s.maintainerId) && visibleMaintainerIds.has(s.maintainerId)) {
      if (!servicesByMaintainer.has(s.maintainerId)) servicesByMaintainer.set(s.maintainerId, []);
      servicesByMaintainer.get(s.maintainerId).push(s);
    } else {
      unmatchedServices.push(s);
    }
  }

  const allTransactionsSorted = [...ledger.transactions].sort((a, b) =>
    (b.date || "").localeCompare(a.date || ""),
  );

  const txBelongsToVisible = (t) => {
    if (!routedScopeActive) return true;
    if (t.serviceId) return visibleServiceIds.has(t.serviceId);
    if (t.accountEmail && visibleServiceEmailProducts.has(`${t.product}::${t.accountEmail}`)) {
      return true;
    }
    if (!t.accountEmail && t.maintainerId && visibleMaintainerIds.has(t.maintainerId)) {
      return true;
    }
    return false;
  };

  const transactions = allTransactionsSorted.filter(txBelongsToVisible);

  const maintainers = ledger.maintainers
    .filter((m) => visibleMaintainerIds.has(m.id))
    .map((m) => {
      const svcs = (servicesByMaintainer.get(m.id) || []).sort((a, b) => {
        const score = (x) =>
          (x.magpie ? 100 : 0) +
          (x.status === "active" ? 40 : x.status === "cancelled" ? 20 : 0) +
          (x.price > 0 ? 10 : 0);
        return score(b) - score(a) || a.email.localeCompare(b.email);
      });
      const cards = (m.cardIds || []).map((id) => cardById.get(id)).filter(Boolean);
      const devices = (m.deviceIds || []).map((id) => deviceById.get(id)).filter(Boolean);
      const txs = transactions.filter((t) => t.maintainerId === m.id);

      const alerts = [];
      if (m.status === "locked") {
        alerts.push({
          level: "critical",
          code: m.alertText ? undefined : "maintainer_locked",
          title: m.alertText || "Billing account is locked / restricted",
        });
      } else if (m.alertText && m.alertLevel !== "none") {
        alerts.push({
          level: m.alertLevel || "warn",
          title: m.alertText,
        });
      } else if (m.status === "warning") {
        alerts.push({
          level: "warn",
          code: m.alertText ? undefined : "maintainer_warning",
          title: m.alertText || "Billing account needs attention",
        });
      }

      const hasMagpieOnline = svcs.some((s) => Boolean(s.magpie));
      const hasActiveService = svcs.some((s) => s.status === "active" || Boolean(s.magpie));
      const isActiveMaintainer =
        hasMagpieOnline ||
        hasActiveService ||
        m.status === "active" ||
        m.status === "warning" ||
        m.status === "locked";
      const monthlyCny = svcs.reduce((sum, s) => sum + (s.monthlyCny || 0), 0);
      const monthlyDisplay = convertCurrency(monthlyCny, "CNY", displayCurrency, rates) ?? 0;

      return {
        ...m,
        cards,
        devices,
        services: svcs,
        transactions: txs,
        alerts,
        hasMagpieOnline,
        hasActiveService,
        isActiveMaintainer,
        monthlyCny: Number(monthlyCny.toFixed(2)),
        monthlyDisplay: Number(monthlyDisplay.toFixed(2)),
      };
    })
    .sort((a, b) => {
      const score = (x) =>
        (x.hasMagpieOnline ? 1000 : 0) +
        (x.alerts.some((al) => al.level === "critical") ? 300 : 0) +
        (x.hasActiveService ? 200 : 0) +
        (x.status === "active" ? 50 : 0) +
        (x.services.length > 0 ? 20 : 0);
      return score(b) - score(a) || a.email.localeCompare(b.email);
    });

  // 4. Payment cards aggregation (maintainers + direct-bound services)
  const visibleCardIds = routedScopeActive
    ? new Set([
        ...maintainers.flatMap((m) => m.cardIds || []),
        ...services.flatMap((s) => s.cardIds || []),
      ])
    : new Set(ledger.cards.map((c) => c.id));

  const paymentCards = ledger.cards
    .filter((card) => visibleCardIds.has(card.id))
    .map((card) => {
      const linked = maintainers.filter((m) => (m.cardIds || []).includes(card.id));
      const linkedMntIds = new Set(linked.map((m) => m.id));
      const directSvcs = services.filter(
        (s) => (s.cardIds || []).includes(card.id) && !(s.maintainerId && linkedMntIds.has(s.maintainerId)),
      );
      const activeMaintainerCount = linked.filter((m) => m.isActiveMaintainer).length;
      const activeDirectCount = directSvcs.filter((s) => s.status === "active" || Boolean(s.magpie)).length;
      const activeBindingCount = activeMaintainerCount + activeDirectCount;
      const allActiveCount = globalActiveByCard.get(card.id) || activeBindingCount;
      const monthlyCny =
        linked.reduce((sum, m) => sum + (m.monthlyCny || 0), 0) +
        directSvcs.reduce((sum, s) => sum + (s.monthlyCny || 0), 0);
      const monthlyDisplay = convertCurrency(monthlyCny, "CNY", displayCurrency, rates) ?? 0;

      return {
        ...card,
        maintainers: linked.map((m) => ({
          id: m.id,
          channel: m.channel,
          region: m.region,
          email: m.email,
          status: m.status,
          hasMagpieOnline: m.hasMagpieOnline,
          serviceCount: m.services.length,
        })),
        directServices: directSvcs.map((s) => ({
          id: s.id,
          product: s.product,
          email: s.email,
          alias: s.magpie?.alias || "",
          plan: s.plan,
          status: s.status,
          hasMagpieOnline: Boolean(s.magpie),
        })),
        activeMaintainerCount,
        directServiceCount: directSvcs.length,
        activeBindingCount,
        allActiveMaintainerCount: allActiveCount,
        overThreshold: allActiveCount >= warnThreshold,
        monthlyCny: Number(monthlyCny.toFixed(2)),
        monthlyDisplay: Number(monthlyDisplay.toFixed(2)),
      };
    })
    .sort(
      (a, b) =>
        b.activeBindingCount - a.activeBindingCount ||
        b.maintainers.length + b.directServices.length - (a.maintainers.length + a.directServices.length),
    );

  // 5. Renewal calendar
  const renewals = services
    .filter((s) => s.daysUntilRenew !== null)
    .map((s) => {
      const m = s.maintainerId ? maintainers.find((x) => x.id === s.maintainerId) : null;
      const directCard = !m && s.cards?.length ? s.cards[0] : null;
      return {
        serviceId: s.id,
        product: s.product,
        email: s.email,
        alias: s.magpie?.alias || "",
        plan: s.plan,
        billingCycle: s.billingCycle,
        renewDay: s.renewDay,
        renewsOn: s.renewsOn,
        renewsMonthly: s.renewsMonthly,
        daysUntil: s.daysUntilRenew,
        price: s.price,
        currency: s.currency,
        priceKind: s.priceKind,
        priceText: s.priceText,
        monthlyCny: s.monthlyCny,
        monthlyDisplay: s.monthlyDisplay,
        maintainerId: m?.id || "",
        maintainerChannel: m?.channel || (directCard ? "direct" : ""),
        maintainerEmail: m?.email || (directCard ? `${directCard.name}${directCard.last4 ? ` ${directCard.last4}` : ""}` : ""),
        hasCriticalAlert: Boolean(m?.alerts?.some((a) => a.level === "critical")),
        magpieOnline: Boolean(s.magpie),
      };
    })
    .sort((a, b) => a.daysUntil - b.daysUntil || a.renewsOn.localeCompare(b.renewsOn));

  // 6. Device inventory
  const visibleDeviceIds = routedScopeActive
    ? new Set([
        ...maintainers.flatMap((m) => m.deviceIds || []),
        ...services.flatMap((s) => s.deviceIds || []),
      ])
    : new Set(ledger.devices.map((d) => d.id));

  const devices = ledger.devices
    .filter((dev) => visibleDeviceIds.has(dev.id))
    .map((dev) => {
      const linkedMaintainers = maintainers
        .filter((m) => (m.deviceIds || []).includes(dev.id))
        .map((m) => ({
          id: m.id,
          channel: m.channel,
          email: m.email,
          status: m.status,
          hasCriticalAlert: m.alerts.some((a) => a.level === "critical"),
        }));
      const linkedServices = services
        .filter((s) => (s.deviceIds || []).includes(dev.id))
        .map((s) => ({
          id: s.id,
          product: s.product,
          email: s.email,
          alias: s.magpie?.alias || "",
          plan: s.plan,
          status: s.status,
        }));
      return {
        ...dev,
        maintainers: linkedMaintainers,
        services: linkedServices,
      };
    });

  // 7. Alerts summary
  const alerts = [];
  for (const m of maintainers) {
    for (const al of m.alerts) {
      if (al.level === "critical" || al.level === "warn") {
        alerts.push({
          ...al,
          targetType: "maintainer",
          targetId: m.id,
          targetLabel: m.email || m.label,
        });
      }
    }
  }
  for (const s of services) {
    for (const al of s.alerts) {
      alerts.push({
        ...al,
        targetType: "service",
        targetId: s.id,
        targetLabel: s.email,
      });
    }
  }
  alerts.sort((a, b) => (a.level === "critical" ? 0 : 1) - (b.level === "critical" ? 0 : 1));

  // 8. Unmatched live Magpie accounts
  const unmatchedMagpie = magpieAccounts.filter(
    (a) => !claimedKeys.has(`${String(a.provider || "").toLowerCase()}::${String(a.user || "").toLowerCase()}`),
  );

  // 9. Summary metrics
  const monthlyTotalCny = Number(
    services.reduce((sum, s) => sum + (s.monthlyCny || 0), 0).toFixed(2),
  );
  const usdRate = rates.USD || 7.2;
  const monthlyTotalUsd = Number((monthlyTotalCny / usdRate).toFixed(2));
  const monthlyTotalDisplay = Number(
    (convertCurrency(monthlyTotalCny, "CNY", displayCurrency, rates) ?? monthlyTotalCny).toFixed(2),
  );
  const renewIn7Days = renewals.filter((r) => r.daysUntil !== null && r.daysUntil <= 7);

  const summary = {
    isEmpty:
      ledger.maintainers.length === 0 &&
      ledger.services.length === 0 &&
      ledger.cards.length === 0,
    displayCurrency,
    maintainersTotal: maintainers.length,
    maintainersActive: maintainers.filter((m) => m.isActiveMaintainer).length,
    servicesTotal: services.length,
    servicesActive: services.filter((s) => s.status === "active").length,
    servicesPaid: services.filter((s) => s.status === "active" && (s.price > 0 || s.plan)).length,
    magpieTotal: magpieAccounts.length,
    magpieMatched: allServices.filter((s) => Boolean(s.magpie)).length,
    magpieUnmatched: unmatchedMagpie.length,
    monthlyTotalCny,
    monthlyTotalUsd,
    monthlyTotalDisplay,
    renewIn7DaysCount: renewIn7Days.length,
    criticalAlertsCount: alerts.filter((a) => a.level === "critical").length,
    warnAlertsCount: alerts.filter((a) => a.level === "warn").length,
    cardsCount: paymentCards.length,
    devicesCount: devices.length,
    transactionsCount: transactions.length,
  };

  const catalog = {
    cards: ledger.cards.map((c) => ({
      id: c.id,
      name: c.name,
      brand: c.brand,
      last4: c.last4,
      currency: c.currency,
      status: c.status,
    })),
    maintainers: ledger.maintainers.map((m) => ({
      id: m.id,
      channel: m.channel,
      region: m.region,
      email: m.email,
      label: m.label,
      status: m.status,
      cardIds: m.cardIds || [],
    })),
    services: ledger.services.map((s) => ({
      id: s.id,
      product: s.product,
      email: s.email,
      plan: s.plan,
      status: s.status,
      maintainerId: s.maintainerId,
      cardIds: s.cardIds || [],
      billingCycle: s.billingCycle,
      price: s.price,
      currency: s.currency,
    })),
    devices: ledger.devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      serial: d.serial,
      region: d.region,
      status: d.status,
    })),
  };

  const scope = {
    onlyRouted: wantOnlyRouted,
    active: routedScopeActive,
    routedAccountsCount: magpieAccounts.length,
    hiddenServicesCount: Math.max(0, allServices.length - services.length),
    hiddenMaintainersCount: Math.max(0, ledger.maintainers.length - maintainers.length),
    hiddenCardsCount: Math.max(0, ledger.cards.length - paymentCards.length),
    hiddenTransactionsCount: Math.max(0, ledger.transactions.length - transactions.length),
    hiddenDevicesCount: Math.max(0, ledger.devices.length - devices.length),
  };

  return {
    generatedAt: now.toISOString(),
    meta: {
      ledgerUpdatedAt: ledger.updatedAt,
      magpieConnected: Boolean(magpieLive?.connected),
      magpieFetchedAt: magpieLive?.fetchedAt || null,
      magpieError: magpieLive?.error || null,
    },
    settings: ledger.settings,
    scope,
    summary,
    alerts,
    paymentCards,
    maintainers,
    services,
    unmatchedServices,
    magpieAccounts,
    unmatchedMagpie,
    renewals,
    devices,
    transactions,
    catalog,
  };
}
