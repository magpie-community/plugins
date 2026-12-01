import { createHash } from "node:crypto"

// the account name becomes a directory under the plugin's storage: keep it to
// characters a path can hold, so a name from a remote reply can never escape it
function cleaned(name) {
  return String(name ?? "").replace(/[^A-Za-z0-9@._-]/g, "_")
}

// A name that had to change carries a short hash of its original, so two
// distinct names ("a/b", "a:b") never collapse into one directory, and "." /
// ".." (or an empty name) never name a place that walks the tree.
const MOST = 120

export function safeAccountName(name) {
  const original = String(name ?? "").slice(0, MOST)
  const base = cleaned(original)
  if (base === original && original && !/^\.+$/.test(original)) return base
  const digest = createHash("sha256").update(original).digest("hex").slice(0, 8)
  return `${base || "account"}-${digest}`
}
