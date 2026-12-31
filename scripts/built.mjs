// Checks that a minified or generated file in packages/ is what its recipe
// builds. A reviewer reads a pull request's source, but a bundle of 100KB
// on a few lines can't be read, and publish.yml packs the committed file as
// it is: a bundle that isn't what its source builds would ship code nobody
// reviewed. On 2026-12-30 every such file in packages/ was rebuilt with the
// recipes below and matched, byte for byte.
//
//   node scripts/built.mjs BASE HEAD   what HEAD changes since BASE (pr.yml)
//   node scripts/built.mjs             every recipe and every file
//
// A recipe runs when the change touches its package (a vendored file's
// recipe: the file), and the outputs must come out byte for byte. A changed
// file that reads as minified (see `minified`) must be a recipe's output or
// one of `fixed`.
// pr.yml runs the base's copy of this file, so a pull request can't change
// the check that judges it: a new recipe lands on main first.
//
// Run it from the repository's root. It runs the tools the recipes name, at
// the versions they name; dependencies' install scripts don't run.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const npmAdd = (...specs) => ["npm", "install", "--no-save", "--ignore-scripts", "--package-lock=false", ...specs]

// Each recipe runs in an empty folder outside the repository, so a workspace
// root or a node_modules left in the checkout plays no part. in "package":
// the folder gets the package's committed files, less its outputs, and the
// outputs must come out byte for byte, with nothing new beside them. in
// "scratch": it gets only the package's `copy` files, and each committed
// output is compared with the file or folder `from` names there; `wrap`
// gives what the committed file holds around what was built.
export const recipes = [
  {
    pkg: "fingerprint",
    in: "package",
    outputs: ["dist"],
    steps: [["npx", "-y", "bun@1.5.0", "install", "--frozen-lockfile", "--ignore-scripts"], ["npx", "-y", "bun@1.5.0", "scripts/build.ts"]],
  },
  {
    pkg: "window-warmup",
    in: "package",
    outputs: ["dist"],
    steps: [["npx", "-y", "bun@1.5.0", "scripts/build.ts"]],
  },
  {
    // its package.json says "os": ["darwin"], and npm refuses to install it
    // on the Linux runner without --force; the lockfile still decides what
    // is installed, and the build is the same on either system
    pkg: "company-guard",
    in: "package",
    outputs: ["dist"],
    steps: [["npm", "ci", "--ignore-scripts", "--force"], ["node", "scripts/build.mjs"]],
  },
  {
    pkg: "agent-console",
    in: "package",
    outputs: ["app", "daemon/dist"],
    steps: [["npm", "ci", "--ignore-scripts"], ["node", "scripts/build-v1.mjs"]],
  },
  {
    pkg: "page-usage-board",
    in: "package",
    outputs: ["static/echarts.min.js"],
    steps: [["npm", "ci", "--ignore-scripts"], ["node", "scripts/build-echarts.mjs"]],
  },
  ...["deepzora", "reasonix-desktop"].map((pkg) => ({
    // THIRD_PARTY.md's command
    pkg,
    in: "scratch",
    copy: ["vendor-entry.mjs"],
    outputs: [{ path: "vendor.mjs", from: "vendor.mjs" }],
    steps: [
      npmAdd("smol-toml@1.9.1", "dotenv@18.0.9"),
      ["npx", "-y", "bun@1.4.4", "build", "vendor-entry.mjs", "--target=node", "--format=esm", "--minify", "--outfile=vendor.mjs"],
    ],
  })),
  {
    // the command in three.min.js's own opening comment
    pkg: "agent-office",
    in: "scratch",
    outputs: [{ path: "page/three.min.js", from: "three.js", wrap: three }],
    steps: [
      npmAdd("three@0.169.0", "esbuild@0.24.2"),
      ["node_modules/.bin/esbuild", "node_modules/three/build/three.module.js", "--bundle", "--minify", "--format=iife", "--global-name=THREE", "--legal-comments=none", "--outfile=three.js"],
    ],
  },
  {
    pkg: "chat",
    in: "scratch",
    outputs: [{ path: "chat/vendor/katex", from: "node_modules/katex/dist" }],
    steps: [npmAdd("katex@0.16.11")],
  },
]

// Built outside this repository; a pull request doesn't change them.
export const fixed = {
  "packages/page-contributors/ui/cards/deck.js": "built by magpie's site/deck/build.mjs (its first line names the source)",
}

// three.min.js opens with three.js's licence comment and ends by setting the
// global the page reads.
function three(built, committed) {
  const end = committed.indexOf("*/")
  if (!committed.startsWith("/*") || end < 0) return null
  return committed.slice(0, end + 2) + "\n" + built + "globalThis.THREE=THREE;\n"
}

// Minified: once data: URIs, base64 runs and long string literals are taken
// out, a line is over 3000 characters, or a file of 20KB or more averages
// over 300 a line (a bundle broken into lines just under the first limit).
// Hand-written code averages well under 100.
export function minified(text) {
  const kept = text.split("\n").map((raw) =>
    raw
      .replace(/data:[a-zA-Z/+.-]+(;[a-z0-9=-]+)*(;base64)?,[A-Za-z0-9+/=%._~-]+/g, "D")
      .replace(/[A-Za-z0-9+/=]{120,}/g, "B")
      .replace(/"[^"\\\n]{200,}"/g, "S")
      .replace(/'[^'\\\n]{200,}'/g, "S"),
  )
  const size = kept.reduce((n, l) => n + l.length + 1, 0)
  return kept.some((l) => l.length > 3000) || (size >= 20_000 && size / kept.length > 300)
}

const git = (...args) => {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim()}`)
  return r.stdout
}
const lines = (s) => s.split("\n").filter(Boolean)
const under = (file, path) => file === path || file.startsWith(path + "/")
const outputs = (r) => r.outputs.map((o) => (typeof o === "string" ? { path: o, from: o } : o))
const outputPaths = (r) => outputs(r).map((o) => `packages/${r.pkg}/${o.path}`)

// the files at or under path, relative to it ("" for a file)
function files(path) {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return [""]
  return readdirSync(path, { recursive: true }).map(String).filter((f) => statSync(join(path, f)).isFile())
}

// the committed files at or under path, relative to it
function committed(path) {
  return lines(git("ls-files", "--", path)).map((f) => (f === path ? "" : f.slice(path.length + 1)))
}

const ignored = (path) => spawnSync("git", ["check-ignore", "-q", "--", path]).status === 0

function run(steps, cwd) {
  for (const step of steps) {
    console.log(`$ ${step.join(" ")}   (in ${cwd})`)
    const r = spawnSync(step[0], step.slice(1), { cwd, stdio: "inherit", timeout: 15 * 60_000 })
    if (r.status !== 0) return `${step.join(" ")} failed (${r.error?.message ?? `exit ${r.status}`})`
  }
  return null
}

function check(r) {
  const dir = `packages/${r.pkg}`
  const howto =
    `rebuild it with: ${r.steps.map((s) => s.join(" ")).join(" && ")}` +
    (r.in === "package" ? ` (in ${dir})` : " (in an empty folder; scripts/built.mjs has the recipe)")
  const scratch = mkdtempSync(join(tmpdir(), `built-${r.pkg}-`))
  try {
    const copy =
      r.in === "package"
        ? committed(dir).filter((f) => !outputs(r).some((o) => under(f, o.path)))
        : r.copy ?? []
    for (const f of copy) {
      mkdirSync(dirname(join(scratch, f)), { recursive: true })
      cpSync(join(dir, f), join(scratch, f))
    }
    // the outputs' folders stay, empty: a build may write into one it
    // doesn't make
    if (r.in === "package")
      for (const o of outputs(r)) {
        const folder = committed(`${dir}/${o.path}`).includes("") ? dirname(o.path) : o.path
        mkdirSync(join(scratch, folder), { recursive: true })
      }
    const failed = run(r.steps, scratch)
    if (failed) return [failed]
    const problems = []
    for (const o of outputs(r)) {
      const path = `${dir}/${o.path}`
      const have = committed(path)
      for (const f of have) {
        const file = f ? `${path}/${f}` : path
        const built = join(scratch, o.from, f)
        if (!existsSync(built)) {
          problems.push(`${file}: the recipe builds no ${join(o.from, f)}; ${howto}`)
          continue
        }
        let want = readFileSync(built)
        if (o.wrap) {
          const wrapped = o.wrap(want.toString("utf8"), readFileSync(file, "utf8"))
          if (wrapped === null) {
            problems.push(`${file} doesn't open the way its recipe expects`)
            continue
          }
          want = Buffer.from(wrapped, "utf8")
        }
        if (!want.equals(readFileSync(file))) problems.push(`${file} isn't what its source builds; ${howto}`)
      }
      // a package's own build makes nothing that isn't committed (a deleted
      // output, or one left out), unless git ignores it
      if (r.in !== "package") continue
      for (const f of files(join(scratch, o.from))) {
        const file = f ? `${path}/${f}` : path
        if (!have.includes(f) && !ignored(file)) problems.push(`${file} is built but not committed; ${howto}`)
      }
    }
    return problems
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function main(argv) {
  if (!existsSync("packages")) throw new Error("run scripts/built.mjs from the repository's root")
  const [base, head] = argv
  if (base && !head) throw new Error("usage: node scripts/built.mjs [BASE HEAD]")
  const touched = base ? lines(git("diff", "--name-only", `${base}...${head}`, "--", "packages")) : null
  const present = base ? lines(git("diff", "--name-only", "--diff-filter=ACMR", `${base}...${head}`, "--", "packages")) : lines(git("ls-files", "packages"))
  // a package's build runs when anything in the package changes: a source
  // changed with the output left as it was ships the old build
  const inputs = (r) => (r.in === "package" ? [`packages/${r.pkg}`] : [...outputPaths(r), ...(r.copy ?? []).map((f) => `packages/${r.pkg}/${f}`)])
  const due = recipes.filter((r) => !touched || touched.some((f) => inputs(r).some((p) => under(f, p))))
  const problems = []
  if (touched) {
    for (const f of touched) if (fixed[f]) problems.push(`${f} is ${fixed[f]}; a pull request doesn't change it`)
  }
  for (const f of present) {
    if (!/\.(m?js|cjs)$/.test(f) || fixed[f]) continue
    if (recipes.some((r) => outputPaths(r).some((p) => under(f, p)))) continue
    if (minified(readFileSync(f, "utf8"))) problems.push(`${f} reads as minified, and no recipe in scripts/built.mjs builds it: add one on main first, so a reviewer can see what it is built from`)
  }
  for (const r of due) {
    console.log(`::group::${r.pkg}`)
    let found
    try {
      found = check(r)
    } catch (e) {
      found = [`${r.pkg}: ${e.message}`]
    }
    console.log("::endgroup::")
    problems.push(...found)
    console.log(found.length ? `${r.pkg}: ${found.length} problem(s)` : `${r.pkg}: what its recipe builds`)
  }
  for (const p of problems) console.log(`::error::${p}`)
  console.log(`${due.length} recipe(s) run, ${problems.length} problem(s)`)
  return problems.length ? 1 : 0
}

// run, not imported (scan tools import `minified`); compared as real paths,
// since a string compare of URLs misses /tmp's link or a space and would
// pass without checking anything
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)))
  } catch (e) {
    console.log(`::error::${e.message}`)
    process.exit(2)
  }
}
