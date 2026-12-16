// In-process stand-ins for google-colab-cli, gcloud ADC login, and an
// OpenAI-compatible engine. Nothing here talks to Google.
import { EventEmitter } from "node:events"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
export const LOGIN_URL = "https://accounts.google.com/o/oauth2/auth?client_id=fake&token_usage=remote&redirect_uri=https://sdk.cloud.google.com/applicationdefaultauthcode.html"

export function fakeAdc(email = "user@example.com") {
  return {
    type: "authorized_user",
    client_id: "fake-colab-tests.apps.googleusercontent.com",
    client_secret: "fake-not-a-secret",
    refresh_token: "fake-refresh-not-a-google-token",
    quota_project_id: "fake-project",
    email,
  }
}

export function fakeGcloudChild({ onCode }) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}
  child.killed = false
  child.stdin = {
    write(chunk) {
      const code = String(chunk).trim()
      void Promise.resolve(onCode(code)).then(() => {
        child.emit("close", 0)
      }, (error) => {
        child.stderr.emit("data", String(error.message || error))
        child.emit("close", 1)
      })
      return true
    },
    end() {},
    on() { return child.stdin },
  }
  child.kill = () => {
    child.killed = true
    child.emit("close", 1)
  }
  queueMicrotask(() => {
    child.stderr.emit("data", `Go to the following link in your browser:\n\n    ${LOGIN_URL}\n\nEnter authorization code: `)
  })
  return child
}

export async function fakeEngine({ models = ["session-qwen"], reply = "hello from colab" } = {}) {
  const seen = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8")
      let json
      try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
      seen.push({ method: req.method, path: url.pathname, json, headers: req.headers })
      if (req.method === "GET" && url.pathname.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model" })) }))
        return
      }
      if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
        if (json?.stream) {
          res.writeHead(200, { "content-type": "text/event-stream" })
          res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })}\n\n`)
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({
          id: "chatcmpl-fake",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
        }))
        return
      }
      res.writeHead(404)
      res.end("nope")
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    baseURL: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())),
  }
}

export function fakeCli({
  email = "ada@example.com",
  usage = "Compute Unit balance: 42.5 CU\nRate: 1.07 CU/h\n",
  engine,
  engineUp = false,
  bootstrapReady = true,
  bootstrapMs = 0,
} = {}) {
  const calls = []
  const sessions = new Map()
  const adcWrites = []
  const execStdin = []

  return {
    calls,
    sessions,
    adcWrites,
    execStdin,
    email,
    LOGIN_URL,
    envBase: { ...process.env },
    colabBin: "/fake/colab",
    spawn() {
      const child = new EventEmitter()
      child.kill = () => {}
      child.unref = () => {}
      child.on = () => child
      return child
    },
    spawnReaper(payload) {
      calls.push({ op: "reaper", session: payload.session, stateFile: payload.stateFile })
      return process.pid
    },
    spawnLogin(profile) {
      calls.push({ op: "login", profile: profile.name, cloudsdkConfig: profile.cloudsdkConfig, adcFile: profile.adcFile })
      return fakeGcloudChild({
        onCode: async (code) => {
          if (code !== "ok-code") throw new Error("bad code")
          await mkdir(profile.cloudsdkConfig, { recursive: true })
          await writeFile(profile.adcFile, JSON.stringify(fakeAdc(email), null, 2), { mode: 0o600 })
          adcWrites.push(profile.adcFile)
        },
      })
    },
    async whoami(profile) {
      calls.push({ op: "whoami", profile: profile.name, cloudsdkConfig: profile.cloudsdkConfig })
      return email
    },
    async usageText(profile) {
      calls.push({ op: "usage", profile: profile.name, cloudsdkConfig: profile.cloudsdkConfig })
      return usage
    },
    async sessions(profile) {
      calls.push({ op: "sessions", profile: profile.name, cloudsdkConfig: profile.cloudsdkConfig })
      const list = [...(sessions.get(profile.slug) ?? [])]
      // google-colab-cli's own lines (commands/session.py _format_session_line)
      return list.length
        ? list.map((n) => `[${n}] gpu-t4-s-fake | Hardware: NVIDIA T4 | Shape: Standard | Variant: GPU`).join("\n") + "\n"
        : "[colab] No active sessions found on server.\n"
    },
    async createSession(profile, { gpu, name } = {}) {
      const session = name || profile.sessionName
      calls.push({ op: "new", profile: profile.name, session, gpu, cloudsdkConfig: profile.cloudsdkConfig })
      const set = sessions.get(profile.slug) ?? new Set()
      set.add(session)
      sessions.set(profile.slug, set)
      return session
    },
    async stopSession(profile, name) {
      calls.push({ op: "stop", profile: profile.name, session: name, cloudsdkConfig: profile.cloudsdkConfig })
      sessions.get(profile.slug)?.delete(name)
    },
    async exec(profile, session, code) {
      execStdin.push(code)
      calls.push({ op: "exec", profile: profile.name, session, cloudsdkConfig: profile.cloudsdkConfig })
      const isProbe = /MAGPIE_COLAB_NEED_ENGINE/.test(code) && !/huggingface|llama_cpp|OLLAMA_HOST/.test(code)
      if (isProbe) {
        return engineUp
          ? { stdout: "MAGPIE_COLAB_READY 18080\n", stderr: "" }
          : { stdout: "MAGPIE_COLAB_NEED_ENGINE nothing on 18080\n", stderr: "" }
      }
      await new Promise((resolve) => setTimeout(resolve, bootstrapMs))
      if (!bootstrapReady) {
        // bootstrap.py exits 1, so `colab exec` does too
        throw Object.assign(new Error("/fake/colab exec failed"), {
          status: 500,
          code: "cli",
          stdout: "MAGPIE_COLAB_NEED_ENGINE install skipped in fixture\n",
          stderr: "",
        })
      }
      return { stdout: "MAGPIE_COLAB_READY 18080\n", stderr: "" }
    },
    async openTunnel() {
      if (!engine?.baseURL) throw new Error("fake cli has no engine")
      return engine.baseURL
    },
  }
}

