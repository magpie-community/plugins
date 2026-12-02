import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { PLUGIN_ROOT } from "./sandbox.mjs";

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style"]);

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function kebabToCamel(str) {
  return str.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function camelToKebab(str) {
  return str.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function parseAttributes(attrStr) {
  const attrs = new Map();
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs.set(key, decodeHtmlEntities(val));
  }
  return attrs;
}

function createStyleProxy(el) {
  const map = new Map();

  function parseStyleAttr(str) {
    map.clear();
    if (!str) return;
    for (const part of String(str).split(";")) {
      const idx = part.indexOf(":");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) map.set(k.startsWith("--") ? k : k.toLowerCase(), v);
    }
  }

  if (el._attrs.has("style")) {
    parseStyleAttr(el._attrs.get("style"));
  }

  const syncAttr = () => {
    const css = Array.from(map.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join(";");
    if (css) el._attrs.set("style", css);
    else el._attrs.delete("style");
  };

  const api = {
    setProperty(k, v) {
      const key = k.startsWith("--") ? k : k.toLowerCase();
      if (v === undefined || v === null || v === "") map.delete(key);
      else map.set(key, String(v));
      syncAttr();
    },
    getPropertyValue(k) {
      const key = k.startsWith("--") ? k : k.toLowerCase();
      return map.get(key) || "";
    },
    removeProperty(k) {
      const key = k.startsWith("--") ? k : k.toLowerCase();
      const prev = map.get(key) || "";
      map.delete(key);
      syncAttr();
      return prev;
    },
    _syncFromAttr(val) {
      parseStyleAttr(val);
    },
  };

  return new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "cssText") {
        return Array.from(map.entries())
          .map(([k, v]) => `${k}:${v}`)
          .join(";");
      }
      if (typeof prop === "string") {
        return map.get(prop.startsWith("--") ? prop : camelToKebab(prop)) || "";
      }
      return undefined;
    },
    set(target, prop, val) {
      if (prop === "cssText") {
        parseStyleAttr(String(val || ""));
        syncAttr();
        return true;
      }
      if (typeof prop === "string") {
        const key = prop.startsWith("--") ? prop : camelToKebab(prop);
        if (val === undefined || val === null || val === "") map.delete(key);
        else map.set(key, String(val));
        syncAttr();
        return true;
      }
      target[prop] = val;
      return true;
    },
  });
}

class TextNode {
  constructor(ownerDocument, text = "") {
    this.ownerDocument = ownerDocument;
    this.nodeType = 3;
    this.nodeName = "#text";
    this._text = String(text);
    this.parentNode = null;
  }
  get textContent() {
    return this._text;
  }
  set textContent(v) {
    this._text = String(v ?? "");
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
}

class ElementNode {
  constructor(ownerDocument, tagName, attrs = new Map()) {
    this.ownerDocument = ownerDocument;
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this._attrs = attrs;
    this.childNodes = [];
    this.parentNode = null;
    this._listeners = new Map();
    this._value = attrs.has("value") ? attrs.get("value") : undefined;
    this.style = createStyleProxy(this);

    const self = this;
    this.classList = {
      add(...classes) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const c of classes) if (c) set.add(c);
        self.className = Array.from(set).join(" ");
      },
      remove(...classes) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const c of classes) set.delete(c);
        self.className = Array.from(set).join(" ");
      },
      toggle(cls, force) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const has = set.has(cls);
        const next = force !== undefined ? Boolean(force) : !has;
        if (next) set.add(cls);
        else set.delete(cls);
        self.className = Array.from(set).join(" ");
        return next;
      },
      contains(cls) {
        return self.className.split(/\s+/).filter(Boolean).includes(cls);
      },
    };

    this.dataset = new Proxy(
      {},
      {
        get(_, prop) {
          if (typeof prop !== "string") return undefined;
          return self._attrs.get(`data-${camelToKebab(prop)}`);
        },
        set(_, prop, val) {
          if (typeof prop !== "string") return false;
          self._attrs.set(`data-${camelToKebab(prop)}`, String(val ?? ""));
          return true;
        },
        deleteProperty(_, prop) {
          if (typeof prop !== "string") return false;
          self._attrs.delete(`data-${camelToKebab(prop)}`);
          return true;
        },
        ownKeys() {
          const keys = [];
          for (const k of self._attrs.keys()) {
            if (k.startsWith("data-")) keys.push(kebabToCamel(k.slice(5)));
          }
          return keys;
        },
        getOwnPropertyDescriptor(_, prop) {
          if (typeof prop === "string" && self._attrs.has(`data-${camelToKebab(prop)}`)) {
            return { enumerable: true, configurable: true };
          }
          return undefined;
        },
      },
    );
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get lastElementChild() {
    const ch = this.children;
    return ch[ch.length - 1] || null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const ch = this.parentNode.children;
    const idx = ch.indexOf(this);
    return idx >= 0 && idx + 1 < ch.length ? ch[idx + 1] : null;
  }

  get id() {
    return this._attrs.get("id") || "";
  }
  set id(v) {
    this._attrs.set("id", String(v ?? ""));
  }

  get className() {
    return this._attrs.get("class") || "";
  }
  set className(v) {
    const s = String(v ?? "").trim();
    if (s) this._attrs.set("class", s);
    else this._attrs.delete("class");
  }

  get title() {
    return this._attrs.get("title") || "";
  }
  set title(v) {
    this._attrs.set("title", String(v ?? ""));
  }

  get lang() {
    return this._attrs.get("lang") || "";
  }
  set lang(v) {
    this._attrs.set("lang", String(v ?? ""));
  }

  get type() {
    return this._attrs.get("type") || "";
  }
  set type(v) {
    this._attrs.set("type", String(v ?? ""));
  }

  get name() {
    return this._attrs.get("name") || "";
  }
  set name(v) {
    this._attrs.set("name", String(v ?? ""));
  }

  get content() {
    return this._attrs.get("content") || "";
  }
  set content(v) {
    this._attrs.set("content", String(v ?? ""));
  }

  get href() {
    return this._attrs.get("href") || "";
  }
  set href(v) {
    this._attrs.set("href", String(v ?? ""));
  }

  get src() {
    return this._attrs.get("src") || "";
  }
  set src(v) {
    this._attrs.set("src", String(v ?? ""));
  }

  get disabled() {
    return this._attrs.has("disabled");
  }
  set disabled(v) {
    if (v) this._attrs.set("disabled", "");
    else this._attrs.delete("disabled");
  }

  get hidden() {
    return this._attrs.has("hidden");
  }
  set hidden(v) {
    if (v) this._attrs.set("hidden", "");
    else this._attrs.delete("hidden");
  }

  get value() {
    if (this.tagName === "SELECT") {
      if (this._value !== undefined) return this._value;
      const opts = this.querySelectorAll("option");
      const sel = opts.find((o) => o.hasAttribute("selected")) || opts[0];
      return sel ? sel.value : "";
    }
    if (this.tagName === "OPTION") {
      return this._value !== undefined ? this._value : this.textContent;
    }
    return this._value !== undefined ? this._value : "";
  }
  set value(v) {
    this._value = String(v ?? "");
    if (this.tagName === "SELECT") {
      for (const opt of this.querySelectorAll("option")) {
        if (opt.value === this._value) opt._attrs.set("selected", "");
        else opt._attrs.delete("selected");
      }
    }
  }

  getAttribute(name) {
    const k = String(name).toLowerCase();
    return this._attrs.has(k) ? this._attrs.get(k) : null;
  }
  setAttribute(name, val) {
    const k = String(name).toLowerCase();
    this._attrs.set(k, String(val ?? ""));
    if (k === "style") this.style._syncFromAttr(val);
    if (k === "value") this._value = String(val ?? "");
  }
  removeAttribute(name) {
    const k = String(name).toLowerCase();
    this._attrs.delete(k);
    if (k === "style") this.style._syncFromAttr("");
  }
  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }

  appendChild(node) {
    if (!node) return node;
    if (node.nodeType === 11) {
      for (const ch of [...node.childNodes]) this.appendChild(ch);
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
    }
    return node;
  }

  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  replaceChildren(...nodes) {
    for (const ch of [...this.childNodes]) ch.parentNode = null;
    this.childNodes = [];
    for (const n of nodes) {
      if (typeof n === "string") this.appendChild(new TextNode(this.ownerDocument, n));
      else this.appendChild(n);
    }
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v) {
    for (const ch of [...this.childNodes]) ch.parentNode = null;
    this.childNodes = [];
    const s = String(v ?? "");
    if (s) this.appendChild(new TextNode(this.ownerDocument, s));
    if (this.tagName === "TITLE" && this.ownerDocument) {
      this.ownerDocument._titleText = s;
    }
  }

  get innerText() {
    return this.textContent;
  }
  set innerText(v) {
    this.textContent = v;
  }

  get innerHTML() {
    return this.childNodes
      .map((n) => (n.nodeType === 3 ? n.textContent : n.outerHTML))
      .join("");
  }
  set innerHTML(html) {
    for (const ch of [...this.childNodes]) ch.parentNode = null;
    this.childNodes = [];
    const frag = parseHtmlFragment(this.ownerDocument, String(html ?? ""));
    for (const ch of frag) {
      ch.parentNode = this;
      this.childNodes.push(ch);
    }
  }

  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = Array.from(this._attrs.entries())
      .map(([k, v]) => (v === "" ? k : `${k}="${v.replace(/"/g, "&quot;")}"`))
      .join(" ");
    const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
    if (VOID_TAGS.has(tag)) return open;
    return `${open}${this.innerHTML}</${tag}>`;
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  select() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  setSelectionRange() {}

  addEventListener(type, fn) {
    if (typeof fn !== "function") return;
    const list = this._listeners.get(type) || [];
    if (!list.includes(fn)) list.push(fn);
    this._listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(
      type,
      list.filter((f) => f !== fn),
    );
  }
  dispatchEvent(ev) {
    const event =
      typeof ev === "string"
        ? { type: ev }
        : ev && typeof ev === "object"
          ? ev
          : { type: String(ev) };
    if (!event.target) event.target = this;
    event.preventDefault ||= () => {};
    event.stopPropagation ||= () => {
      event._stopped = true;
    };

    let cur = this;
    while (cur) {
      event.currentTarget = cur;
      const listeners = cur._listeners?.get(event.type) || [];
      for (const fn of [...listeners]) {
        fn.call(cur, event);
      }
      if (event._stopped) break;
      cur = cur.parentNode;
    }
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", target: this });
  }

  matches(selector) {
    return matchesSelectorList(this, selector);
  }
  querySelector(selector) {
    return querySelectorAllFrom(this, selector, true)[0] || null;
  }
  querySelectorAll(selector) {
    return querySelectorAllFrom(this, selector, false);
  }
}

function matchesSimpleSelector(el, token) {
  if (!el || el.nodeType !== 1) return false;
  let rest = token.trim();
  if (!rest) return false;

  // Attribute selectors [...]
  const attrMatches = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner) => {
    attrMatches.push(inner.trim());
    return "";
  });

  // Tag prefix
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  // ID and classes
  const parts = rest.match(/[#.][a-zA-Z0-9_-]+/g) || [];
  const consumedLen = parts.reduce((acc, p) => acc + p.length, 0);
  if (consumedLen !== rest.length) return false;

  for (const p of parts) {
    if (p.startsWith("#")) {
      if (el.id !== p.slice(1)) return false;
    } else if (p.startsWith(".")) {
      if (!el.classList.contains(p.slice(1))) return false;
    }
  }

  for (const attrExpr of attrMatches) {
    const eqIdx = attrExpr.indexOf("=");
    if (eqIdx === -1) {
      if (!el.hasAttribute(attrExpr)) return false;
    } else {
      const k = attrExpr.slice(0, eqIdx).trim().toLowerCase();
      let v = attrExpr.slice(eqIdx + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (el.getAttribute(k) !== v) return false;
    }
  }

  return true;
}

function matchesComplexSelector(el, selector) {
  const parts = selector
    .trim()
    .replace(/\s*>\s*/g, " > ")
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return false;

  let idx = parts.length - 1;
  if (!matchesSimpleSelector(el, parts[idx])) return false;
  idx -= 1;

  let cur = el;
  while (idx >= 0) {
    if (parts[idx] === ">") {
      idx -= 1;
      cur = cur.parentNode;
      if (!cur || cur.nodeType !== 1 || !matchesSimpleSelector(cur, parts[idx])) return false;
      idx -= 1;
    } else {
      let found = false;
      let anc = cur.parentNode;
      while (anc && anc.nodeType === 1) {
        if (matchesSimpleSelector(anc, parts[idx])) {
          cur = anc;
          found = true;
          break;
        }
        anc = anc.parentNode;
      }
      if (!found) return false;
      idx -= 1;
    }
  }
  return true;
}

function matchesSelectorList(el, selector) {
  return String(selector)
    .split(",")
    .some((s) => matchesComplexSelector(el, s));
}

function querySelectorAllFrom(root, selector, firstOnly) {
  const results = [];
  const selectors = String(selector)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  function walk(node) {
    for (const ch of node.children || []) {
      if (selectors.some((s) => matchesComplexSelector(ch, s))) {
        results.push(ch);
        if (firstOnly) return true;
      }
      if (walk(ch) && firstOnly) return true;
    }
    return false;
  }

  walk(root);
  return results;
}

function parseHtmlFragment(doc, html) {
  const rootKids = [];
  const stack = [];
  let pos = 0;
  const len = html.length;

  function append(node) {
    if (stack.length > 0) {
      stack[stack.length - 1].appendChild(node);
    } else {
      rootKids.push(node);
    }
  }

  while (pos < len) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      const txt = decodeHtmlEntities(html.slice(pos));
      if (txt) append(new TextNode(doc, txt));
      break;
    }
    if (lt > pos) {
      const txt = decodeHtmlEntities(html.slice(pos, lt));
      if (txt) append(new TextNode(doc, txt));
    }

    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }
    if (html.startsWith("<!", lt)) {
      const gt = html.indexOf(">", lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) {
      append(new TextNode(doc, html.slice(lt)));
      break;
    }

    const inside = html.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (inside.startsWith("/")) {
      const closeTag = inside.slice(1).trim().toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tagName.toLowerCase() === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = inside.endsWith("/");
    const cleanInside = selfClosing ? inside.slice(0, -1).trim() : inside;
    const spIdx = cleanInside.search(/\s/);
    const tagName = (spIdx === -1 ? cleanInside : cleanInside.slice(0, spIdx)).toLowerCase();
    const attrStr = spIdx === -1 ? "" : cleanInside.slice(spIdx + 1);
    const attrs = parseAttributes(attrStr);
    const el = new ElementNode(doc, tagName, attrs);
    append(el);

    if (RAW_TEXT_TAGS.has(tagName) && !selfClosing) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = html.slice(pos);
      const m = closeRe.exec(rest);
      if (m) {
        const rawText = rest.slice(0, m.index);
        if (rawText) el.appendChild(new TextNode(doc, rawText));
        pos += m.index + m[0].length;
      } else {
        if (rest) el.appendChild(new TextNode(doc, rest));
        pos = len;
      }
      continue;
    }

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(el);
    }
  }

  return rootKids;
}

export function createDomEnvironment({
  url = "http://127.0.0.1:3489/",
  html = "<!doctype html><html><head></head><body></body></html>",
  origin = undefined,
  navigatorLanguage = "en-US",
  clipboardMode = "resolve",
  execCommandResult = true,
  fakeTimers = true,
  fetchInterceptor = null,
} = {}) {
  let disposed = false;
  let currentClipboardMode = clipboardMode;
  let currentExecCommandResult = execCommandResult;
  let currentFetchInterceptor = fetchInterceptor;
  let currentOrigin = origin;
  const clipboardWrites = [];
  const execCommands = [];
  const parentMessages = [];
  const navigations = [];
  const fetchLog = [];

  const docListeners = new Map();
  const winListeners = new Map();

  const doc = {
    nodeType: 9,
    visibilityState: "visible",
    hidden: false,
    activeElement: null,
    cookie: "",
    _titleText: "",
    documentElement: null,
    head: null,
    body: null,
    get title() {
      const t = this.head?.querySelector("title");
      return t ? t.textContent : this._titleText;
    },
    set title(v) {
      this._titleText = String(v ?? "");
      const t = this.head?.querySelector("title");
      if (t) t.textContent = this._titleText;
    },
    createElement(tag) {
      return new ElementNode(doc, String(tag));
    },
    createElementNS(_ns, tag) {
      return new ElementNode(doc, String(tag));
    },
    createTextNode(txt) {
      return new TextNode(doc, txt);
    },
    createDocumentFragment() {
      return new ElementNode(doc, "#fragment");
    },
    getElementById(id) {
      if (!this.documentElement) return null;
      return this.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      if (!this.documentElement) return null;
      if (sel.trim().toLowerCase() === "html") return this.documentElement;
      return this.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      if (!this.documentElement) return [];
      return this.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      if (!list.includes(fn)) list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
    dispatchEvent(ev) {
      const event = typeof ev === "string" ? { type: ev } : ev;
      for (const fn of [...(docListeners.get(event.type) || [])]) {
        fn.call(doc, event);
      }
      return true;
    },
    execCommand(cmd) {
      const captured = doc.activeElement?.value ?? "";
      execCommands.push({ cmd, text: captured });
      return Boolean(currentExecCommandResult);
    },
  };

  const parsedNodes = parseHtmlFragment(doc, html);
  const htmlEl = parsedNodes.find((n) => n.nodeType === 1 && n.tagName === "HTML") || new ElementNode(doc, "html");
  if (!parsedNodes.includes(htmlEl)) {
    for (const n of parsedNodes) htmlEl.appendChild(n);
  }
  doc.documentElement = htmlEl;
  doc.head = htmlEl.querySelector("head") || new ElementNode(doc, "head");
  doc.body = htmlEl.querySelector("body") || new ElementNode(doc, "body");
  if (!doc.head.parentNode) htmlEl.appendChild(doc.head);
  if (!doc.body.parentNode) htmlEl.appendChild(doc.body);

  let parsedUrl = new URL(url);
  const locationObj = {
    get href() {
      return parsedUrl.href;
    },
    set href(v) {
      parsedUrl = new URL(String(v), parsedUrl.href);
      navigations.push({ type: "href", url: parsedUrl.href });
    },
    get origin() {
      return parsedUrl.origin;
    },
    get protocol() {
      return parsedUrl.protocol;
    },
    get host() {
      return parsedUrl.host;
    },
    get hostname() {
      return parsedUrl.hostname;
    },
    get port() {
      return parsedUrl.port;
    },
    get pathname() {
      return parsedUrl.pathname;
    },
    get search() {
      return parsedUrl.search;
    },
    get hash() {
      return parsedUrl.hash;
    },
    replace(next) {
      const resolved = new URL(String(next), parsedUrl.href).href;
      navigations.push({ type: "replace", url: resolved });
      parsedUrl = new URL(resolved);
    },
    assign(next) {
      const resolved = new URL(String(next), parsedUrl.href).href;
      navigations.push({ type: "assign", url: resolved });
      parsedUrl = new URL(resolved);
    },
    reload() {
      navigations.push({ type: "reload", url: parsedUrl.href });
    },
  };

  // Timer management (supports deterministic fake timers & real timers with leak-free cleanup)
  let nextTimerId = 1;
  let virtualNow = 0;
  const timers = new Map();
  const realTimers = new Set();

  function vmSetTimeout(fn, delay = 0, ...args) {
    if (disposed) return 0;
    const ms = Math.max(0, Number(delay) || 0);
    if (!fakeTimers) {
      const id = globalThis.setTimeout(() => {
        realTimers.delete(id);
        if (!disposed) fn(...args);
      }, ms);
      realTimers.add(id);
      return id;
    }
    const id = nextTimerId++;
    timers.set(id, { id, type: "timeout", fn, args, delay: ms, nextRun: virtualNow + ms });
    return id;
  }

  function vmClearTimeout(id) {
    if (!fakeTimers) {
      globalThis.clearTimeout(id);
      realTimers.delete(id);
      return;
    }
    timers.delete(id);
  }

  function vmSetInterval(fn, delay = 0, ...args) {
    if (disposed) return 0;
    const ms = Math.max(1, Number(delay) || 1);
    if (!fakeTimers) {
      const id = globalThis.setInterval(() => {
        if (!disposed) fn(...args);
      }, ms);
      realTimers.add(id);
      return id;
    }
    const id = nextTimerId++;
    timers.set(id, { id, type: "interval", fn, args, delay: ms, nextRun: virtualNow + ms });
    return id;
  }

  function vmClearInterval(id) {
    if (!fakeTimers) {
      globalThis.clearInterval(id);
      realTimers.delete(id);
      return;
    }
    timers.delete(id);
  }

  const parentProxy = {
    postMessage(msg, targetOrigin) {
      parentMessages.push({ msg, targetOrigin });
    },
  };

  const navigatorObj = {
    language: navigatorLanguage,
    languages: [navigatorLanguage],
    clipboard: {
      async writeText(text) {
        clipboardWrites.push(String(text));
        if (currentClipboardMode === "reject") {
          const err = new Error("Clipboard write blocked in sandbox");
          err.name = "NotAllowedError";
          throw err;
        }
        if (typeof currentClipboardMode === "function") {
          return currentClipboardMode(text);
        }
      },
    },
  };

  async function vmFetch(input, init = {}) {
    if (disposed) throw new Error("DOM harness disposed");
    const resolvedUrl = new URL(String(input), locationObj.href).toString();
    const method = (init.method || "GET").toUpperCase();
    const headers = {};
    if (init.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v;
        });
      } else {
        for (const [k, v] of Object.entries(init.headers)) {
          headers[k] = v;
        }
      }
    }
    if (currentOrigin !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "origin")) {
      headers.Origin = currentOrigin;
    }

    const entry = { url: resolvedUrl, rawInput: String(input), method, headers, body: init.body };
    fetchLog.push(entry);

    const doRealFetch = () =>
      globalThis.fetch(resolvedUrl, {
        ...init,
        headers,
      });

    if (currentFetchInterceptor) {
      return currentFetchInterceptor({ ...entry, realFetch: doRealFetch });
    }
    return doRealFetch();
  }

  const sandboxGlobal = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    TypeError,
    RegExp,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Headers,
    Response,
    Request,
    AbortController,
    atob,
    btoa,
    escape,
    unescape,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    document: doc,
    location: locationObj,
    navigator: navigatorObj,
    parent: parentProxy,
    fetch: vmFetch,
    setTimeout: vmSetTimeout,
    clearTimeout: vmClearTimeout,
    setInterval: vmSetInterval,
    clearInterval: vmClearInterval,
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      if (!list.includes(fn)) list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
    dispatchEvent(ev) {
      const event = typeof ev === "string" ? { type: ev } : ev;
      for (const fn of [...(winListeners.get(event.type) || [])]) {
        fn.call(sandboxGlobal, event);
      }
      return true;
    },
    requestAnimationFrame(cb) {
      return vmSetTimeout(() => cb(virtualNow), 16);
    },
    cancelAnimationFrame(id) {
      vmClearTimeout(id);
    },
    getComputedStyle(el) {
      return el?.style || {};
    },
    queueMicrotask,
  };
  sandboxGlobal.window = sandboxGlobal;
  sandboxGlobal.self = sandboxGlobal;
  sandboxGlobal.top = parentProxy;
  sandboxGlobal.globalThis = sandboxGlobal;

  const vmContext = vm.createContext(sandboxGlobal);

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
      await new Promise((r) => globalThis.setTimeout(r, 0));
    }
  }

  async function advanceTime(ms) {
    if (!fakeTimers) {
      await new Promise((r) => globalThis.setTimeout(r, ms));
      await flushMicrotasks();
      return;
    }
    await flushMicrotasks(4);
    const target = virtualNow + ms;
    while (!disposed) {
      let nextTask = null;
      for (const t of timers.values()) {
        if (t.nextRun <= target) {
          if (!nextTask || t.nextRun < nextTask.nextRun || (t.nextRun === nextTask.nextRun && t.id < nextTask.id)) {
            nextTask = t;
          }
        }
      }
      if (!nextTask) break;
      virtualNow = nextTask.nextRun;
      if (nextTask.type === "timeout") {
        timers.delete(nextTask.id);
      } else {
        nextTask.nextRun = virtualNow + nextTask.delay;
      }
      nextTask.fn(...nextTask.args);
      await flushMicrotasks(4);
    }
    virtualNow = target;
  }

  async function waitFor(predicate, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => globalThis.setTimeout(r, 10));
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms`);
  }

  function sendHostMessage(data, { fromParent = true } = {}) {
    const ev = {
      type: "message",
      data,
      source: fromParent ? parentProxy : {},
      origin: "null",
    };
    sandboxGlobal.dispatchEvent(ev);
  }

  function setDocumentVisibility(state) {
    doc.visibilityState = state;
    doc.hidden = state === "hidden";
    doc.dispatchEvent({ type: "visibilitychange", target: doc });
  }

  function activeTimerCount() {
    return fakeTimers ? timers.size : realTimers.size;
  }

  function executeScript(code, filename = "inline.js") {
    return vm.runInContext(code, vmContext, { filename });
  }

  function dispose() {
    disposed = true;
    timers.clear();
    for (const id of realTimers) {
      globalThis.clearTimeout(id);
      globalThis.clearInterval(id);
    }
    realTimers.clear();
    docListeners.clear();
    winListeners.clear();
  }

  return {
    window: sandboxGlobal,
    document: doc,
    location: locationObj,
    fetchLog,
    parentMessages,
    clipboardWrites,
    execCommands,
    navigations,
    activeTimerCount,
    executeScript,
    sendHostMessage,
    setDocumentVisibility,
    setClipboardMode(mode) {
      currentClipboardMode = mode;
    },
    setExecCommandResult(res) {
      currentExecCommandResult = res;
    },
    setFetchInterceptor(fn) {
      currentFetchInterceptor = fn;
    },
    setOrigin(orig) {
      currentOrigin = orig;
    },
    flushMicrotasks,
    advanceTime,
    waitFor,
    dispose,
  };
}

export async function loadDashboard({
  url,
  origin = undefined,
  navigatorLanguage = "en-US",
  clipboardMode = "resolve",
  execCommandResult = true,
  fakeTimers = true,
  fetchInterceptor = null,
  headers = {},
} = {}) {
  const reqHeaders = { ...headers };
  if (origin !== undefined) reqHeaders.Origin = origin;

  const htmlResp = await globalThis.fetch(url, { headers: reqHeaders });
  if (!htmlResp.ok) {
    throw new Error(`Failed to fetch dashboard HTML (${htmlResp.status}) from ${url}`);
  }
  const html = await htmlResp.text();

  const env = createDomEnvironment({
    url,
    html,
    origin,
    navigatorLanguage,
    clipboardMode,
    execCommandResult,
    fakeTimers,
    fetchInterceptor,
  });

  // Load external <script src="..."> tags in DOM order using relative resolution against `url`
  const scriptEls = env.document.querySelectorAll("script");
  const loadedScripts = [];
  for (const s of scriptEls) {
    const src = s.getAttribute("src");
    if (!src) continue;
    const scriptUrl = new URL(src, url).toString();
    const jsResp = await globalThis.fetch(scriptUrl, { headers: reqHeaders });
    if (!jsResp.ok) {
      throw new Error(`Failed to fetch script ${src} (${jsResp.status}) at ${scriptUrl}`);
    }
    const jsCode = await jsResp.text();
    loadedScripts.push({ src, url: scriptUrl, headers: Object.fromEntries(jsResp.headers.entries()) });
    env.executeScript(jsCode, src);
  }

  await env.flushMicrotasks();
  return {
    ...env,
    html,
    htmlHeaders: Object.fromEntries(htmlResp.headers.entries()),
    loadedScripts,
  };
}

export async function loadBootPage({
  url = "http://127.0.0.1:3425/_magpie/plugin/testtok/",
  magpie = null,
  navigatorLanguage = "en-US",
  fakeTimers = true,
  fetchInterceptor = null,
} = {}) {
  const html = readFileSync(join(PLUGIN_ROOT, "page", "index.html"), "utf-8");
  const bootCode = readFileSync(join(PLUGIN_ROOT, "page", "boot.js"), "utf-8");

  const env = createDomEnvironment({
    url,
    html,
    navigatorLanguage,
    fakeTimers,
    fetchInterceptor,
  });
  if (magpie !== null) {
    env.window.magpie = magpie;
  }
  env.executeScript(bootCode, "page/boot.js");
  await env.flushMicrotasks();
  return env;
}
