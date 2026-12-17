import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { refreshToken } from "./oauth.mjs";
import { PROVIDER } from "./constants.mjs";

const REFRESH_LEAD = 60_000;
const SAME_SESSION = (a, b) => a.access === b.access && a.refresh === b.refresh;
const missing = () =>
  new Error(
    "Sign in with `magpie plugin login monid`, configure apiKey in plugin options, or set MONID_API_KEY.",
  );

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export class Credentials {
  constructor(input, options = {}) {
    this.input = input;
    this.options = options ?? {};
    this.authPath = join(input.directory, "plugin-auth.json");
    this.lockPath = join(input.directory, "monid-refresh.lock");
  }

  async stored() {
    let raw;
    try {
      raw = await readFile(this.authPath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(
        "Magpie's plugin-auth.json cannot be read. Restore it before signing in again.",
      );
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Magpie's plugin-auth.json is invalid.");
    }
    const auth = value[PROVIDER];
    if (!auth) return undefined;
    if (typeof auth !== "object") {
      throw new Error("Invalid Monid sign-in. Sign in again in Magpie.");
    }
    if (auth.type === "api" && typeof auth.key === "string" && auth.key) return auth;
    if (
      auth.type === "oauth" &&
      typeof auth.access === "string" &&
      auth.access &&
      typeof auth.refresh === "string" &&
      typeof auth.expires === "number" &&
      Number.isFinite(auth.expires) &&
      typeof auth.clientId === "string" &&
      typeof auth.tokenEndpoint === "string" &&
      typeof auth.issuer === "string"
    ) {
      return auth;
    }
    throw new Error("Invalid Monid sign-in. Sign in again in Magpie.");
  }

  override() {
    const option = typeof this.options.apiKey === "string" ? this.options.apiKey.trim() : "";
    if (option) return option;
    const env = typeof process.env.MONID_API_KEY === "string" ? process.env.MONID_API_KEY.trim() : "";
    return env || undefined;
  }

  async token(signal) {
    signal?.throwIfAborted();
    const override = this.override();
    if (override) return { token: override };
    const auth = await this.stored();
    if (auth?.type === "api") return { token: auth.key };
    if (auth?.type !== "oauth") throw missing();
    const oauth =
      auth.expires > 0 && auth.expires - REFRESH_LEAD <= Date.now()
        ? await this.renew(auth, signal)
        : auth;
    return { token: oauth.access, oauth };
  }

  async lock(signal) {
    await mkdir(this.input.directory, { recursive: true });
    const owner = JSON.stringify({ pid: process.pid, id: randomUUID() });
    const started = Date.now();
    while (true) {
      signal?.throwIfAborted();
      try {
        const handle = await open(this.lockPath, "wx", 0o600);
        try {
          await handle.writeFile(owner);
        } finally {
          await handle.close();
        }
        return async () => {
          try {
            if ((await readFile(this.lockPath, "utf8")) === owner) {
              await unlink(this.lockPath);
            }
          } catch {}
        };
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      try {
        const raw = await readFile(this.lockPath, "utf8");
        const age = Date.now() - (await stat(this.lockPath)).mtimeMs;
        let dead = false;
        try {
          const holder = JSON.parse(raw);
          if (Number.isInteger(holder.pid) && holder.pid > 0) {
            dead = !processExists(holder.pid);
          }
        } catch {}
        if (
          (dead || age > 60_000) &&
          (await readFile(this.lockPath, "utf8")) === raw
        ) {
          await unlink(this.lockPath);
          continue;
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      if (Date.now() - started > 20_000) {
        throw new Error("Monid session refresh is busy. Retry shortly.");
      }
      await delay(25, undefined, { signal });
    }
  }

  async renew(was, signal) {
    const unlock = await this.lock(signal);
    try {
      const now = await this.stored();
      if (now?.type !== "oauth") throw missing();
      if (!SAME_SESSION(now, was)) return now;
      const next = await refreshToken(now, signal);
      const current = await this.stored();
      if (current?.type !== "oauth") throw missing();
      if (!SAME_SESSION(current, now)) return current;
      await this.input.client.auth.set({ path: { id: PROVIDER }, body: next });
      return next;
    } finally {
      await unlock();
    }
  }
}
