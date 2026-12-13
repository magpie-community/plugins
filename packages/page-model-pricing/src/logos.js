import fs from "node:fs";
import path from "node:path";

const TYPES = { svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" };
const MAX_BYTES = 2 * 1024 * 1024;

function imageData(value, ext) {
  const type = TYPES[ext];
  if (!type) return "";
  const size = Buffer.byteLength(value);
  if (!size || size > MAX_BYTES) return "";
  return `data:${type};base64,${Buffer.from(value).toString("base64")}`;
}

// Magpie stores custom provider marks as icons/<hash>.<ext> and refers to them
// as file:<hash>.<ext>. Never accept a path outside that directory.
export function resolveProviderIcon(value, dir) {
  const icon = typeof value === "string" ? value.trim() : "";
  if (!icon || icon === "generic") return "";
  if (icon.startsWith("data:image/")) {
    const comma = icon.indexOf(",");
    if (comma <= 0 || icon.length - comma > Math.ceil(MAX_BYTES * 4 / 3) + 1) return "";
    const match = icon.slice(5, comma).match(/^image\/([a-z0-9.+-]+)(?:;[^,]*)?$/i);
    if (!match || !Object.values(TYPES).includes(`image/${match[1].toLowerCase()}`)) return "";
    return icon;
  }
  if (!icon.startsWith("file:")) return "";
  const name = icon.slice(5);
  if (!/^[a-f0-9]{12,64}\.(?:svg|png|webp|jpe?g|gif)$/i.test(name)) return "";
  try {
    const root = fs.realpathSync(path.join(dir, "icons"));
    const file = fs.realpathSync(path.join(root, name));
    if (path.dirname(file) !== root) return "";
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return "";
    return imageData(fs.readFileSync(file), path.extname(name).slice(1).toLowerCase());
  } catch {
    return "";
  }
}
