import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = await readFile(new URL("../page/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../page/index.html", import.meta.url), "utf8");
const first = { title: "(进行中) BUG-修复登录", agent: "codex", key: "0123456789", updatedAt: 100, status: "进行中" };
const child = { ...first, kind: "subagent", key: "12345678", label: "Check", updatedAt: 500 };
const other = { ...first, agent: "opencode", key: "abcdef01", title: "(已完成) 新增按钮", status: "已完成" };

test("the packaged sidebar icon matches the offline plugin listing and page header", async () => {
  const { files, magpie } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const path = magpie.page.icon;
  assert.ok(files.includes(path));
  const svg = await readFile(new URL("../" + path, import.meta.url), "utf8");
  assert.equal(magpie.icon, "data:image/svg+xml;base64," + Buffer.from(svg.replace(/\r\n/g, "\n")).toString("base64"));
  assert.ok(html.includes('src="' + path.slice("page/".length) + '"'));
});

test("the page accepts earlier snapshots, sorts by timestamp and ignores malformed entries", () => {
  const context = {};
  runInNewContext(script, context);
  const rows = context.sessionsFrom([null, first, { ...other, updatedAt: 1e20 }, child]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, "subagent");
  assert.equal(rows[0].label, "Check");
  assert.equal(rows[1].kind, "main");
  assert.equal(rows[1].title, "BUG-修复登录");
  assert.equal(rows[1].id, "01234567");
});

test("search, task kind and agent combine, while status counts remain independent of the active status", () => {
  const context = {};
  runInNewContext(script, context);
  const rows = context.sessionsFrom([first, child, other]);
  const { matches, counts } = context.filterSessions(rows, { query: "", kind: "main", status: "已完成" });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].agent, "opencode");
  assert.equal(counts.get(""), 2);
  assert.equal(counts.get("进行中"), 1);
  const filter = { query: "Check BUG 1234", kind: "subagent", agent: "codex" };
  assert.equal(context.filterSessions(rows, filter).matches[0].key, child.key);
  assert.equal(context.filterSessions(rows, { ...filter, agent: "opencode" }).matches.length, 0);
});

test("the sandboxed page only loads local assets and never injects titles as HTML", () => {
  assert.doesNotMatch(script, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|innerHTML|eval)\b\s*[(=]|magpie\.read\(/);
  assert.doesNotMatch(html, /\bon\w+=|\b(?:src|href)="(?:https?:|\/\/)|<script(?! src=)/);
  assert.match(html, /src="_magpie\/bridge.js"/);
});

test("hidden views do not poll, identical snapshots do not redraw and failures retain the last view", () => {
  const nodes = new Map();
  const scripts = [];
  let visibility, pending;
  class Node {
    value = "";
    dataset = {};
    children = [];
    addEventListener(event, callback) { this[event] = callback; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    get lastElementChild() { return this.children.at(-1); }
    setAttribute() {}
    removeAttribute() {}
    remove() {}
  }
  const document = Object.assign(new Node(), {
    head: { append(item) { scripts.push(item); } },
    createElement() { return new Node(); },
    getElementById(id) {
      assert.ok(html.includes('id="' + id + '"'));
      if (!nodes.has(id)) nodes.set(id, new Node());
      return nodes.get(id);
    },
  });
  const context = {
    document, Option: Node,
    magpie: { visible: false, onVisibility(fn) { visibility = fn; } },
    setTimeout(fn) { pending = fn; return 1; },
    clearTimeout() { pending = null; },
  };
  runInNewContext(script, context);
  assert.equal(scripts.length, 0);
  visibility(true);
  assert.match(scripts[0].src, /^sessions\.generated\.js\?t=\d+$/);
  // Before the first reply there is no snapshot file yet.
  scripts[0].onerror();
  assert.equal(nodes.get("empty").hidden, false);
  assert.equal(nodes.get("filters").hidden, true);
  assert.match(nodes.get("hint").textContent, /Magpie.*回复/);
  pending();
  context.smartTitleSessions = [first];
  scripts[1].onload();
  assert.equal(nodes.get("empty").hidden, true);
  assert.equal(nodes.get("filters").hidden, false);
  const rendered = nodes.get("sessions").children;
  assert.equal(rendered.length, 1);
  pending();
  context.smartTitleSessions = [{ ...first }];
  scripts[2].onload();
  assert.equal(nodes.get("sessions").children, rendered);
  pending();
  scripts[3].onerror();
  assert.equal(nodes.get("notice").hidden, false);
  assert.equal(nodes.get("sessions").children, rendered);
  document.hidden = true;
  document.visibilitychange();
  assert.equal(pending, null);
  assert.equal(scripts.length, 4);
});
