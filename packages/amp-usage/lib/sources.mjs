import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, isAbsolute, posix, win32 } from "node:path";
import { projectThread, validThread } from "./parser.mjs";
import { fail, reasonOf, readJSON, writeJSON } from "./storage.mjs";

const exec = promisify(execFile);
// The names Amp may have. Amp installed from npm (@sourcegraph/amp) ships an
// amp.cmd shim on Windows, not an amp.exe (#2601).
export function ampNames(platform = process.platform) {
  return platform === "win32" ? ["amp.exe", "amp.cmd", "amp.bat"] : ["amp"];
}

// Where Amp may be: the configured path, else PATH, else Amp's own folders.
export function ampCandidates(
  configured = "",
  { env = process.env, home = homedir(), platform = process.platform } = {},
) {
  if (configured) return [configured];
  const windows = platform === "win32";
  const paths = windows ? win32 : posix;
  const names = ampNames(platform);
  const search = env.PATH || (windows ? env.Path : "") || "";
  const directories = [
    ...search.split(windows ? ";" : ":").filter(Boolean),
    paths.join(home, ".amp", "bin"),
    paths.join(home, ".local", "share", "amp", "bin"),
  ];
  return directories.flatMap((d) => names.map((n) => paths.join(d, n)));
}

export async function findAmp(configured = "", options = {}) {
  for (const path of ampCandidates(configured, options)) {
    try {
      await access(path);
      return path;
    } catch {}
  }
  throw fail(
    "ampNotFound",
    "Amp CLI not found. Install Amp and run amp login, or set ampPath in plugin options.",
  );
}
// The cmd.exe escaping algorithm is adapted from node-cross-spawn:
// https://github.com/moxystudio/node-cross-spawn/blob/master/lib/util/escape.js
// Copyright (c) 2018 Made With MOXY Lda
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
const cmdMeta = /([()\][%!^"`<>&|;, *?])/g;

function cmdArgument(value, doubleEscape) {
  let argument = String(value);
  if (/[\0\r\n]/.test(argument))
    throw new Error("a Windows command argument contains a line break or NUL");
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  argument = argument.replace(/(?=(\\+?)?)\1$/, "$1$1");
  argument = `"${argument}"`.replace(cmdMeta, "^$1");
  // npm's cmd-shim adds a second cmd expansion pass when forwarding %*.
  return doubleEscape ? argument.replace(cmdMeta, "^$1") : argument;
}

// How to start Amp. A .cmd or .bat on Windows goes through cmd.exe: Node and
// Bun refuse to spawn one directly (EINVAL, since the CVE-2024-27980 fix),
// and the plugin runs an executable the user named (#2601).
export function ampSpawnSpec(
  file,
  args,
  platform = process.platform,
  env = process.env,
) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file))
    return { file, args, options: {} };
  if (/[\0\r\n]/.test(file))
    throw new Error("a Windows command path contains a line break or NUL");
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const command = [
    win32.normalize(file).replace(cmdMeta, "^$1"),
    ...args.map((arg) => cmdArgument(arg, doubleEscape)),
  ].join(" ");
  return {
    file: env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${command}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  };
}

// Why an Amp command failed. A command that ran and failed has a numeric exit
// code; a spawn that never started (Amp is not there, or cannot be run) has
// none, and is not a login problem (#2601).
export function ampFailureReason(error) {
  if (error instanceof SyntaxError) return "ampInvalidJSON";
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return "ampTooLarge";
  if (error?.killed) return "ampTimeout";
  return typeof error?.code === "number" || error?.signal
    ? "ampFailed"
    : "ampSpawnFailed";
}

export async function runAmp(binary, args, timeout = 30_000) {
  try {
    const spec = ampSpawnSpec(binary, args);
    const pending = exec(spec.file, spec.args, {
      ...spec.options,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      killSignal: "SIGKILL",
      encoding: "utf8",
    });
    pending.child.stdin?.end();
    const { stdout } = await pending;
    return JSON.parse(stdout);
  } catch (e) {
    // The CLI's stderr may contain private server responses or credentials.
    switch (ampFailureReason(e)) {
      case "ampInvalidJSON":
        throw fail(
          "ampInvalidJSON",
          "Amp returned invalid JSON. Update Amp and try again.",
        );
      case "ampTooLarge":
        throw fail(
          "ampTooLarge",
          "An Amp thread export is too large to read; it was skipped.",
        );
      case "ampTimeout":
        throw fail("ampTimeout", "Amp command timed out. Try syncing again.");
      case "ampSpawnFailed":
        throw fail(
          "ampSpawnFailed",
          "Amp could not start. Check that Amp is installed and that ampPath points at it.",
        );
      default:
        throw fail(
          "ampFailed",
          "Amp command failed. Check amp login and network access in your terminal.",
        );
    }
  }
}
export function localDirs() {
  return [
    join(
      process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
      "amp",
      "threads",
    ),
  ];
}
export async function readLocal(dirs = localDirs(), { required = true } = {}) {
  const threads = new Map();
  const errors = [];
  for (const dir of dirs) {
    if (!isAbsolute(dir))
      throw fail(
        "localDirInvalid",
        "Thread directories must be absolute paths.",
      );
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      // Amp's own legacy directory is optional; a configured one is not.
      if (e.code !== "ENOENT") errors.push("localDirUnreadable");
      else if (required) errors.push("localDirMissing");
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const path = join(dir, entry.name);
      try {
        const st = await lstat(path);
        if (!st.isFile() || st.size > 32 * 1024 * 1024) throw new Error();
        const t = JSON.parse(await readFile(path, "utf8"));
        if (!validThread(t.id)) throw new Error();
        const projected = projectThread(t);
        if (
          threads.has(t.id) &&
          JSON.stringify(threads.get(t.id)) !== JSON.stringify(projected)
        ) {
          threads.set(t.id, null);
          errors.push("localThreadConflict");
        } else if (!threads.has(t.id)) threads.set(t.id, projected);
      } catch {
        errors.push("localThreadInvalid");
      }
    }
  }
  return {
    threads: [...threads.values()].filter(Boolean),
    errors,
    remaining: 0,
  };
}

export async function readCloud({
  dataDir,
  ampPath = "",
  run,
  maxExports = 20,
  now = Date.now,
} = {}) {
  const binary = run ? "amp" : await findAmp(ampPath);
  const invoke = run || ((args, ms) => runAmp(binary, args, ms));
  const deadline = now() + 60_000;
  const call = (args) => {
    const ms = Math.min(30_000, deadline - now());
    if (ms <= 0)
      throw fail(
        "ampBudget",
        "Amp sync time budget reached. Sync again to continue.",
      );
    return invoke(args, ms);
  };
  const indexPath = join(dataDir, "cloud-index.json");
  let index = await readJSON(indexPath, null);
  // Version 1 projections carry no sent times; export those threads again.
  if (index?.version !== 2 || typeof index.threads !== "object")
    index = { version: 2, threads: {} };
  // The last complete list, so a scan can stop paging at the first page with
  // nothing new: Amp lists the most recently updated threads first. A full
  // list once a day drops deleted threads.
  const known =
    typeof index.list?.threads === "object" &&
    now() - index.list.at < 86_400_000
      ? index.list.threads
      : null;
  const listed = new Map();
  let complete = false;
  for (let offset = 0; offset < 100_000; offset += 200) {
    const page = await call([
      "threads",
      "list",
      "--json",
      "--include-archived",
      "--limit",
      "200",
      "--offset",
      String(offset),
    ]);
    if (!Array.isArray(page))
      throw fail("ampListFormat", "Unexpected Amp thread list format.");
    let added = 0,
      changed = 0;
    for (const t of page) {
      if (
        !validThread(t?.id) ||
        typeof t.updated !== "string" ||
        !Number.isFinite(Date.parse(t.updated))
      )
        throw fail("ampListFormat", "Unexpected Amp thread metadata.");
      if (!listed.has(t.id)) added++;
      if (known?.[t.id] !== t.updated) changed++;
      listed.set(t.id, t.updated);
    }
    if (page.length < 200) {
      complete = true;
      break;
    }
    if (known && !changed) break;
    if (!added || offset + 200 >= 100_000)
      throw fail("ampListFormat", "Amp pagination did not finish.");
  }
  // A thread updated since it was last seen is newer than every one that was
  // not, so the merged list stays a sound place to stop next time.
  if (!complete)
    for (const [id, updated] of Object.entries(known))
      if (!listed.has(id)) listed.set(id, updated);
  index.list = {
    at: complete ? now() : index.list.at,
    threads: Object.fromEntries(listed),
  };
  const threads = [],
    errors = [];
  let exported = 0,
    remaining = 0;
  // Oldest changed threads first; successful exports advance their own checkpoint.
  const order = [...listed]
    .map(([id, updated]) => ({ id, updated }))
    .sort((a, b) => a.updated.localeCompare(b.updated));
  for (const meta of order) {
    const file = join(dataDir, "cloud", `${meta.id}.json`);
    let cached = null;
    try {
      cached = await readJSON(file, null);
    } catch {
      /* Re-export a damaged projection. */
    }
    if (index.threads[meta.id] !== meta.updated || !cached) {
      if (exported >= maxExports || now() >= deadline) remaining++;
      else {
        exported++;
        try {
          const raw = await call(["threads", "export", meta.id]);
          if (raw?.id !== meta.id)
            throw fail(
              "ampExportMismatch",
              "Amp export returned a different thread.",
            );
          cached = projectThread(raw);
          await writeJSON(file, cached);
          index.threads[meta.id] = meta.updated;
          await writeJSON(indexPath, index);
        } catch (e) {
          errors.push(reasonOf(e));
        }
      }
    }
    // An export that failed or must wait still leaves the last good copy, so
    // its records keep settling.
    if (!cached) continue;
    if (cached.id !== meta.id) {
      errors.push("cacheMismatch");
      delete index.threads[meta.id];
      continue;
    }
    threads.push(cached);
  }
  await writeJSON(indexPath, index);
  return { threads, errors, remaining, listed: listed.size, exported };
}
