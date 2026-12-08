// Magpie exposes Claude-shaped aliases to Desktop, then resolves them after
// gateway hooks. Match its FNV-1a numbering against the gateway's real catalog.
// See internal/gateway/desktop.go and desktop_list.go in yetone/magpie.
import { modelCatalog } from "./catalog.mjs";
export function desktopAliasNumber(id) {
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(id)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
  }
  return (hash % 10000000000n).toString().padStart(10, "0");
}

export function desktopAliasDigits(model) {
  const id = model.replace(/\[1m\]$/, "");
  return /^(?:anthropic\/magpie-|mythos-magpie-|claude-magpie-)(\d{10})$/.exec(id)?.[1]
    || /^magpie-(\d{10})\.anthropic\..+$/.exec(id)?.[1] || "";
}

export async function modelOf(requested, ctx) {
  if (ctx.agent !== "claude-desktop") return requested;
  const number = desktopAliasDigits(requested);
  if (!number) return requested.replace(/\[1m\]$/, "");
  let models;
  try { models = (await modelCatalog(ctx.signal)).map(row => row.id); }
  catch { ctx.report?.("unavailable"); return ""; }
  // Magpie tests ordinary catalog IDs before aliases made for duplicate tiers.
  for (const id of models) if (desktopAliasNumber(id) === number) return id;
  for (const id of models) {
    for (const tier of ["opus", "sonnet", "haiku", "fable"]) {
      if (desktopAliasNumber(`${id}\0${tier}`) === number) return id;
    }
  }
  ctx.report?.("unbound");
  return "";
}
