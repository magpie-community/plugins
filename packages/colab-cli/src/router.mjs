import { ColabError } from "./colab.mjs";

export class AccountRouter {
  constructor(config, cli, { now = Date.now } = {}) {
    this.config = config;
    this.cli = cli;
    this.now = now;
    this.currentAccount = null;
    this.events = [];
    this.sequence = 0;
    this.queue = Promise.resolve();
    this.probes = new Map();
    this.states = new Map(config.accounts.map((account) => [account.id, {
      id: account.id,
      status: "unknown",
      balance: null,
      consumptionRateHourly: null,
      activeAssignments: null,
      checkedAt: null,
      cooldownUntil: 0,
      failureKind: null,
      failures: 0,
      successes: 0,
      revision: 0,
    }]));
  }

  record(type, accountId, detail = {}) {
    this.events.push({ sequence: ++this.sequence, at: this.now(), type, accountId, ...detail });
    if (this.events.length > 100) this.events.shift();
  }

  account(id) {
    const account = this.config.accounts.find((candidate) => candidate.id === id);
    if (!account) throw new Error("Unknown configured Colab profile");
    return account;
  }

  fail(state, error) {
    const kind = error instanceof ColabError ? error.kind : "transient";
    const base = kind === "auth" ? this.config.authCooldownMs
      : kind === "quota" ? this.config.quotaCooldownMs : this.config.cooldownMs;
    state.revision += 1;
    state.status = "cooling";
    state.failureKind = kind;
    state.failures += 1;
    state.checkedAt = null;
    state.cooldownUntil = this.now() + Math.min(
      this.config.maxCooldownMs,
      Math.max(base, error instanceof ColabError ? error.retryAfterMs : 0),
    );
    this.record("cooldown", state.id, { reason: kind, until: state.cooldownUntil });
  }

  async poll(account, { signal, force = false } = {}) {
    if (signal?.aborted) throw new ColabError("aborted");
    const state = this.states.get(account.id);
    const now = this.now();
    if (state.cooldownUntil > now) return;
    if (!force && state.checkedAt !== null && now - state.checkedAt < this.config.pollIntervalMs) return;
    if (this.probes.has(account.id)) {
      await this.probes.get(account.id);
      if (signal?.aborted) throw new ColabError("aborted");
      return;
    }
    const revision = state.revision;
    const pending = (async () => {
      try {
        const usage = await this.cli.usage(account, { signal });
        if (signal?.aborted) throw new ColabError("aborted");
        if (state.revision !== revision) return;
        if (!Number.isFinite(usage.balance)) throw new ColabError("parse");
        Object.assign(state, usage, { checkedAt: this.now() });
        if (usage.balance <= this.config.minComputeUnits) {
          this.fail(state, new ColabError("quota"));
          return;
        }
        const recovering = state.status !== "healthy";
        state.status = "healthy";
        state.failureKind = null;
        state.cooldownUntil = 0;
        if (recovering) this.record("healthy", account.id);
      } catch (error) {
        if (signal?.aborted || error.kind === "aborted") throw new ColabError("aborted");
        if (error.kind === "local") throw error;
        if (state.revision === revision) this.fail(state, error);
      }
    })();
    this.probes.set(account.id, pending);
    try {
      await pending;
    } finally {
      this.probes.delete(account.id);
    }
  }

  async refresh({ signal, force = false } = {}) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(this.config.pollConcurrency, this.config.accounts.length) }, async () => {
      while (cursor < this.config.accounts.length) {
        const account = this.config.accounts[cursor++];
        await this.poll(account, { signal, force });
      }
    });
    const results = await Promise.allSettled(workers);
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected) throw rejected.reason;
    return this.snapshot();
  }

  available(state, now = this.now()) {
    return state.status === "healthy" && state.cooldownUntil <= now &&
      state.checkedAt !== null && (this.config.pollIntervalMs === 0 || now - state.checkedAt < this.config.pollIntervalMs) &&
      Number.isFinite(state.balance) && state.balance > this.config.minComputeUnits;
  }

  orderedAccounts() {
    const routing = this.config.routing ?? "sticky";
    const ordered = [...this.config.accounts];
    const current = ordered.findIndex((account) => account.id === this.currentAccount);
    const start = current < 0 ? 0 : routing === "sticky" ? current : current + 1;
    ordered.push(...ordered.splice(0, start));
    const now = this.now();
    const eligible = ordered.filter((account) => this.available(this.states.get(account.id), now));
    if (routing === "highest-cu") {
      eligible.sort((first, second) => this.states.get(second.id).balance - this.states.get(first.id).balance);
    }
    return eligible;
  }

  snapshot() {
    const now = this.now();
    const accounts = [...this.states.values()].map(({ revision, ...state }) => ({
      ...state,
      status: state.status === "cooling" && state.cooldownUntil <= now ? "needs-probe" : state.status,
      available: this.available(state, now),
      stale: state.checkedAt === null ||
        (this.config.pollIntervalMs > 0 && now - state.checkedAt >= this.config.pollIntervalMs),
    }));
    return {
      routing: this.config.routing ?? "sticky",
      currentAccount: this.currentAccount,
      totalKnownComputeUnits: accounts.reduce((total, state) => total + (state.balance ?? 0), 0),
      availableComputeUnits: accounts.filter((state) => state.available).reduce((total, state) => total + state.balance, 0),
      unknownAccounts: accounts.filter((state) => state.balance === null).length,
      accounts,
      events: this.events.map((event) => ({ ...event })),
    };
  }

  execute(job, { signal } = {}) {
    const pending = this.queue.then(() => this.executeOne(job, signal));
    this.queue = pending.catch(() => {});
    return pending;
  }

  async executeOne(job, signal) {
    if (!this.config.allowExecution) throw new Error("Execution is disabled; set allowExecution after approving use of existing runtimes");
    if (typeof job?.code !== "string" || !job.code.trim() || Buffer.byteLength(job.code) > 131_072) {
      throw new Error("code must contain 1 to 131072 bytes");
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(job.session ?? "")) {
      throw new Error("session must be an explicit existing session name");
    }
    if (job.replaySafe !== undefined && typeof job.replaySafe !== "boolean") {
      throw new Error("replaySafe must be boolean");
    }
    if (signal?.aborted) throw new ColabError("aborted");
    await this.refresh({ signal });
    const routing = this.config.routing ?? "sticky";
    const ordered = this.orderedAccounts();
    const attempts = [];
    for (const account of ordered) {
      if (signal?.aborted) throw new ColabError("aborted");
      const state = this.states.get(account.id);
      if (!this.available(state)) continue;
      attempts.push(account.id);
      this.record("attempt", account.id, { routing, balance: state.balance });
      try {
        const result = await this.cli.execute(account, { code: job.code, session: job.session, signal });
        if (signal?.aborted) throw new ColabError("aborted");
        const previous = this.currentAccount;
        this.currentAccount = account.id;
        state.successes += 1;
        state.revision += 1;
        state.checkedAt = null;
        this.record(attempts.length > 1 || (previous && previous !== account.id) ? "failover" : "selected", account.id, {
          previous, routing, balance: state.balance,
        });
        return { accountId: account.id, session: job.session, attempts, ...result };
      } catch (error) {
        if (signal?.aborted || error.kind === "aborted") throw new ColabError("aborted");
        if (!(error instanceof ColabError)) throw new ColabError("command");
        if (["local", "command"].includes(error.kind)) throw error;
        this.fail(state, error);
        if (!job.replaySafe) {
          throw new Error("Colab failed after dispatch; automatic replay requires replaySafe=true for an idempotent job");
        }
      }
    }
    this.record("unavailable", null);
    return { error: "No healthy Colab account is available", attempts, state: this.snapshot() };
  }

  async usage(id, { signal } = {}) {
    const account = this.account(id);
    await this.poll(account, { signal });
    const state = this.states.get(id);
    return {
      user: id,
      ...(state.balance === null ? {} : { balance: `${state.balance.toFixed(2)} CU` }),
      ...(state.status === "healthy" ? {} : {
        error: state.failureKind === "auth" ? "Authenticate this isolated Colab profile again"
          : "Colab profile unavailable or cooling down",
      }),
      signIn: state.failureKind === "auth" ? "expired" : "kept",
      windows: state.balance === null ? [] : [{
        name: "Compute units",
        balance: state.balance,
        unit: "CU",
        display: `${state.balance.toFixed(2)} CU remaining`,
      }],
    };
  }
}
