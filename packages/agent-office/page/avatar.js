// Per-agent avatar overrides. Off by default: the host only puts an "avatar"
// object into live.js when this install's options say so (plugins.json options:
//   "avatarEnabled": true,
//   "avatarMap": { "<agent title>": { "color": "#hex", "shape": "<preset>",
//     "imgPath": "…" } })
// "shape" is one of the built-in preset keys below; unknown names fall back
// to the agent's ordinary mark. A classic script: it sets
// globalThis.AgentOfficeAvatar.
(() => {
  // Polygon approximations of those shapes. At mark sizes (15-18 px) a
  // clip-path polygon reads the same as the real SVG paths would.
  const CLIPS = {
    star: "polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)",
    moon: "polygon(62% 0%, 100% 22%, 100% 78%, 62% 100%, 38% 80%, 48% 50%, 38% 20%)",
    cloud: "polygon(0% 78%, 0% 58%, 14% 46%, 30% 40%, 36% 26%, 54% 20%, 70% 26%, 80% 42%, 100% 48%, 100% 78%)",
    octopus: "polygon(50% 0%, 78% 12%, 88% 42%, 78% 60%, 100% 78%, 82% 100%, 66% 82%, 50% 96%, 34% 82%, 18% 100%, 0% 78%, 22% 60%, 12% 42%, 22% 12%)",
    spark: "polygon(50% 0%, 62% 38%, 100% 50%, 62% 62%, 50% 100%, 38% 62%, 0% 50%, 38% 38%)",
    bear: "polygon(0% 30%, 20% 8%, 38% 22%, 62% 22%, 80% 8%, 100% 30%, 100% 74%, 80% 100%, 20% 100%, 0% 74%)",
    puppy: "polygon(8% 22%, 30% 0%, 50% 16%, 70% 0%, 92% 22%, 100% 55%, 82% 88%, 50% 100%, 18% 88%, 0% 55%)",
    sprout: "polygon(50% 100%, 42% 62%, 12% 55%, 0% 30%, 30% 18%, 50% 32%, 70% 18%, 100% 30%, 88% 55%, 58% 62%)",
    bloom: "polygon(50% 0%, 68% 20%, 92% 12%, 88% 38%, 100% 50%, 88% 62%, 92% 88%, 68% 80%, 50% 100%, 32% 80%, 8% 88%, 12% 62%, 0% 50%, 12% 38%, 8% 12%, 32% 20%)",
    squircle: "polygon(24% 0%, 76% 0%, 100% 24%, 100% 76%, 76% 100%, 24% 100%, 0% 76%, 0% 24%)",
    gumdrop: "polygon(50% 0%, 82% 18%, 100% 100%, 0% 100%, 18% 18%)",
    peanut: "polygon(28% 0%, 72% 0%, 78% 28%, 100% 50%, 78% 72%, 72% 100%, 28% 100%, 22% 72%, 0% 50%, 22% 28%)",
    bunny: "polygon(30% 0%, 42% 30%, 58% 30%, 70% 0%, 88% 30%, 96% 62%, 74% 100%, 26% 100%, 4% 62%, 12% 30%)",
    kitty: "polygon(12% 0%, 34% 22%, 66% 22%, 88% 0%, 100% 48%, 80% 88%, 50% 100%, 20% 88%, 0% 48%)",
    acorn: "polygon(38% 0%, 62% 0%, 66% 16%, 96% 34%, 84% 76%, 50% 100%, 16% 76%, 4% 34%, 34% 16%)",
    whale: "polygon(0% 34%, 22% 10%, 55% 0%, 82% 8%, 100% 30%, 78% 44%, 88% 66%, 68% 60%, 60% 82%, 30% 78%, 12% 58%, 0% 52%)",
  }
  // Legacy shape aliases that draw as these presets.
  const ALIASES = { hex: "bloom", cushion: "squircle" }

  let mode = "off"
  let map = {}

  const normalize = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase()

  // what the host sent: null unless the options explicitly enabled a valid map
  function apply(avatar) {
    mode = avatar && avatar.enabled === true && avatar.map && typeof avatar.map === "object" && !Array.isArray(avatar.map) ? "custom" : "off"
    map = mode === "custom" ? avatar.map : {}
  }

  // Group sessions are titled "Bot name · group". The longest key that
  // starts the title counts, and only with punctuation after it, never as
  // an arbitrary substring: "Bot of Staff" and "Bot backup" must not
  // inherit Bot's avatar. A hyphen needs a space on one side, since inside
  // a word it is part of the name ("Bot-Manager", "GPT-5 notes").
  function contextKey(title) {
    const value = normalize(title)
    return Object.keys(map)
      .filter((k) => {
        const name = normalize(k)
        if (!name || !value.startsWith(name)) return false
        const suffix = value.slice(name.length)
        return /^\s*(?:·|\||｜|:|：|—|–|\(|（|\[|【)|^\s+-|^-\s/.test(suffix)
      })
      .sort((a, b) => normalize(b).length - normalize(a).length)[0]
  }

  // the look for one session title, or null to keep the ordinary mark
  function forTitle(title) {
    if (mode !== "custom") return null
    const normalizedKey = Object.keys(map).find((k) => normalize(k) === normalize(title))
    const key = Object.hasOwn(map, title) ? title : normalizedKey ?? contextKey(title)
    if (key === undefined) return null
    const v = map[key] ?? {}
    const shape = typeof v.shape === "string" ? (Object.hasOwn(ALIASES, v.shape) ? ALIASES[v.shape] : v.shape) : ""
    const clip = Object.hasOwn(CLIPS, shape) ? CLIPS[shape] : undefined
    const color = typeof v.color === "string" && v.color.trim() ? v.color.trim() : ""
    // the host has already turned every image into a page file under
    // avatars/; the page accepts only that shape, never a path or a data URL
    const img = typeof v.img === "string" && /^avatars\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/.test(v.img) ? v.img : ""
    if (!img && !clip && !color) return null
    return { color, clip: clip ?? "", shape, ...(img ? { img } : {}) }
  }

  globalThis.AgentOfficeAvatar = { apply, forTitle, CLIPS }
})()
