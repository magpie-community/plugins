// the account name becomes a directory under the plugin's storage: keep it to
// characters a path can hold, so a name from a remote reply can never escape it
export function safeAccountName(name) {
  const cleaned = String(name ?? "").replace(/[^A-Za-z0-9@._-]/g, "_")
  // "." and ".." are the two names that walk the file system, and "" names nothing
  if (cleaned === "" || /^\.+$/.test(cleaned)) return "_"
  return cleaned
}
