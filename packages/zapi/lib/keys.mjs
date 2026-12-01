import { createHash } from "node:crypto";

const compact = (text, size) => Array.from(String(text || "")).slice(0, size).join("");
export const keyOption = (ref, id) =>
  `off_api_${createHash("sha256").update(`${ref}:${id}`).digest("hex").slice(0, 24)}`;
export const keyName = key => String(key.name || "").trim() || `未命名 API #${key.id}`;
export function accountName(user) {
  const [local, domain] = String(user.email || "").split("@");
  const email = domain ? `${compact(local, 4)}…@${compact(domain, 14)}` : "账号";
  return `${email} #${user.id}`;
}
export function keyDisabled(ref, data, key, options = {}) {
  const explicit = options[keyOption(ref, key.id)];
  return typeof explicit === "boolean" ? explicit : data.keyPreferences?.[String(key.id)]?.disabled === true;
}
export function keyControls(accounts) {
  return accounts.flatMap(({ ref, user, keys, keyPreferences }) => keys.map(key => ({
    ref, id: String(key.id), user, name: keyName(key), group: key.group?.name || `分组 ${key.group_id}`,
    key: keyOption(ref, key.id), disabled: keyPreferences?.[String(key.id)]?.disabled === true,
  }))).sort((a, b) => a.ref.localeCompare(b.ref) || a.id.localeCompare(b.id, "en", { numeric: true }));
}
export function keyToggle(item) {
  const label = `停用 ${compact(item.name, 20)} · 账号#${item.user.id} ${compact(accountName(item.user).split(" #")[0], 14)}`;
  const description = `${item.group} · API #${item.id}`;
  return { key: item.key, label, labels: { zh: label }, description, descriptions: { zh: description },
    default: item.disabled, filtersModels: true };
}
