// magpie-community/plugins#86: a Go request to /v1/generate said the
// user's home as the working directory, outside a git repository, whatever
// folder the agent worked in. The folder and the repository are the
// agent's as magpie tells them (x-magpie-work-dir, percent-encoded, and
// x-magpie-work-git), which go to no vendor; untold, the config is the
// CLI's in the user's home, as before.
import { afterEach, expect, test } from "bun:test"
import { homedir } from "node:os"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

const finish = JSON.stringify({ type: "finish", finishReason: "stop", totalUsage: { inputTokens: 3, outputTokens: 1 } })

function setUp() {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    sent.push({ path, headers: new Headers(init.headers), body: init.body })
    if (path === "/v1/generate") return new Response(JSON.stringify({ type: "text-delta", text: "hi" }) + "\n" + finish + "\n")
    if (path.startsWith("/provider/")) return Response.json({ choices: [] })
    return new Response("", { status: 404 })
  }
  return sent
}

async function ask(plan, place, messages = [{ role: "user", content: "hi" }], path = "chat/completions") {
  const hooks = await CommandCodePlugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k", metadata: { plan } }))
  const headers = {}
  if (place.dir !== undefined) headers["x-magpie-work-dir"] = place.dir
  if (place.git !== undefined) headers["x-magpie-work-git"] = place.git
  if (place.elsewhere) headers["x-magpie-caller-elsewhere"] = "1"
  return opts.fetch(`https://api.commandcode.ai/provider/v1/${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages }),
  })
}

const config = (sent) => JSON.parse(sent.find((s) => s.path === "/v1/generate").body).config

test("a Go request says the agent's folder and repository as magpie tells them (#86)", async () => {
  const dir = "C:\\Users\\me\\My Proj 中文 & <x>"
  let sent = setUp()
  expect((await ask("Go", { dir: encodeURIComponent(dir), git: "yes" })).status).toBe(200)
  expect(config(sent)).toMatchObject({ workingDir: dir, isGitRepo: true })
  for (const s of sent) {
    expect(s.headers.has("x-magpie-work-dir")).toBe(false)
    expect(s.headers.has("x-magpie-work-git")).toBe(false)
  }
  sent = setUp()
  await ask("Go", { dir: encodeURIComponent("/Users/me/notes"), git: "no" })
  expect(config(sent)).toMatchObject({ workingDir: "/Users/me/notes", isGitRepo: false })
  // a folder whose repository magpie doesn't know isn't said to be one
  sent = setUp()
  await ask("Go", { dir: encodeURIComponent("/srv/x") })
  expect(config(sent)).toMatchObject({ workingDir: "/srv/x", isGitRepo: false })
  // untold: the CLI's own config outside a project; a git word alone
  // means nothing
  sent = setUp()
  await ask("Go", { git: "yes" })
  expect(config(sent)).toMatchObject({ workingDir: homedir(), isGitRepo: false })
})

test("magpie's word on the folder goes to no vendor on the Provider API either", async () => {
  const sent = setUp()
  await ask("Pro", { dir: "%2Fx", git: "no", elsewhere: true })
  const p = sent.find((s) => s.path.startsWith("/provider/"))
  expect(p.headers.has("x-magpie-work-dir")).toBe(false)
  expect(p.headers.has("x-magpie-work-git")).toBe(false)
  expect(p.headers.has("x-magpie-caller-elsewhere")).toBe(false)
})

const slug = (sent) => sent.find((s) => s.path === "/v1/generate").headers.get("x-project-slug")
const says = (system, user = "hi") => [
  { role: "system", content: `You help.\n${system}` },
  { role: "user", content: user },
]

test("a request from this computer goes as it did, whatever its agent says of its system", async () => {
  for (const messages of [undefined, says(" - Platform: freebsd\n - Is a git repository: true\nYour working directory is /elsewhere.")]) {
    let sent = setUp()
    await ask("Go", { dir: encodeURIComponent("/srv/app"), git: "no" }, messages)
    expect(config(sent)).toMatchObject({ workingDir: "/srv/app", isGitRepo: false, environment: process.platform })
    expect(slug(sent)).toBe("app")
    sent = setUp()
    await ask("Go", {}, messages)
    expect(config(sent)).toMatchObject({ workingDir: homedir(), isGitRepo: false, environment: process.platform })
    expect(slug(sent)).toBe(_internal.projectSlug())
  }
})

// A request from another computer is always told its own folder and system
// (jian_man58203 on X).
test("a request from another computer is told its own folder and system", async () => {
  const windows = "C:\\Users\\ann\\app"
  const status = "gitStatus: This is the git status at the start of the conversation.\n\nCurrent branch: main\n"
  for (const [dir, git, system, want, name] of [
    [windows, "yes", " - Platform: win32", [windows, true, "win32"], "app"],
    // its path says the system
    ["C:/Users/ann/app", undefined, "", ["C:/Users/ann/app", false, "win32"], "app"],
    ["/Users/ann/app", undefined, "", ["/Users/ann/app", false, "darwin"], "app"],
    ["/home/ann/app", "no", "", ["/home/ann/app", false, "linux"], "app"],
    ["/root", undefined, "", ["/root", false, "linux"], "root"],
    ["/mnt/c/Users/ann/app", undefined, "", ["/mnt/c/Users/ann/app", false, "linux"], "app"],
    // what it says wins over the shape of the path
    ["/Users/ann/app", undefined, "OS Version: Linux 6.6.87.2", ["/Users/ann/app", false, "linux"], "app"],
    // none named, and one only its own computer can find
    [undefined, undefined, "", ["/", false, "linux"], "root"],
    [undefined, undefined, " - Platform: darwin", ["/", false, "darwin"], "root"],
    [undefined, undefined, " - Platform: win32", ["C:\\", false, "win32"], "root"],
    ["~/app", undefined, "", ["/", false, "linux"], "root"],
    ["app", undefined, "", ["/", false, "linux"], "root"],
    // its git status and branch say a repository, a plain no says none
    ["/srv/app", undefined, status, ["/srv/app", true, "linux"], "app"],
    ["/srv/app", "no", status, ["/srv/app", false, "linux"], "app"],
    // said in words, which magpie doesn't read
    [undefined, undefined, "Your working directory is /work/proj.", ["/work/proj", false, "linux"], "proj"],
    [undefined, undefined, "The current working directory is `C:\\Users\\Ann Lee\\app`.", ["C:\\Users\\Ann Lee\\app", false, "win32"], "app"],
    [undefined, undefined, "The working directory is unknown.", ["/", false, "linux"], "root"],
  ]) {
    const sent = setUp()
    // a user's words aren't the agent's
    await ask("Go", { dir: dir && encodeURIComponent(dir), git, elsewhere: true }, says(system, "Platform: win32\nYour working directory is /etc."))
    const { workingDir, isGitRepo, environment } = config(sent)
    const about = JSON.stringify([dir, git, system])
    expect([about, workingDir, isGitRepo, environment]).toEqual([about, ...want])
    expect([about, slug(sent)]).toEqual([about, name])
    for (const s of sent) {
      for (const h of s.headers.keys()) expect(h.startsWith("x-magpie-")).toBe(false)
      expect(String(s.body)).not.toContain(homedir())
    }
  }
})

test("Claude Code's environment in a user's turn is another computer's agent's own", async () => {
  const sent = setUp()
  const reminder = "<system-reminder>\n# Environment\n - Primary working directory: C:\\app\n - Platform: win32\n</system-reminder>"
  await ask("Go", { dir: encodeURIComponent("C:\\app"), elsewhere: true }, says("", reminder))
  expect(config(sent)).toMatchObject({ workingDir: "C:\\app", isGitRepo: false, environment: "win32" })
})

test("a decision question from another computer is told its own folder too", async () => {
  let sent = setUp()
  await ask("Pro", { elsewhere: true }, undefined, "systemone")
  expect(sent.find((s) => s.path.endsWith("/systemone")).headers.get("x-project-slug")).toBe("root")
  sent = setUp()
  await ask("Pro", {}, undefined, "systemone")
  expect(sent.find((s) => s.path.endsWith("/systemone")).headers.get("x-project-slug")).toBe(_internal.projectSlug())
})

test("the system an agent says is read as Node names it", () => {
  for (const [text, want] of [
    ["", undefined],
    [" - Primary working directory: /x\n - Platform: darwin\n - Shell: zsh\n - OS Version: Darwin 25.2.0", "darwin"],
    [" - Platform: win32\r\n - OS Version: Windows 11 Pro 10.0.26200", "win32"],
    ["OS Version: macos\nShell: /bin/zsh", "darwin"],
    ["* OS Version: Linux 6.6.87.2-microsoft-standard-WSL2", "linux"],
    ["OS: Ubuntu 24.04", "linux"],
    [" - Platform: linux\n- Platform: Windows builds are made on the box", "linux"],
    ["Platform: any", undefined],
  ])
    expect([text, _internal.systemSaid(text)]).toEqual([text, want])
})
