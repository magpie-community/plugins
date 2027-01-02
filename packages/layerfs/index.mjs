// Pure-native LayerFS v2.0+ workspaces for coding agents: instead of each agent
// copying a project tree to work on it, agents share one durable, content-
// addressed Store (`LAYERFS_ROOT` / `options.layerfsRoot`) and work through
// stable mounted filesystem paths or zero-mount headless Store calls. Forking a
// branch for a parallel agent copies no file bytes; a checkpoint stores only
// changed FastCDC chunks. Requires `layerfs` >= 2.0.0 (`LayerfsBinaryNotFoundError`
// if absent). Arguments are JSON Schema, so the package needs no dependency.
import {
  MAX_INLINE_BYTES, checkBranch, checkInnerPath, checkProject, checkSourceDir,
  createBackend, enforceOutputBudget, storeHasProjectsOnDisk,
} from "./layerfs.mjs"
import { resolvePagePort, startPageService } from "./page-service.mjs"

const str = (v, name) => {
  if (typeof v !== "string" || !v) throw new Error(`${name} is a non-empty string`)
  return v
}
const opt = (v, name, dflt) => (v === undefined || v === "" ? dflt : str(v, name))

const callingAgent = (ctx) => {
  const a = ctx?.agent
  return typeof a === "string" && a.trim() ? a.trim().slice(0, 40) : ""
}

// ---- the page's live channel: the host's own service ---------------------
// The service starts once per plugin instance, at load, store or no store:
// the installed page jumps its frame to it (or through magpie.page.service's
// forward), and a WebKit frame whose jump is refused keeps showing
// "Connecting…" for good. With no store on disk it serves the page's empty
// state and builds no NativeBackend, so nothing is written under LAYERFS_ROOT
// until a tool call creates the first project. Failed binds retry with
// bounded backoff across host handovers without keeping an otherwise finished
// host alive.

export const LayerfsTools = async (ctx = {}, options = {}) => {
  let backendPromise
  const backend = () => (
    backendPromise ??= createBackend(process.env, options).catch((err) => {
      backendPromise = undefined
      throw err
    })
  )
  const execEnabled = () =>
    options?.exec === true ||
    process.env.LAYERFS_EXEC === "1" ||
    process.env.MAGPIE_LAYERFS_EXEC === "1"
  const budgetOpts = () => ({
    maxInlineBytes: options?.maxInlineBytes ?? MAX_INLINE_BYTES,
    ...(options?.spillDir ? { spillDir: options.spillDir } : {}),
  })

  const call = async (fn) => {
    const b = await backend()
    const out = await fn(b)
    return enforceOutputBudget(out, budgetOpts())
  }

  let service = null
  let starting = null
  let retryTimer = null
  let retryDelay = 1000
  const retry = () => {
    if (retryTimer || service?.server.listening) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      ensureService().catch(() => { /* the page never blocks a tool */ })
    }, retryDelay)
    retryTimer.unref?.()
    retryDelay = Math.min(retryDelay * 2, 30000)
  }

  const empty = () => ({ projects: [], events: [], generatedAt: new Date().toISOString() })
  const pageBackend = {
    trajectory: async () => {
      if (!storeHasProjectsOnDisk(process.env, options)) return empty()
      return (await backend()).trajectory()
    },
  }

  const ensureService = () => {
    if (service?.server.listening) return Promise.resolve()
    if (starting) return starting
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    starting = (async () => {
      const candidate = startPageService({ backend: pageBackend, port: resolvePagePort(options) })
      const stopped = () => {
        if (service !== candidate || candidate.server.listening) return
        service = null
        retry()
      }
      candidate.server.once("close", stopped)
      candidate.server.on("error", stopped)
      if (!await candidate.listening || !candidate.server.listening) {
        retry()
        return
      }
      service = candidate
      retryDelay = 1000
    })().catch(() => {
      retry()
    }).finally(() => {
      starting = null
    })
    return starting
  }
  ensureService().catch(() => { /* no service: tools are untouched */ })
  const mutate = call

  return {
    tool: {
      provision: {
        description:
          "Gives the agent a native LayerFS workspace for a project branch and answers the mounted filesystem path to work in (or provisions a headless Store branch when mode is \"headless\"). " +
          "The first provision of a project imports the source directory the caller passes — source is required, there is no default — as its initial Layer; " +
          "later provisions of the same branch answer the same path without copying the tree again (source is then ignored). " +
          "Pass the directory the user chose for this project: the host application's config directory, credential stores (.ssh, .aws, .gnupg), the home directory and the plugin's own store are refused as sources, " +
          "and secret-shaped files in the tree (.env*, private keys, .git internals) never enter the store — .git is excluded by default so merge rules never corrupt Git metadata. " +
          "Work in the returned path, then save progress with the checkpoint tool. " +
          "Only the returned path is persistent — work anywhere else, including the host's /tmp, is outside LayerFS management; " +
          "exec binds TMPDIR, XDG_CACHE_HOME and SQLITE_SCRATCH_DIR to private native scratch directories that are never captured in checkpoints.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name, e.g. website" },
            branch: { type: "string", description: "branch to work on (default main)" },
            source: { type: "string", description: "the directory the user chose for this project; imported when the project is first created, ignored afterwards" },
            mode: { type: "string", enum: ["mounted", "headless"], description: "workspace mode: mounted filesystem path (default when OS mounts are available, falling back cleanly to headless inside unprivileged containers) or headless Store branch" },
          },
          required: ["project", "source"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          if (args.source === undefined) throw new Error(
            "source is required: the directory to import when the project is first created — pass the directory the user chose for this project")
          const source = checkSourceDir(str(args.source, "source"), { configDir: ctx.directory })
          const mode = args.mode === "headless" ? "headless" : "mounted"
          const modeExplicit = args.mode === "mounted" || args.mode === "headless"
          return mutate((b) => b.provision(project, branch, source, callingAgent(callCtx), { configDir: ctx.directory, mode, modeExplicit }))
        },
      },
      checkpoint: {
        description:
          "Saves the mounted workspace's current state as a deduplicated checkpoint on its branch: only FastCDC chunks the Store has not seen are written. " +
          "Answers the commit id and the added / modified / deleted counts with the new-bytes and saved-bytes accounting.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch the workspace belongs to (default main)" },
            message: { type: "string", description: "what this checkpoint did" },
          },
          required: ["project"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          return mutate((b) => b.checkpoint(project, branch, opt(args.message, "message", ""), callingAgent(callCtx)))
        },
      },
      fork: {
        description:
          "Forks a branch of a project for a parallel agent. A fork is an O(1) pointer at an existing checkpoint: it copies no file bytes and is ready immediately, " +
          "where copying the tree for another agent costs the whole tree's size and time. Provision the new branch to mount its workspace path, or operate on it headlessly via file.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "the new branch's name" },
            from: { type: "string", description: "branch to fork from (default main)" },
          },
          required: ["project", "branch"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(str(args.branch, "branch"))
          const from = checkBranch(opt(args.from, "from", "main"))
          return mutate((b) => b.fork(project, branch, from, callingAgent(callCtx)))
        },
      },
      merge: {
        description:
          "Performs a 3-way branch merge from one branch into another (or into a new branch) and refreshes any open mount on the target branch. " +
          "Guarded against silent uncommitted-overlay data loss (#1749) and nested merge-unit drops (#1590): refuses if involved open workspaces carry dirty uncommitted changes unless autoCommitDirty is true.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "target branch merged into (default main)" },
            from: { type: "string", description: "source branch merged from" },
            into: { type: "string", description: "optional new branch name to write the merged result into" },
            message: { type: "string", description: "merge commit message" },
            units: { type: "array", items: { type: "string" }, description: "optional directory prefixes merged as atomic units (nested parent/child units are refused)" },
            autoCommitDirty: { type: "boolean", description: "checkpoint dirty open workspaces on the involved branches before merging (default false)" },
          },
          required: ["project", "from"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const from = checkBranch(str(args.from, "from"))
          const into = args.into === undefined || args.into === "" ? undefined : checkBranch(str(args.into, "into"))
          const units = Array.isArray(args.units) ? args.units : undefined
          return mutate((b) => b.merge(project, branch, from, {
            into,
            units,
            message: opt(args.message, "message", ""),
            autoCommitDirty: args.autoCommitDirty === true,
            agent: callingAgent(callCtx),
          }))
        },
      },
      publish: {
        description:
          "Publishes a branch's head as main's new state (a Layer), so the work every agent did on that branch becomes what new work forks from. " +
          "Guarded: main's current head must be in the branch's history, so a publish can only move main forward; if main has newer checkpoints the branch never saw, " +
          "the publish is refused and says so. Pass force: true only to overwrite deliberately; the result then reports overwrote and the previous main head.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch to publish to main" },
            force: { type: "boolean", description: "overwrite main even if it has checkpoints the branch never saw (default false)" },
          },
          required: ["project", "branch"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(str(args.branch, "branch"))
          return mutate((b) => b.publish(project, branch, { force: args.force === true, agent: callingAgent(callCtx) }))
        },
      },
      file: {
        description:
          "Executes headless content-addressed Store operations (read, stat, write, apply, glob, grep, diff) directly on a project branch with zero kernel mount required. " +
          "Oversized outputs over 4,096 bytes spill losslessly to a private local JSON file and return a compact summary with spillPath.",
        args: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["read", "stat", "write", "apply", "glob", "grep", "diff"], description: "headless Store operation to run" },
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "target branch (default main)" },
            path: { type: "string", description: "path inside the project for read, stat, write, glob, grep, or diff" },
            content: { type: "string", description: "file text content for write" },
            changes: { type: "array", items: { type: "object" }, description: "batch operations list for apply (write, edit, mkdir, rm, cp, mv)" },
            patchContent: { type: "string", description: "unified diff text for apply" },
            pattern: { type: "string", description: "glob or grep pattern" },
            from: { type: "string", description: "comparison branch or commit for diff (default main)" },
            fixed: { type: "boolean", description: "literal text match for grep" },
            ignoreCase: { type: "boolean", description: "case-insensitive match for grep" },
            message: { type: "string", description: "commit message for write or apply" },
            limit: { type: "number", description: "maximum lines or entries returned" },
          },
          required: ["op", "project"],
        },
        async execute(args, callCtx) {
          const op = str(args.op, "op")
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const payload = { ...args, project, branch, agent: callingAgent(callCtx) }
          if (op === "write" || op === "apply") return mutate((b) => b.fileOp(op, payload))
          return call((b) => b.fileOp(op, payload))
        },
      },
      restore: {
        description:
          "Exports or restores a project branch's committed tree to a filesystem destination directory. " +
          "When overwrite is true on an existing Git working tree, restores tracked project files while leaving any destination .git metadata untouched.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch to export or restore (default main)" },
            destination: { type: "string", description: "destination directory on disk" },
            overwrite: { type: "boolean", description: "allow restoring into an existing non-empty directory while preserving .git (default false)" },
          },
          required: ["project", "destination"],
        },
        async execute(args) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const destination = str(args.destination, "destination")
          return call((b) => b.restore(project, destination, {
            branch,
            overwrite: args.overwrite === true,
            configDir: ctx.directory,
          }))
        },
      },
      close: {
        description:
          "Cooperatively closes and unmounts a branch's workspace (verifying zero wedged mounts remain) and optionally compacts dead bytes in the underlying Store. " +
          "Refuses to drop dirty uncommitted overlay changes unless commit: true or discard: true is passed.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch whose workspace to close (default main)" },
            commit: { type: "boolean", description: "checkpoint dirty changes before unmounting (default false)" },
            discard: { type: "boolean", description: "discard uncommitted overlay changes when unmounting (default false)" },
            compact: { type: "boolean", description: "run store compact after unmounting (default false)" },
            message: { type: "string", description: "checkpoint message when commit is true" },
          },
          required: ["project"],
        },
        async execute(args, callCtx) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          return mutate((b) => b.closeWorkspace(project, branch, {
            commit: args.commit === true,
            discard: args.discard === true,
            compact: args.compact === true,
            message: opt(args.message, "message", ""),
            agent: callingAgent(callCtx),
          }))
        },
      },
      exec: {
        description:
          "Runs a shell command inside a branch's provisioned workspace and checkpoints whatever it changed as one commit: run, test, fix, all captured in the branch's history. " +
          "DISABLED by default: the command runs with the plugin host's privileges, and the host serves these tools to remote callers holding a gateway key, so a shell is not something a model key should silently become. " +
          "It runs only when the user has opted in — the plugin's \"exec\" option set to true, or the exec switch in the host's environment. " +
          "A command that changes nothing commits nothing. A failing command's changes are still checkpointed (history can be rewound), and its exit code, stdout and stderr are returned. " +
          "Only the workspace path is persistent: the command runs with TMPDIR, XDG_CACHE_HOME and SQLITE_SCRATCH_DIR redirected into off-mount native scratch directories, " +
          "which checkpoint and publish never capture, and files written to the host's real /tmp are likewise outside LayerFS management. " +
          "The timeout is capped at 55 seconds, the tools budget.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch whose workspace to run in (default main)" },
            command: { type: "string", description: "the shell command to run in the workspace" },
            message: { type: "string", description: "checkpoint message (default: the command itself)" },
            timeoutMs: { type: "number", description: "timeout in milliseconds (default 50000, capped at 55000)" },
          },
          required: ["project", "command"],
        },
        async execute(args, callCtx) {
          if (!execEnabled()) throw new Error(
            "layerfs_exec is disabled by default: it runs shell commands with the plugin host's privileges, and these tools are reachable by any caller holding a gateway key. " +
            "To enable it, the user sets the plugin's \"exec\" option to true in the host's plugin options, or turns on the exec switch in the plugin host's environment (see the package's README), and restarts the host.")
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const command = str(args.command, "command")
          const message = args.message === undefined ? "" : str(args.message, "message")
          const timeoutMs = args.timeoutMs === undefined ? 50000 : Number(args.timeoutMs) || 50000
          return mutate((b) => b.exec(project, branch, command, message, timeoutMs, callingAgent(callCtx)))
        },
      },
      history: {
        description:
          "Lists a branch's checkpoints, newest first: commit id, message, time, file count and the logical size of the tree at that point, " +
          "plus how many new bytes that checkpoint actually stored. The history is shared and durable: any agent can read what every other agent committed.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch to read (default main)" },
            limit: { type: "number", description: "how many checkpoints to return (default 20)" },
          },
          required: ["project"],
        },
        async execute(args) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const limit = args.limit === undefined ? 20 : Math.max(1, Math.min(200, Number(args.limit) || 20))
          return call((b) => b.history(project, branch, limit))
        },
      },
      resolve: {
        description:
          "Resolves a logical LayerFS location to a real filesystem path without copying anything: the mounted workspace path for a project branch, " +
          "or one file inside it, with the checkpoint that path currently answers for and, for a file, its content hash and size. " +
          "Use it to find where a branch lives before reading or handing the path to another tool.",
        args: {
          type: "object",
          properties: {
            project: { type: "string", description: "LayerFS project name" },
            branch: { type: "string", description: "branch to resolve (default main)" },
            path: { type: "string", description: "a file path inside the workspace, relative to its root" },
          },
          required: ["project"],
        },
        async execute(args) {
          const project = checkProject(str(args.project, "project"))
          const branch = checkBranch(opt(args.branch, "branch", "main"))
          const inner = args.path === undefined || args.path === "" ? "" : checkInnerPath(str(args.path, "path"))
          return call((b) => b.resolve(project, branch, inner))
        },
      },
      status: {
        description:
          "Reports the native LayerFS engine version, Store root, Plane-0 partition, projects and branches held, active mounts, and storage accounting: " +
          "the logical bytes of checkpoints against the bytes the deduplicated Store actually occupies, and the ratio between them.",
        args: { type: "object", properties: {} },
        async execute() {
          return call((b) => b.status())
        },
      },
    },
  }
}
