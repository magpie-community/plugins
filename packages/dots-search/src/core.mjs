import { existsSync } from "node:fs";

export function configInt(options, name, env, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (options?.[name] !== undefined) {
    const value = Number(options[name]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new TypeError(`${name} must be between ${min} and ${max}`);
    }
    return Math.trunc(value);
  }
  const value = Number(process.env[env]);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return Math.trunc(value);
}

export function configString(options, name, env, fallback = "") {
  const value = options?.[name] ?? process.env[env];
  if (value === undefined || value === null) return fallback;
  return String(value).trim();
}

export function configBool(options, name, env, fallback = true) {
  const value = options?.[name] ?? process.env[env];
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (value === "1" || value === "true" || value === "on") return true;
  if (value === "0" || value === "false" || value === "off") return false;
  return fallback;
}

export function firstExisting(paths) {
  for (const candidate of paths) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return "";
}

