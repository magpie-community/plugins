// vendor/hashes.js
var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
}
var atitle = (title) => title ? `"${title}" ` : "";
function anumber(n, title = "") {
  if (typeof n !== "number")
    throw new TypeError(atitle(title) + "expected number, got " + typeof n);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
  return n;
}
function abytes(value, length, title = "") {
  if (isBytes(value) && (length === void 0 || value.length === length))
    return value;
  if (length !== void 0)
    anumber(length, "length");
  const bytes = isBytes(value);
  const ofLen = length !== void 0 ? ` of length ${length}` : "";
  const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
  const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
  if (!bytes)
    throw new TypeError(message);
  throw new RangeError(message);
}
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new TypeError("expected hash wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
  if (h.outputLen < 1 || h.blockLen < 1)
    throw new Error("hash blockLen / outputLen must be >= 1");
}
var aobject = (value, label) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
};
var aopts = (value, label) => {
  aobject(value, label);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`"${label}" expected plain object`);
  if (Object.hasOwn(value, "__proto__"))
    throw new TypeError(`"${label}.__proto__" is not allowed`);
};
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("hash was destroyed");
  if (checkFinished && instance.finished)
    throw new Error("digest() was already called");
}
function aoutput(out, instance) {
  abytes(out, void 0, "output");
  const min = instance.outputLen;
  if (!(out.length >= min)) {
    throw new RangeError('"output" expected length >= ' + min);
  }
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
function checkOpts(defaults, opts, title = "opts") {
  aopts(defaults, "defaults");
  if (opts !== void 0)
    aopts(opts, title);
  const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
  return merged;
}
function createHasher(hashCons, info = {}) {
  if (typeof hashCons !== "function")
    throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
  info = checkOpts({}, info, "info");
  const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
  const tmp = hashCons(void 0);
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.canXOF = tmp.canXOF;
  hashC.create = (opts) => hashCons(opts);
  Object.assign(hashC, info);
  return Object.freeze(hashC);
}
var oidNist = (suffix) => ({
  // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
  // Larger suffix values would need base-128 OID encoding and a different length byte.
  oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
});
var _HMAC = class {
  constructor(hash, key) {
    __publicField(this, "oHash");
    __publicField(this, "iHash");
    __publicField(this, "blockLen");
    __publicField(this, "outputLen");
    __publicField(this, "canXOF", false);
    __publicField(this, "finished", false);
    __publicField(this, "destroyed", false);
    ahash(hash);
    abytes(key, void 0, "key");
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("expected Hash instance");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf) {
    aexists(this);
    this.iHash.update(buf);
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const buf = out.subarray(0, this.outputLen);
    this.iHash.digestInto(buf);
    this.oHash.update(buf);
    this.oHash.digestInto(buf);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to || (to = Object.create(Object.getPrototypeOf(this), {}));
    const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.canXOF = canXOF;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
var hmac = /* @__PURE__ */ (() => {
  const hmac_ = ((hash, key, message) => new _HMAC(hash, key).update(message).digest());
  hmac_.create = (hash, key) => new _HMAC(hash, key);
  return hmac_;
})();
var fromNumH = (n) => n / 2 ** 32 | 0;
var fromNumL = (n) => n >>> 0;
function setU64FromNum(view, byteOffset, n, isLE) {
  const h = fromNumH(n);
  const l = fromNumL(n);
  view.setUint32(byteOffset, isLE ? l : h, isLE);
  view.setUint32(byteOffset + 4, isLE ? h : l, isLE);
}
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
var HashMD = class {
  constructor(blockLen, outputLen, padOffset, isLE) {
    __publicField(this, "blockLen");
    __publicField(this, "outputLen");
    __publicField(this, "canXOF", false);
    __publicField(this, "padOffset");
    __publicField(this, "isLE");
    __publicField(this, "buffer");
    __publicField(this, "view");
    __publicField(this, "finished", false);
    __publicField(this, "length", 0);
    __publicField(this, "pos", 0);
    __publicField(this, "destroyed", false);
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    let processed = false;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        processed = true;
        continue;
      }
      buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
        processed = true;
      }
    }
    this.length += data.length;
    if (processed)
      this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    buffer.fill(0, pos);
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      buffer.fill(0);
    }
    setU64FromNum(view, blockLen - 8, this.length * 8, isLE);
    this.process(view, 0);
    this.roundClean();
    const oview = out === buffer ? view : createView(out);
    const len = this.outputLen;
    const outLen = len / 4;
    const state = this.get();
    if (len % 4 || outLen > state.length)
      throw new Error("invalid outputLen");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneIntoMeta(to) {
    const { buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (pos)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var SHA2_32B = class extends HashMD {
  constructor(outputLen, IV) {
    super(64, outputLen, 8, false);
    __publicField(this, "A", 0);
    __publicField(this, "B", 0);
    __publicField(this, "C", 0);
    __publicField(this, "D", 0);
    __publicField(this, "E", 0);
    __publicField(this, "F", 0);
    __publicField(this, "G", 0);
    __publicField(this, "H", 0);
    this.A = IV[0] | 0;
    this.B = IV[1] | 0;
    this.C = IV[2] | 0;
    this.D = IV[3] | 0;
    this.E = IV[4] | 0;
    this.F = IV[5] | 0;
    this.G = IV[6] | 0;
    this.H = IV[7] | 0;
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  _cloneInto(to) {
    (to || (to = new this.constructor())).set(...this.get());
    return this._cloneIntoMeta(to);
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.destroyed = true;
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var _SHA256 = class extends SHA2_32B {
  constructor() {
    super(32, SHA256_IV);
  }
};
var sha256 = /* @__PURE__ */ createHasher(
  () => new _SHA256(),
  /* @__PURE__ */ oidNist(1)
);

// src/crypto.js
function utf8(text) {
  const out = new Uint8Array(text.length * 3);
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 55296 && cp <= 56319) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 56320 && lo <= 57343) {
        cp = 65536 + (cp - 55296 << 10) + lo - 56320;
        i++;
      } else cp = 65533;
    } else if (cp >= 56320 && cp <= 57343) cp = 65533;
    if (cp < 128) {
      out[at++] = cp;
      continue;
    }
    if (cp < 2048) out[at++] = 192 | cp >> 6;
    else {
      if (cp < 65536) out[at++] = 224 | cp >> 12;
      else {
        out[at++] = 240 | cp >> 18;
        out[at++] = 128 | cp >> 12 & 63;
      }
      out[at++] = 128 | cp >> 6 & 63;
    }
    out[at++] = 128 | cp & 63;
  }
  return out.subarray(0, at);
}
function hex(bytes) {
  let out = "";
  for (const n of bytes) out += n.toString(16).padStart(2, "0");
  return out;
}
function validKey(key) {
  return typeof key === "string" && /^[0-9a-f]{64}$/.test(key);
}
function keyBytes(key) {
  if (!validKey(key)) throw new Error("guard_key_missing");
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(key.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function sign(key, text) {
  return hex(hmac(sha256, keyBytes(key), utf8(text)));
}
function scopedSigner(key, prefix) {
  const base = hmac.create(sha256, keyBytes(key)).update(utf8(prefix));
  return (text) => hex(base.clone().update(utf8(text)).digest());
}
function digest(text) {
  return hex(sha256(utf8(text)));
}
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// src/policy.js
var PROOF = "__nero_company_guard";
var TASK_NAME_LIMIT = 65536;
var TOKEN_PREFIX = "[[NERO_ORG_";
function normalPrompt(s) {
  return typeof s === "string" ? s.replace(/\r\n/g, "\n").trim() : "";
}
function directive(prompt) {
  const first = normalPrompt(prompt).split("\n", 1)[0];
  if (first.length > 600) return null;
  const m = /^(本轮允许原名|本次允许原名|本轮不脱敏|本次不脱敏|允许原名|不脱敏|联网核查|互联网核查|互联核查)\s*[:：]\s*(.+)$/.exec(first);
  if (!m) return null;
  const names = m[2].replace(/[。.]$/, "").split(/[；;、]/).map((s) => s.trim());
  if (!names.length || names.length > 32 || names.some((s) => !validName(s) || /^(所有|全部|任何|all|\*)$/i.test(s) || /[\n<>?？!！]/.test(s))) return null;
  return { mode: /核查$/.test(m[1]) ? "public_lookup" : "original", names: [...new Set(names)] };
}
function identity(body) {
  const c = body && body.client_metadata;
  if (!c || typeof c !== "object") return null;
  let m = c["x-codex-turn-metadata"] || c;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  const ok = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(x);
  if (!m || !ok(m.thread_id) || !ok(m.turn_id) || m.thread_source !== "user") return null;
  return { thread: m.thread_id, turn: m.turn_id };
}
function taskSession(body, ctx) {
  if (!["local", "magpie-key"].includes(ctx?.origin) || ctx?.agent !== "codex" || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(ctx?.session || "")) return null;
  const c = body?.client_metadata;
  let m = c?.["x-codex-turn-metadata"] || c;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  if (m && typeof m !== "object") return null;
  if (m?.thread_source && !["user", "agent_created_thread"].includes(m.thread_source)) return null;
  if (m?.thread_id && m.thread_id !== ctx.session) return null;
  return ctx.session;
}
function readProof(proof, body, key, ctx) {
  if (!proof || typeof proof.payload !== "string" || proof.payload.length > 2 * 1024 * 1024 || !same((ctx?.sign || sign)(key, proof.payload), proof.mac)) return null;
  let p;
  try {
    p = JSON.parse(proof.payload);
  } catch {
    return null;
  }
  if (p.v === 1 && proof.payload.length > 12e3) return null;
  const id = identity(body), now = Date.now();
  if (!Number.isFinite(p.expires) || p.expires <= now || p.expires > now + 15e3) return null;
  const session = taskSession(body, ctx);
  const task = p.v === 2 && p.scope === "session_task" && !!session && p.thread === session;
  if (!task && (!id || p.v !== 1 || p.thread !== id.thread || p.turn !== id.turn)) return null;
  if (!["original", "public_lookup"].includes(p.mode) || !Array.isArray(p.names) || p.names.length > (task ? TASK_NAME_LIMIT : 32) || p.names.some((n) => !validName(n))) return null;
  return p;
}
function validName(s) {
  return typeof s === "string" && s.length >= 2 && s.length <= 120 && !/^\s|\s$/.test(s) && /[A-Za-z\u00c0-\u024f\u3400-\u9fff]/.test(s) && !/[\x00-\x1f]/.test(s) && !s.includes(TOKEN_PREFIX);
}
function configuredNames(options) {
  const out = [];
  for (const c of options.companies || []) {
    if (typeof c === "string") out.push(c);
    else if (c && typeof c === "object") {
      out.push(c.name);
      if (Array.isArray(c.aliases)) out.push(...c.aliases);
    }
  }
  if (out.length > 512 || out.some((n) => !validName(n))) throw new Error("invalid_company_options");
  return [...new Set(out)];
}
function expandAllowed(names, options) {
  const out = new Set(names);
  for (const c of options.companies || []) {
    if (!c || typeof c !== "object") continue;
    const group = [c.name, ...Array.isArray(c.aliases) ? c.aliases : []];
    if (group.some((n) => out.has(n))) {
      for (const n of group) if (validName(n)) out.add(n);
    }
  }
  return out;
}
function environmentText(s) {
  const t = s.trim();
  return t.startsWith("<environment_context>") || t.startsWith("<environment_info>") || t.startsWith("# AGENTS.md instructions for ");
}
function webTool(name) {
  return ["web.run", "web__run", "functions.web__run", "mcp__codex_apps__search_service__web_search", "mcp__codex_apps__search_service__search", "mcp__codex_apps__search_service__browse"].includes(name);
}
var LEGAL_NAME = /[\u3400-\u9fffA-Za-z0-9０-９（(][\u3400-\u9fffA-Za-z0-9０-９（）()·&．.\-]{1,79}?(?:股份有限公司|有限责任公司|有限公司|股份公司|集团公司)/;
var ENGLISH_KIND = /(?:Co\.,?[ \t]+Ltd\.?|Corporation|Corp\.?|Incorporated|Inc\.?|Limited|Ltd\.?|LLC|L\.L\.C\.|PLC|GmbH)/.source.replace(/\\.|Limited|[A-Za-z]/g, (value) => value === "Limited" ? "L[Ii][Mm][Ii][Tt][Ee][Dd]" : value.length === 1 ? `[${value.toUpperCase()}${value.toLowerCase()}]` : value);
var KIND_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司|股份公司|集团公司|集团|公司)$/;
var GENERIC_PARTS = /(?:非上市|拟上市|非公众|供应商|交易对手|发行人|保荐人|可比|其他|任何|所有|全部|上述|相关|目标|项目|主体|企业|真实|实际|一般|普通|外部|内部|境内|境外|国内|国外|上市|公众|有限|股份|母子|集团|关联|同控|控股|参股|全资|被投|投资|持股|合作|客户|这家|那家|本|贵|该|各|某|母|子|孙)/g;
var FIELD_DESCRIPTION = /的(?:公司|集团)$|避免|当作|当成|没有|并非|不是|是否|能否|不能|不应|不要|只对|仅对|包含|保留|保护|替换|脱敏|识别|显示|看到|查看|核实|确认|表示|说明|继续|启动|存在|属于|涉及|上传|下载|配置|插件|页面|功能|工具|规则|名称|原名|本轮|本次|字段|提示词|样本|包括|以及|而非|等非|某个|某家|一家|一个|哪些|这些|这种|这类|用于|构成|均以|通过|提供的/;
var cleanName = (name) => name.replace(/^.*(?:映射最初包含|另查到|单独归入)/, "").replace(/^(?:(?:请帮我|帮我|请|查询|核查|分析|关于|公司名为|客户为|供应商为|交易对手为|以及|来自))+/, "");
var genericName = (name) => name.replace(KIND_SUFFIX, "").replace(GENERIC_PARTS, "") === "";
var SENTENCE_BOUNDARY = /^(?:为(?:了)?(?:进一步)?(?:提升|规范)|(?:本|该|此)项目(?:拟|将|计划)?由(?:公司|发行人|其)?(?:全资|控股)?子公司|(?:本|该|此)(?:项目|次|公司|企业)[\u3400-\u9fff]{0,24}?(?:主体|单位|对象|客户|供应商|交易对手)(?:为|是)(?:持有)?|(?:以下|上述)关于|于[\u3400-\u9fff]{1,24}?(?:时|前|后)在)/;
var NUMBER_BOUNDARY = /^(?:[（(](?:[0-9０-９]{1,6}|[一二三四五六七八九十百千零〇]{1,8})[）)]|[0-9０-９]{1,6}[．.])(?=[\u3400-\u9fffA-Za-z])/;
var ROLE_CLAUSE = /(?:供应商|客户|交易对手|签约方|合作方|采购方|承包方|中标人|招标人|用人单位|收款方|付款方|(?:运营|签约|实施|责任)主体|服务提供者|服务提供商|主办单位|承办单位)(?:名称)?(?:为|是|系)/;
var DEFINITION = /^[（(](?:以下简称|下称|简称|以下统称|「)/;
var REGISTRATION_NOTE = /^(?:[（(]?[于於][\u3400-\u9fff]{2,16}(?:注册|註冊)成立[的之](?:獲豁免|获豁免)?|成立[為为](?:獲豁免|获豁免))有限公司$/;
var RELATION = /(?:隶属于|包括但不限于|是指|指由|旗下·|服务提供者|开发者和运营者|(?:本协议|本政策|本合同|本平台)(?:是由|由|为)|(?:服务|平台|合伙企业|本公司|子公司|附屬公司|APP|即|業務更新|业务更新)由|(?:我们|我司|您|贵公司)与)/g;
function proseName(raw, before, after) {
  let name = raw;
  if (/^[）)]/.test(after)) {
    let depth = 0;
    for (let i = raw.length - 1; i >= 0; i--) {
      if (/[）)]/.test(raw[i])) depth++;
      else if (/[（(]/.test(raw[i])) {
        if (!depth) {
          name = raw.slice(i + 1);
          break;
        }
        depth--;
      }
    }
  }
  if (/(?:有限公司|有限责任公司|股份公司|集团公司)$/.test(before))
    name = name.replace(/^(?:以及|及|与|或|與)/, "");
  name = name.replace(/^(?:19|20)[0-9]{2}年(?:[0-9]{1,2}月(?:[0-9]{1,2}日)?)?/, "");
  const role = ROLE_CLAUSE.exec(name);
  if (role) name = name.slice(role.index + role[0].length);
  else {
    let start = 0;
    for (const marker of name.matchAll(RELATION)) start = marker.index + marker[0].length;
    name = name.slice(start);
  }
  name = name.replace(/^指提供.{1,16}服务的主体/, "");
  if (/[”」』]$/.test(before) || DEFINITION.test(after))
    name = name.replace(/^指/, "");
  if (/^(?:旗下|的下属)/.test(after)) name = name.replace(/^[^是]*是/, "");
  if (/^(?:运营|提供|开发|承办|承担|负责|生产|制造|建设|承建|主办|组织|承保)/.test(after))
    name = name.replace(/^(?:由|.*(?:项目|活动|产品|网站|应用|软件|工程|业务|系统|游)由)/, "");
  if (/^(?:签署|签订|签约|共同签|共同订立|共同缔结|达成|开展|合作)/.test(after))
    name = name.replace(/^(?:与|我们和|我司和|双方与|本公司与)/, "");
  if (DEFINITION.test(after) && /[）)]$/.test(before))
    name = name.replace(/^(?:与|由)/, "");
  if (DEFINITION.test(after)) name = name.replace(/^(?:我們於|我们于)/, "");
  return name;
}
function linkedSubject(left, relation, after) {
  const subject = /(?:^|[\s，。；：、·,;:"“”「」【】])([\u3400-\u9fffA-Za-z0-9０-９（）()]{2,24})$/.exec(left)?.[1];
  if (!subject || !validName(subject) || genericName(subject) || FIELD_DESCRIPTION.test(subject) || /^(?:我们|我方|对方|双方|该|此|上述|以下|他们|这些|它们|这家|那家|这款|这项|编号|序号|型号|第[0-9０-９])|^(?:其|本)?(?:公司|集团|官网|网站|品牌|服务|产品|平台|应用|软件|商标|用户|员工|供应商|经销商|业务|业务部门|合作伙伴|总部|团队)$|[0-9０-９](?:元|万元|亿元|年|月|日|号|条|款|件|家)$/.test(subject)) return null;
  if (relation === "\u662F" && /^旗下/.test(after) && /品牌|站点|门店|服务|产品|平台/.test(after)) return subject;
  if (relation === "\u65D7\u4E0B\xB7" || relation === "\u662F\u6307" && subject.endsWith("\u96C6\u56E2")) return subject;
  if (relation.endsWith("\u96B6\u5C5E\u4E8E") && (/^旗下/.test(after) || BRAND_FRAGMENT.test(subject))) return subject;
  if (relation === "\u7531" && /^(?:开发|运营)/.test(after) && /(?:APP|App|app|[0-9]人游)$/.test(subject)) return subject;
  if ((relation === "\uFF08" || relation === "(") && /^[）)]/.test(after) && /^[0-9]{1,5}[A-Z]{2,8}$/.test(subject)) return subject;
  return null;
}
var BRAND_FRAGMENT = new RegExp(namePattern([
  "58\u540C\u57CE",
  "\u4E94\u516B\u540C\u57CE",
  "58\u5230\u5BB6",
  "58\u540C\u9547",
  "58\u6570\u79D1",
  "58\u901F\u8FD0",
  "58\u7231\u623F",
  "58\u5B89\u5C45\u5BA2",
  "58\u96C6\u56E2",
  "\u5317\u4EAC58\u4FE1\u606F\u6280\u672F",
  "360\u96C6\u56E2",
  "\u5947\u864E360",
  "360\u5B89\u5168\u79D1\u6280",
  "360\u653F\u4F01\u5B89\u5168",
  "360\u6570\u5B57\u5B89\u5168",
  "360\u6570\u79D1",
  "360\u6578\u79D1",
  "360\u91D1\u878D",
  "360\u9C81\u5927\u5E08",
  "360\u9B6F\u5927\u5E2B",
  "51\u4FE1\u7528\u5361",
  "51\u793E\u4FDD",
  "51\u5BB6\u5EAD\u7BA1\u5BB6",
  "51\u7C73\u591A\u591A",
  "36\u6C2A",
  "21\u4E16\u7EAA\u4E0D\u52A8\u4EA7",
  "21\u4E16\u7EAA\u7ECF\u6D4E\u62A5\u9053",
  "21\u4E16\u7EAA\u6559\u80B2\u96C6\u56E2",
  "21\u4E16\u7D00\u6559\u80B2\u96C6\u5718",
  "263\u4E91\u901A\u4FE1",
  "263\u7F51\u7EDC\u901A\u4FE1",
  "\u521B\u84DD253",
  "2345\u7F51\u5740\u5BFC\u822A",
  "2345\u7F51\u7EDC\u79D1\u6280",
  "101\u8D1D\u8003",
  "56\u89C6\u9891",
  "37\u6E38\u620F",
  "37\u7F51\u6E38",
  "37\u624B\u6E38",
  "37\u4E92\u5A31",
  "4399\u6E38\u620F",
  "4399\u5C0F\u6E38\u620F",
  "4399\u7F51\u7EDC",
  "9377\u6E38\u620F",
  "19196\u624B\u6E38",
  "39\u5065\u5EB7\u7F51",
  "39\u4E92\u8054\u7F51\u533B\u9662",
  "1\u836F\u7F51",
  "1\u53F7\u836F\u7F51",
  "1\u836F\u57CE",
  "1\u53F7\u4F1A\u5458\u5E97",
  "1688\u4E25\u9009",
  "1919\u9152\u7C7B\u76F4\u4F9B",
  "7\u5929\u9152\u5E97",
  "7\u5929\u8FDE\u9501\u9152\u5E97",
  "7\u5929\u4F18\u54C1",
  "7\u5206\u751C",
  "99\u65C5\u9986",
  "6\u4EBA\u6E38\u65C5\u884C\u7F51",
  "361\u5EA6\u56FD\u9645",
  "361\u5EA6\u570B\u969B"
]));
function brandedName(raw, before, field = false) {
  if (/[A-Za-z]/.test(raw)) return null;
  const hasMarker = /[0-9０-９]|五八同城/.test(raw);
  const separated = hasMarker ? "" : /(?:^|[\n\r|：:"“《、，,;；])\s*([0-9０-９]{1,5}[ 　])$/.exec(before)?.[1] || "";
  if (!hasMarker && !separated) return null;
  const name = separated + raw;
  const view = name.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248)).replace(/^(\d+)[ 　](?=[\u3400-\u9fff])/, "$1");
  const hit = BRAND_FRAGMENT.exec(view);
  if (!hit || separated && hit.index || /[0-9]$/.test(view.slice(0, hit.index))) return null;
  const tail = view.slice(hit.index + hit[0].length);
  if (field && tail && LEGAL_NAME.exec(view)?.[0] !== view) return null;
  if (/[0-9]|查询|搜索|显示|发布|推荐|招聘|订单|住宿费|与|向|来自|客户为|供应商为|交易对手|以下简称|^(?:和|为|在|上|及|由|的|等|旗下)/.test(tail)) return null;
  const prefix = name.slice(0, hit.index);
  if (/(?:编号|序号|型号|第|金额|价格|人民币|[0-9０-９][.．])$/.test(prefix)) return null;
  const head = cleanName(chineseNameTail(prefix.replace(/^[（(][一二三四五六七八九十百千零〇]{1,8}[）)]/, ""))).replace(SENTENCE_BOUNDARY, "").replace(/^.*(?:我们和|与|签约主体为|签约方为|合作方为|实施方为|供应商为|客户为|交易对手为|委托|支付给|采购自|销售给)/, "");
  if (!/^[\u3400-\u9fff]{0,10}$/.test(head) || FIELD_DESCRIPTION.test(head) || /(?:代码|共计|截至|住了|入住|连续)$/.test(head)) return null;
  return head + name.slice(hit.index);
}
function chineseNameTail(name) {
  if (/[A-Za-z]/.test(name)) return name;
  let after = 0;
  for (const marker of name.matchAll(/[0-9０-９]+(?:[.．\-‐‑‒–—－−]+)?|[\-‐‑‒–—－−]+/g)) after = marker.index + marker[0].length;
  let depth = 0;
  for (let i = 0; i < after; i++) {
    if (/[（(]/.test(name[i])) depth++;
    else if (/[）)]/.test(name[i])) depth = Math.max(0, depth - 1);
  }
  if (depth) {
    let end = after;
    for (; end < name.length && depth; end++) {
      if (/[（(]/.test(name[end])) depth++;
      else if (/[）)]/.test(name[end])) depth--;
    }
    if (depth) return "";
    after = end;
  }
  return after ? name.slice(after) : name;
}
function legalCandidate(raw, before = "", protectedNames = /* @__PURE__ */ new Set(), after = "") {
  if (protectedNames.has(raw.toLowerCase())) return { name: raw, source: "configured", boundaries: [] };
  if (REGISTRATION_NOTE.test(raw)) return null;
  const core = proseName(raw, before, after);
  if (core !== raw && LEGAL_NAME.exec(core)?.[0] === core && !genericName(core)) {
    const parsed = parseLegalName(core, "", protectedNames);
    if (parsed) return { ...parsed, boundaries: [.../* @__PURE__ */ new Set(["sentence_prefix", ...parsed.boundaries])] };
  }
  return parseLegalName(raw, before, protectedNames);
}
function parseLegalName(raw, before, protectedNames) {
  if (protectedNames.has(raw.toLowerCase())) return { name: raw, source: "configured", boundaries: [] };
  const brand = brandedName(raw, before);
  if (brand) return { name: brand, source: "automatic", brand: true, boundaries: [] };
  let name = cleanName(raw);
  const boundaries = name !== raw ? ["sentence_prefix"] : [];
  const complete = (value) => {
    const m = LEGAL_NAME.exec(value);
    return m?.[0] === value && !genericName(value);
  };
  for (let pass = 0; pass < 2; pass++) {
    if (/(?:^|[\n\r|：:"“])\s*$/.test(before) && NUMBER_BOUNDARY.test(name) && complete(name.replace(NUMBER_BOUNDARY, ""))) {
      name = name.replace(NUMBER_BOUNDARY, "");
      boundaries.push("numbering");
    }
    const tail = chineseNameTail(name);
    if (tail !== name) {
      if (!complete(tail)) return null;
      name = tail;
      boundaries.push("leading_digits");
    }
    const prefix = SENTENCE_BOUNDARY.exec(name);
    if (prefix && complete(name.slice(prefix[0].length))) {
      name = name.slice(prefix[0].length);
      boundaries.push("sentence_prefix");
    }
  }
  if (name.startsWith("\u4E0E") && /(?:用户|您|你|贵方)[”"」』]?[）)]$/.test(before.trimEnd().replace(/\\+(?=")/g, ""))) {
    name = name.slice(1);
    boundaries.push("sentence_prefix");
  }
  if (!/[A-Za-z]/.test(name)) {
    const han = [...name.matchAll(/[\u3400-\u9fff]/g)];
    if (han.length > 20) {
      name = name.slice(han[han.length - 20].index);
      boundaries.push("chinese_length_limit", "uncertain");
    }
  }
  if (!validName(name) || genericName(name) || !LEGAL_NAME.test(name)) return null;
  if (SENTENCE_BOUNDARY.test(name) || /^[0-9０-９]|^(?:为了|以下关于|本次|本项目)|^(?:发展|科技|电子|信息|投资|贸易)(?:股份有限公司|有限责任公司|有限公司)$/.test(name) || /[0-9０-９]/.test(name) && !/[A-Za-z]/.test(name) || FIELD_DESCRIPTION.test(name)) boundaries.push("uncertain");
  return { name, source: "automatic", boundaries: [...new Set(boundaries)] };
}
function nameFieldCandidate(text, field = "", protectedNames = /* @__PURE__ */ new Set()) {
  if (typeof text !== "string") return null;
  const name = text.trim();
  if (protectedNames.has(name.toLowerCase())) return { name, source: "configured", boundaries: [] };
  if (!validName(name) || genericName(name) || REGISTRATION_NOTE.test(name)) return null;
  if (/^(?:unknown|none|null|n\/a|string|number|boolean|object|array)$/i.test(name)) return null;
  if (field && /^[\u3400-\u9fff][\u3400-\u9fff0-9０-９（）()·&\-‐‑‒–—－−]+(?:股份有限公司|有限责任公司|有限公司|股份公司|集团公司)$/.test(name) && !LEGAL_HINT.test(name.slice(0, -2)) && !FIELD_DESCRIPTION.test(name) && !SENTENCE_BOUNDARY.test(name) && cleanName(name) === name) {
    return { name, source: "explicit_field", boundaries: ["whole_field"], anchor: true };
  }
  const full = LEGAL_NAME.exec(name);
  if (field && full && full.index === 0 && full[0].length < name.length) {
    const rest = name.slice(full[0].length).trimStart();
    if (DEFINITION.test(rest) || /^(?:成立于|成立於|注册于|位于|[。！？]|(?:公司地址|注册地址|办公地址|地址|法定代表人|联系人|电话|联系电话|统一社会信用代码|邮箱)\s*[:：])/.test(rest))
      return nameFieldCandidate(full[0], field, protectedNames);
  }
  if (full && full[0] === name) {
    const candidate = legalCandidate(name, "", protectedNames);
    return candidate && { ...candidate, source: candidate.source === "configured" ? "configured" : "explicit_field" };
  }
  const brand = field && brandedName(name, "", true);
  if (brand) return { name: brand, source: "explicit_field", boundaries: ["whole_field"] };
  const tail = chineseNameTail(name);
  if (tail !== name) {
    const candidate = nameFieldCandidate(tail, field, protectedNames);
    return candidate && { ...candidate, boundaries: [.../* @__PURE__ */ new Set([...candidate.boundaries, "leading_digits"])] };
  }
  if (/^(?:company|customer|supplier|counterparty)$/i.test(field) && /^(?:[A-Za-z_][A-Za-z0-9_]*\.)*[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name)) return null;
  return FIELD_DESCRIPTION.test(name) ? null : { name, source: "explicit_field", boundaries: [] };
}
function nameFieldValue(text, field = "", protectedNames) {
  return nameFieldCandidate(text, field, protectedNames)?.name || null;
}
function recognitionText(text, quotes = false) {
  return text.replace(/\\+(r\\+n|[nrt"])?/g, (raw, escaped) => !escaped ? raw : escaped === '"' ? quotes ? '"' : raw : "\n");
}
var LEGAL_HINT = /有限公司|有限责任公司|股份公司|集团公司/;
var ENGLISH_HINT = new RegExp("[ ,](?:" + ENGLISH_KIND + ")\\b");
var CHINESE_FIELD = /(?:(?:公司|企业)(?:名称|全称)|(?:客户|供应商|交易对手)名称)/;
var FIELD_KEY = /(?:company|customer|supplier|counterparty)(?:_name)?|entity_name/.source + "|" + CHINESE_FIELD.source;
var FIELD_HINT = new RegExp(FIELD_KEY, "i");
var NAME_FIELD = new RegExp("^(?:" + FIELD_KEY + ")$", "i");
var TEXT_FIELDS = new RegExp('"(' + FIELD_KEY + ')"' + /\s*:\s*"((?:[^"\\]|\\.)*)"/.source + "|" + CHINESE_FIELD.source + /[：:][ 　\t]*([^\r\n,，;；。！？|\t]{2,120})/.source, "gi");
function scanLegalNames(text, visit) {
  const suffixes = ["\u80A1\u4EFD\u6709\u9650\u516C\u53F8", "\u6709\u9650\u8D23\u4EFB\u516C\u53F8", "\u6709\u9650\u516C\u53F8", "\u80A1\u4EFD\u516C\u53F8", "\u96C6\u56E2\u516C\u53F8"];
  const next = suffixes.map((s) => text.indexOf(s));
  const legal = new RegExp(LEGAL_NAME.source, "g");
  let after = 0;
  for (; ; ) {
    let k = -1;
    for (let i = 0; i < next.length; i++) if (next[i] >= 0 && (k < 0 || next[i] < next[k])) k = i;
    if (k < 0) return;
    const at = next[k], end = at + suffixes[k].length;
    next[k] = text.indexOf(suffixes[k], at + 1);
    if (at < after) continue;
    const from = Math.max(after, at - 80);
    legal.lastIndex = 0;
    const m = legal.exec(text.slice(from, end));
    if (!m) continue;
    m.index += from;
    after = m.index + m[0].length;
    for (let i = 0; i < next.length; i++) if (next[i] >= 0 && next[i] < after) next[i] = text.indexOf(suffixes[i], after);
    visit(m);
  }
}
function detectNameCandidates(text, protectedNames = /* @__PURE__ */ new Set()) {
  const out = [];
  const add = (candidate) => {
    if (candidate && validName(candidate.name)) out.push(candidate);
  };
  const legalHint = LEGAL_HINT.test(text), englishHint = ENGLISH_HINT.test(text), fieldHint = FIELD_HINT.test(text);
  if (!legalHint && !englishHint && !fieldHint) return out;
  text = recognitionText(text);
  if (legalHint) scanLegalNames(text, (m) => {
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const candidate = legalCandidate(m[0], before, protectedNames, text.slice(m.index + m[0].length, m.index + m[0].length + 12));
    if (candidate?.source === "automatic") {
      candidate.raw = m[0];
      candidate.anchor = !candidate.boundaries.length && (!candidate.brand || candidate.name === m[0]) && /(?:^|[\n\r|：:"“《、，,;；])\s*$/.test(before);
    }
    add(candidate);
  });
  const en = new RegExp(/\b[A-Z][A-Za-z0-9&.'’-]*(?:[ \t]+[A-Za-z0-9&.'’-]+){0,7}[ ,]+/.source + ENGLISH_KIND + /\b\.?/.source, "g");
  for (const m of englishHint ? text.matchAll(en) : []) {
    if (!/\bBUT\s+NOT\s+LIMITED\.?$/i.test(m[0])) add({ name: m[0], source: "automatic", boundaries: [] });
  }
  for (const m of fieldHint ? text.matchAll(TEXT_FIELDS) : []) {
    if (m[2] !== void 0) {
      try {
        add(nameFieldCandidate(JSON.parse('"' + m[2] + '"'), m[1], protectedNames));
      } catch {
      }
    } else add(nameFieldCandidate(m[3], "\u540D\u79F0", protectedNames));
  }
  return out;
}
var ANCHOR_PREFIX = /(?:关于|委托|来自|持有|支付给|采购自|销售给|供应商为|客户为|签约方为|实施方为|合作方为|收款方为|付款方为|交易对手为|以下简称|[0-9０-９]+[.．\-－]?)$/;
var SHORT_CONNECTOR = /^(?:与|向|由|从|指|系|和|成立|本公司与|本公司向|我方与|我们向|公司向)$/;
function addRequestCandidates(candidates, configured, add) {
  const declared = new Set(configured.filter((s) => LEGAL_HINT.test(s)));
  const material = new Set(declared);
  for (const c of candidates) if (c.source === "explicit_field" && c.anchor) {
    declared.add(c.name);
    if (c.material) material.add(c.name);
  }
  const anchors = new Set(declared);
  for (const c of candidates) if (c.anchor) anchors.add(c.name);
  const lengths = [...new Set([...anchors].map((s) => s.length))].sort((a, b) => b - a);
  for (const candidate of candidates) {
    const raw = candidate.raw;
    let match;
    if (raw && declared.has(raw)) match = raw;
    else if (raw && !/[A-Za-z]/.test(raw)) {
      for (const length of lengths) {
        const start = raw.length - length;
        if (start <= 0) continue;
        const name = raw.slice(start);
        if (!anchors.has(name)) continue;
        const left = raw.slice(0, start);
        if (ANCHOR_PREFIX.test(left) || material.has(name) && SHORT_CONNECTOR.test(left)) {
          match = name;
          break;
        }
      }
    }
    if (match && match !== candidate.name && !(candidate.brand && match.length < candidate.name.length))
      add({ name: match, source: "automatic", boundaries: ["request_anchor"] });
    else add(candidate);
  }
}
function detectNames(text, protectedNames) {
  return [...new Set(detectNameCandidates(text, protectedNames).map((c) => c.name))];
}
function taskAliases(slots, protectedNames) {
  const relations = /* @__PURE__ */ new Map(), blocked = /* @__PURE__ */ new Set();
  const generic = /^(?:我们|我方|对方|双方|各方|甲方|乙方|丙方|用户|您|你|本平台|本服务|本产品|本项目|本系统|平台|服务|产品|游戏|项目|系统|科技|电子|信息|中国|简称|全称|co|corp|inc|ltd|llc)$/i;
  const quoted = /^[“"「『]([^”"」』]{2,40})[”"」』]/;
  for (const slot of slots) {
    if (!["user", "tool"].includes(slot.source)) continue;
    const original = slot.owner[slot.key];
    if (environmentText(original)) continue;
    const text = recognitionText(original.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g, "\n"), true);
    const definitions = /[（(，,][ \t]*(?:(?:以下|下文)(?:简称|亦称|称)|简称|下称)(?:为)?[ \t]*[：:]?[ \t]*(?=[“"「『])/g;
    for (const marker of text.matchAll(definitions)) {
      const prefix = text.slice(Math.max(0, marker.index - 180), marker.index).trimEnd();
      const full = detectNames(prefix + marker[0], protectedNames).filter((n) => prefix.endsWith(n) && (LEGAL_NAME.test(n) || /(?:Corporation|Corp\.?|Incorporated|Inc\.?|Limited|Ltd\.?|LLC|L\.L\.C\.|PLC|GmbH)$/i.test(n))).sort((a, b) => b.length - a.length)[0];
      if (!full || /(?:例如|示例|举例|样例|例子|假设|虚构)/.test(prefix.slice(prefix.lastIndexOf("\n") + 1, -full.length))) continue;
      let tail = text.slice(marker.index + marker[0].length, marker.index + marker[0].length + 180);
      for (let count = 0; count < 4; count++) {
        const match = quoted.exec(tail);
        if (!match) break;
        const alias = match[1].trim();
        if (/^[\u3400-\u9fffA-Za-z0-9][\u3400-\u9fffA-Za-z0-9 &·.\-]{1,31}$/.test(alias) && nameFieldValue(alias) && !generic.test(alias) && alias.toLowerCase() !== full.toLowerCase()) {
          const key = alias.toLowerCase(), prior = relations.get(key);
          if (prior && prior.full.toLowerCase() !== full.toLowerCase()) blocked.add(key);
          else relations.set(key, { alias, full });
          if (relations.size > 128) return { names: [], conflicts: blocked.size, limited: true };
        }
        const rest = tail.slice(match[0].length), next = /^[ \t]*(?:或|、|及|和|\/)[ \t]*(?=[“"「『])/.exec(rest);
        if (!next) break;
        tail = rest.slice(next[0].length);
      }
    }
  }
  return { names: [...relations].filter(([key]) => !blocked.has(key)).map(([, value]) => value.alias), conflicts: blocked.size, limited: false };
}
function escapeRE(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function namePattern(names) {
  const root = /* @__PURE__ */ new Map();
  for (const name of names.slice().sort((a, b) => b.length - a.length)) {
    let node = root;
    for (const c of name) {
      const upper = c.length === 1 ? c.toUpperCase() : c;
      const key = upper.length === 1 && !(c.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) ? upper : c;
      if (!node.has(key)) node.set(key, /* @__PURE__ */ new Map());
      node = node.get(key);
    }
    node.set("", null);
  }
  const render = (node) => {
    let prefix = "";
    while (node.size === 1 && !node.has("")) {
      const [c, next] = node.entries().next().value;
      prefix += escapeRE(c);
      node = next;
    }
    const branches = [];
    for (const [c, next] of node) if (c) branches.push(escapeRE(c) + render(next));
    if (node.has("")) branches.push("");
    return prefix + (branches.length > 1 ? "(?:" + branches.join("|") + ")" : branches[0] || "");
  };
  return render(root);
}

// src/protocols.js
var OPAQUE_FIELD = /^(?:id|type|role|tool_call_id|tool_use_id|call_id|signature|encrypted_content|file_id|mime_type|mimeType|media_type|mediaType)$/;
var MEDIA_TYPE = /^(?:(?:input_|output_)?(?:audio|video|image|file)|(?:audio|video|image|file)_url|document|binary|Buffer)$/;
var MEDIA_FIELD = /^(?:data|url|(?:image|audio|video|file)_?(?:url|data)|blob|bytes)$/i;
var BINARY_MIME = /^(?:(?:image|audio|video)\/[\w.+-]+|application\/(?:octet-stream|pdf|zip|vnd\.[\w.+-]+))$/i;
function encoded(value, start = 0) {
  let end = value.length;
  if (value[end - 1] === "=") end--;
  if (value[end - 1] === "=") end--;
  return end - start >= 2 && (end - start) % 4 !== 1 && (end === value.length || (value.length - start) % 4 === 0) && !/[^A-Za-z0-9+/_-]/.test(value.slice(start, end));
}
function binaryPayload(owner, key, container) {
  if (!MEDIA_FIELD.test(key)) return false;
  const value = owner[key];
  if (Array.isArray(value)) return (key === "bytes" || key === "data" && MEDIA_TYPE.test(owner.type)) && value.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  if (typeof value !== "string") return false;
  if (/^data:/i.test(value)) {
    const header = /^data:([^;,]+)(?:;[\w.-]+=[\w.+-]+)*;base64,/i.exec(value.slice(0, 256));
    return !!header && BINARY_MIME.test(header[1]) && encoded(value, header[0].length);
  }
  if (/^https?:\/\/\S+$/i.test(value) && /^(?:image|audio|video|file)_?url$/i.test(key === "url" ? container : key)) return true;
  if (/^(?:(?:image|audio|video|file)_?data|blob|bytes)$/i.test(key)) return encoded(value);
  if (key !== "data") return false;
  if (/^(?:base64|encrypted)$/.test(owner.type) || /^(?:base64|binary)$/i.test(owner.encoding)) return true;
  const mime = owner.mime_type || owner.mimeType || owner.media_type || owner.mediaType || "";
  return (MEDIA_TYPE.test(owner.type) || BINARY_MIME.test(mime) || container === "input_audio") && encoded(value);
}
function inspectRequest(body, protocol) {
  const slots = [], records = [], calls = /* @__PURE__ */ Object.create(null);
  let nodes = 0;
  const add = (owner, key, meta = {}) => {
    if (typeof owner?.[key] === "string") slots.push({ owner, key, ...meta });
  };
  const data = (value, meta, depth = 0, container = "") => {
    if (++nodes > 5e4 || depth > 48) throw new Error("input_structure_limit");
    if (!value || typeof value !== "object") return;
    for (const k of Object.keys(value)) {
      if (OPAQUE_FIELD.test(k) || binaryPayload(value, k, container)) continue;
      if (typeof value[k] === "string") add(value, k, { ...meta, nameField: NAME_FIELD.test(k) ? k : null });
      else data(value[k], meta, depth + 1, k);
    }
  };
  const blocks = (value, meta, depth = 0) => {
    if (++nodes > 5e4 || depth > 48) throw new Error("input_structure_limit");
    if (!Array.isArray(value)) {
      data(value, meta, depth + 1);
      return;
    }
    for (let index = 0; index < value.length; index++) {
      const p = value[index];
      if (!p || typeof p !== "object") {
        if (meta.source === "tool" && typeof p === "string") add(value, index, meta);
        continue;
      }
      if (MEDIA_TYPE.test(p.type) || p.inlineData || p.inline_data || p.fileData || p.file_data || p.input_audio) {
        data(p, meta, depth + 1);
        continue;
      }
      if (["text", "input_text", "output_text", "summary_text", "reasoning_text"].includes(p.type) || !p.type && typeof p.text === "string") add(p, "text", meta);
      else if (p.type === "thinking") add(p, "thinking", { ...meta, sealed: !!p.signature });
      else if (p.type === "tool_result") {
        const m = { ...meta, source: "tool", tool: calls[p.tool_use_id] || "" };
        if (typeof p.content === "string") add(p, "content", m);
        else blocks(p.content, m, depth + 1);
      } else if (p.type === "tool_use") data(p.input, { ...meta, source: "call", tool: p.name || "" }, depth + 1);
      else if (p.type === "resource") {
        if (p.resource) add(p.resource, "text", meta);
      } else if (p.functionCall) data(p.functionCall.args, { ...meta, source: "call", tool: p.functionCall.name || "" }, depth + 1);
      else if (p.functionResponse) data(p.functionResponse.response, { ...meta, source: "tool", tool: p.functionResponse.name || "" }, depth + 1);
      else if (meta.source === "tool") {
        data(p, meta, depth + 1);
        continue;
      }
      if (meta.source === "tool" && Object.prototype.hasOwnProperty.call(p, "data") && !binaryPayload(p, "data")) {
        if (typeof p.data === "string") add(p, "data", meta);
        else data(p.data, meta, depth + 1);
      }
    }
  };
  let list;
  if (protocol === "responses") list = Array.isArray(body.input) ? body.input : [];
  else if (protocol === "gemini") list = Array.isArray(body.contents) ? body.contents : [];
  else list = Array.isArray(body.messages) ? body.messages : [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    if (m.type === "function_call" || m.type === "custom_tool_call") calls[m.call_id] = m.name || "";
    for (const c of m.tool_calls || []) if (c) calls[c.id] = c.function?.name || "";
    for (const p of Array.isArray(m.content) ? m.content : []) if (p?.type === "tool_use") calls[p.id] = p.name || "";
  }
  if (protocol === "responses" && typeof body.input === "string") {
    add(body, "input", { source: "user", index: 0 });
    records.push({ index: 0, role: "user", text: body.input });
  }
  for (let index = 0; index < list.length; index++) {
    const m = list[index];
    if (!m || typeof m !== "object") continue;
    const source = ["system", "developer"].includes(m.role) ? "instruction" : m.role === "user" ? "user" : ["tool", "function"].includes(m.role) ? "tool" : "assistant";
    const meta = { source, index, tool: calls[m.tool_call_id] || (source === "tool" ? m.name || "" : "") };
    const before = slots.length;
    if (typeof m.content === "string") add(m, "content", meta);
    else blocks(m.content, meta);
    blocks(m.parts, meta);
    if (m.type === "function_call_output" || m.type === "custom_tool_call_output") {
      const sm = { ...meta, source: "tool", tool: calls[m.call_id] || "" };
      if (typeof m.output === "string") add(m, "output", sm);
      else data(m.output, sm);
    } else if (m.type === "function_call") add(m, "arguments", { ...meta, source: "call", tool: m.name || "", json: true });
    else if (m.type === "custom_tool_call") add(m, "input", { ...meta, source: "call", tool: m.name || "" });
    else if (m.type === "reasoning") blocks(m.summary, { ...meta, source: "assistant" });
    for (const c of m.tool_calls || []) if (c?.function) add(c.function, "arguments", { ...meta, source: "call", tool: c.function.name || "", json: true });
    if (m.function_call) add(m.function_call, "arguments", { ...meta, source: "call", tool: m.function_call.name || "", json: true });
    const own = slots.slice(before).filter((s) => s.source === "user" && s.index === index).map((s) => s.owner[s.key]).join("\n");
    records.push({ index, role: m.role || m.type || "unknown", text: own });
  }
  add(body, "instructions", { source: "instruction", index: -1 });
  if (typeof body.system === "string") add(body, "system", { source: "instruction", index: -1 });
  else blocks(body.system, { source: "instruction", index: -1 });
  if (body.systemInstruction) blocks(body.systemInstruction.parts, { source: "instruction", index: -1 });
  const schemaValue = (owner, key, depth) => {
    if (++nodes > 5e4 || depth > 48) throw new Error("input_structure_limit");
    const value = owner[key];
    if (typeof value === "string") add(owner, key, { source: "schema", index: -1 });
    else if (value && typeof value === "object") for (const k of Object.keys(value)) schemaValue(value, k, depth + 1);
  };
  const schema = (v, depth = 0) => {
    if (!v || typeof v !== "object") return;
    if (++nodes > 5e4 || depth > 48) throw new Error("input_structure_limit");
    for (const k of Object.keys(v)) {
      if (["description", "title"].includes(k)) add(v, k, { source: "schema", index: -1 });
      else if (["enum", "const", "default", "examples"].includes(k)) schemaValue(v, k, depth + 1);
      else if (["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"].includes(k) && v[k] && typeof v[k] === "object") {
        for (const child of Object.values(v[k])) schema(child, depth + 1);
      } else if (typeof v[k] === "object") schema(v[k], depth + 1);
    }
  };
  schema(body.tools);
  const user = records.filter((r) => r.role === "user" && r.text && !environmentText(r.text)).at(-1) || null;
  return { slots, records, user };
}
function publicContextSafe(view, allowed) {
  if (!view.user) return false;
  for (const r of view.records) {
    if (r.index >= view.user.index || ["system", "developer"].includes(r.role)) continue;
    if (r.role !== "user" || !environmentText(r.text)) return false;
  }
  for (const s of view.slots) {
    if ((s.source === "instruction" || s.index < view.user.index) && [...allowed].some((n) => s.owner[s.key].includes(n))) return false;
    if (["tool", "call"].includes(s.source) && !webTool(s.tool)) return false;
  }
  return true;
}
function safeInput(body, protocol) {
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > 8e4 || depth > 64) throw new Error("input_structure_limit");
    if (typeof v === "number" && Number.isInteger(v) && !Number.isSafeInteger(v)) throw new Error("unsafe_numeric_value");
    if (!v || typeof v !== "object") return;
    for (const k of Object.keys(v)) walk(v[k], depth + 1);
  };
  walk(body, 0);
}

// src/session-authorization.js
var PREFIX = "nero.session.authorization.v1\0";
var validId = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(value);
var AUTHORIZATION_ENTRY_LIMIT = 100;
function approvalReviewTurn(metadata) {
  let turn = metadata?.["x-codex-turn-metadata"] ?? metadata;
  if (typeof turn === "string") {
    try {
      turn = JSON.parse(turn);
    } catch {
      return null;
    }
  }
  if (turn?.thread_source !== "guardian_review" || !validId(turn.thread_id) || !validId(turn.turn_id)) return null;
  return { thread: turn.thread_id, turn: turn.turn_id };
}
function reviewOrigin(metadata, ctx, preparedParent) {
  if (ctx.agent !== "codex" || ctx.origin && !["local", "magpie-key"].includes(ctx.origin)) return null;
  const id = approvalReviewTurn(metadata);
  if (!id) return null;
  let inner = metadata["x-codex-turn-metadata"] ?? metadata;
  if (typeof inner === "string") inner = JSON.parse(inner);
  const parent = ctx.session || inner.parent_thread_id || metadata["x-codex-parent-thread-id"] || metadata.parent_thread_id || preparedParent;
  const agrees = (value, expected) => value === void 0 || value === expected;
  if (!validId(parent) || parent === id.thread || !agrees(inner.parent_thread_id, parent) || !agrees(metadata.parent_thread_id, parent) || !agrees(metadata["x-codex-parent-thread-id"], parent) || !agrees(metadata["x-openai-subagent"], "guardian") || !agrees(metadata.thread_id, id.thread) || !agrees(metadata.turn_id, id.turn) || !agrees(metadata.thread_source, "guardian_review")) return null;
  return { ...id, parent };
}
function sessionIdentity(body, ctx) {
  if (ctx?.agent !== "codex" || ctx.origin && !["local", "magpie-key"].includes(ctx.origin)) return null;
  let meta = body?.client_metadata?.["x-codex-turn-metadata"] || body?.client_metadata;
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta);
    } catch {
      return null;
    }
  }
  if (!meta || !["user", "agent_created_thread"].includes(meta.thread_source) || !validId(meta.thread_id) || !validId(meta.turn_id)) return null;
  if (ctx.session && ctx.session !== meta.thread_id) return null;
  return { session: meta.thread_id, turn: meta.turn_id };
}
function sessionWorkspace(body, ctx) {
  if (typeof ctx?.cwd === "string" && ctx.cwd.startsWith("/")) return ctx.cwd.replace(/\/$/, "") || "/";
  let workspace = "";
  for (const item of body?.input || body?.messages || []) {
    if (!["user", "developer", "system"].includes(item?.role)) continue;
    const texts = typeof item.content === "string" ? [item.content] : (Array.isArray(item.content) ? item.content : []).filter((p) => ["text", "input_text", "output_text"].includes(p?.type)).map((p) => p.text || "");
    for (const text of texts) {
      for (const block of text.matchAll(/<environment_context>[\s\S]*?<\/environment_context>/g)) {
        const cwd = /<cwd>\s*([^<\n]+?)\s*<\/cwd>/.exec(block[0])?.[1];
        if (cwd?.startsWith("/")) workspace = cwd.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\/$/, "") || "/";
      }
    }
  }
  return workspace;
}
function readAuthorization(envelope, key, verifyContents = true) {
  if (!validKey(key) || !envelope || typeof envelope.payload !== "string" || envelope.payload.length > 2 * 1024 * 1024 || !same(sign(key, PREFIX + envelope.payload), envelope.mac)) return null;
  let record;
  try {
    record = JSON.parse(envelope.payload);
  } catch {
    return null;
  }
  record.names = envelope.names;
  record.pattern = envelope.pattern;
  if (record.v !== 1 || !validId(record.session) || record.session !== envelope.session || typeof record.workspace !== "string" || !record.workspace.startsWith("/") || !["active", "revoked"].includes(record.state) || !["all", "names"].includes(record.coverage) || !Number.isFinite(record.created) || record.created > Date.now() || !Array.isArray(record.names) || record.names.length > 32 || record.names.some((n) => typeof n !== "string" || n.length < 2 || n.length > 120) || record.coverage === "names" && record.state === "active" && !record.names.length || record.coverage === "all" && record.names.length) return null;
  if (record.allowApprovalReview !== void 0 && typeof record.allowApprovalReview !== "boolean") return null;
  if (record.nameCount !== record.names.length || typeof record.pattern !== "string") return null;
  if (verifyContents && digest(JSON.stringify({ names: record.names, pattern: record.pattern })) !== record.contentsHash) return null;
  return record;
}
function currentAuthorization(session, ctx) {
  const entries = ctx.options?.sessionAuthorizations;
  if (entries == null) return { record: null, managed: false };
  if (!Array.isArray(entries) || entries.length > AUTHORIZATION_ENTRY_LIMIT) return { record: null, managed: true, reason: "authorization_invalid" };
  const matching = entries.filter((e) => e?.session === session);
  if (!matching.length) return { record: null, managed: false };
  if (matching.length !== 1) return { record: null, managed: true, reason: "authorization_invalid" };
  const record = readAuthorization(matching[0], ctx.options?.authKey);
  if (!record) return { record: null, managed: true, reason: "authorization_invalid" };
  if (record.state !== "active") return { record: null, managed: true, reason: "session_revoked" };
  return { record, mac: matching[0].mac, managed: true, reason: record.coverage === "all" ? "session_all_active" : "session_names_active" };
}
function resolveAuthorization(body, ctx) {
  const id = sessionIdentity(body, ctx);
  if (!id) return { record: null, reason: "request_identity_unavailable", managed: false };
  const grant = currentAuthorization(id.session, ctx);
  if (grant.record && sessionWorkspace(body, ctx) !== grant.record.workspace) return { record: null, managed: true, reason: "task_identity_mismatch" };
  return grant;
}

// src/company-guard.js
var ESCAPED_STRING = /"[^"\\]*(?:\\.[^"\\]*)+"/g;
var TOKEN = /\[\[NERO_ORG_[a-f0-9]{24}\]\]/g;
var LINKED_COMPANY = new RegExp("(\u662F\u96B6\u5C5E\u4E8E|\u96B6\u5C5E\u4E8E|\u65D7\u4E0B\xB7|\u662F\u6307|\u662F|\u7531|\uFF08|\\()(" + TOKEN.source + ")", "g");
var NOTE = "Company identifiers of the form [[NERO_ORG_\u2026]] are opaque local labels. Copy them exactly in text and tool arguments; do not infer or expand them.";
var ERROR_PREFIX = "NERO \u516C\u53F8\u540D\u4FDD\u62A4\uFF1A";
var fail = (ctx, message) => ctx.reject(400, message.startsWith(ERROR_PREFIX) ? message : ERROR_PREFIX + message);
var TEXT_LIMIT = 4 * 1024 * 1024;
var SOURCE_LABEL = { user: "\u672C\u8F6E\u8F93\u5165", history: "\u4F1A\u8BDD\u5386\u53F2", instructions: "\u6307\u4EE4", tool_results: "\u5DE5\u5177\u8FD4\u56DE", tool_arguments: "\u5DE5\u5177\u53C2\u6570", tool_schema: "\u5DE5\u5177\u8BF4\u660E" };
function addNote(body, protocol) {
  var _a;
  if (protocol === "responses") body.instructions = (body.instructions ? body.instructions + "\n\n" : "") + NOTE;
  else if (protocol === "anthropic") {
    if (Array.isArray(body.system)) body.system.push({ type: "text", text: NOTE });
    else body.system = (body.system ? body.system + "\n\n" : "") + NOTE;
  } else if (protocol === "gemini") {
    body.systemInstruction || (body.systemInstruction = { parts: [] });
    (_a = body.systemInstruction).parts || (_a.parts = []);
    body.systemInstruction.parts.push({ text: NOTE });
  } else if (Array.isArray(body.messages)) body.messages.unshift({ role: "system", content: NOTE });
}
function prepareRequest(body, ctx, verifiedReview = null, resolved = null) {
  var _a;
  const budget = () => {
    if (ctx.signal?.aborted) throw new Error("\u672C\u5730\u5904\u7406\u5DF2\u53D6\u6D88");
  };
  ctx.state.guard = { reverse: /* @__PURE__ */ Object.create(null), buffers: /* @__PURE__ */ Object.create(null), ready: false, failed: false };
  try {
    const o = ctx.options || {};
    if (!validKey(o.authKey)) {
      fail(ctx, "\u5C1A\u672A\u914D\u7F6E\u672C\u5730\u4FDD\u62A4\u5BC6\u94A5");
      return;
    }
    let proof = readProof(body[PROOF], body, o.authKey, ctx);
    delete body[PROOF];
    const managed = resolved ?? verifiedReview ?? resolveAuthorization(body, ctx);
    if (managed.record) {
      const turn = verifiedReview ? reviewOrigin(body.client_metadata, ctx)?.turn : sessionIdentity(body, ctx)?.turn;
      if (!turn) throw new Error("\u65E0\u6CD5\u6838\u9A8C\u6388\u6743\u8F6E\u6B21");
      ctx.state.guard.preparedGrant = { session: managed.record.session, turn, workspace: managed.record.workspace, mac: managed.mac };
    }
    if (managed.managed) proof = managed.record ? { mode: "original", scope: "session_task", coverage: managed.record.coverage, names: managed.record.names, pattern: managed.record.pattern } : null;
    if (!["responses", "chat", "anthropic", "gemini"].includes(ctx.protocol)) throw new Error("\u4E0D\u652F\u6301\u7684\u8BF7\u6C42\u534F\u8BAE");
    safeInput(body, ctx.protocol);
    const view = inspectRequest(body, ctx.protocol);
    const metrics = ctx.state.guard.metrics = { matchedNames: 0, replacedNames: 0, replacements: 0, allowedOccurrences: 0, scopes: {} };
    const matched = /* @__PURE__ */ new Set();
    const scopeOf = (s) => s.source === "user" ? s.index === view.user?.index ? "user" : "history" : { tool: "tool_results", call: "tool_arguments", schema: "tool_schema", instruction: "instructions" }[s.source] || "history";
    let currentScope, size = 0;
    const lengths = {};
    for (const slot of view.slots) {
      const key = scopeOf(slot);
      (_a = metrics.scopes)[key] || (_a[key] = { checkedTexts: 0, replacements: 0 });
      metrics.scopes[key].checkedTexts++;
      const length = slot.owner[slot.key].length;
      lengths[key] = (lengths[key] || 0) + length;
      size += length;
    }
    if (size > TEXT_LIMIT) {
      const largest = Object.keys(lengths).reduce((a, b) => lengths[a] >= lengths[b] ? a : b);
      const action = largest === "history" ? "\u8BF7\u65B0\u5EFA\u4F1A\u8BDD\u5E76\u53EA\u5E26\u5165\u5FC5\u8981\u5185\u5BB9" : "\u8BF7\u7F29\u5C0F" + SOURCE_LABEL[largest] + "\u7684\u5185\u5BB9\uFF0C\u6216\u5206\u6279\u5904\u7406";
      throw new Error("\u672C\u6B21\u8BF7\u6C42\u7D2F\u8BA1\u6587\u5B57\u8D85\u8FC7\u4E0A\u9650\uFF08\u7EA6 419 \u4E07\u5B57\u7B26\uFF09\uFF0C\u4E3B\u8981\u6765\u81EA" + SOURCE_LABEL[largest] + "\u3002" + action + "\uFF0C\u539F\u6837\u91CD\u8BD5\u4ECD\u4F1A\u8D85\u9650\u3002");
    }
    if (proof?.coverage === "all") {
      metrics.authorization = "original";
      metrics.authorizationReason = managed.reason;
      metrics.authorizationCoverage = "all";
      ctx.state.guard.authorization = "original";
      ctx.state.guard.ready = true;
      return body;
    }
    const requested = managed.managed ? new Set(proof?.names || []) : expandAllowed(proof?.names || [], o);
    if (proof?.mode === "public_lookup" && !publicContextSafe(view, requested)) proof = null;
    const allowed = proof ? requested : /* @__PURE__ */ new Set();
    ctx.state.guard.authorization = proof ? proof.mode : "masked";
    metrics.authorization = ctx.state.guard.authorization;
    metrics.authorizationReason = managed.managed ? managed.reason : proof ? proof.scope === "session_task" ? "session_task_active" : "turn_grant_active" : ctx.grantStatus || "no_matching_grant";
    metrics.authorizationCoverage = proof ? "names" : "none";
    const configured = configuredNames(o), protectedNames = new Set(configured.map((n) => n.toLowerCase()));
    const names = /* @__PURE__ */ new Map();
    const addCandidate = (candidate) => {
      if (!candidate) return;
      const { name, source, boundaries = [] } = candidate;
      const prior = names.get(name) || { sources: /* @__PURE__ */ new Set(), boundaries: /* @__PURE__ */ new Set() };
      prior.sources.add(source);
      for (const boundary of boundaries) prior.boundaries.add(boundary);
      names.set(name, prior);
    };
    for (const name of configured) addCandidate({ name, source: "configured" });
    const aliases = taskAliases(view.slots, protectedNames);
    for (const name of aliases.names) addCandidate({ name, source: "declared_alias" });
    metrics.taskAliases = aliases.names.length;
    metrics.aliasConflicts = aliases.conflicts;
    metrics.aliasLimitReached = aliases.limited;
    if (!proof?.pattern) for (const name of allowed) addCandidate({ name, source: "turn_directive" });
    const detected = /* @__PURE__ */ new Map();
    const collect = (c, slot) => {
      if (!c) return;
      const key = c.source + "\0" + (c.raw || "") + "\0" + c.name + "\0" + c.boundaries.join(",") + (c.anchor ? "!" : "");
      if (c.anchor && c.source === "explicit_field") {
        c.material = slot.source === "user" || slot.source === "tool" || !!detected.get(key)?.material;
      }
      detected.set(key, c);
    };
    for (const s of view.slots) {
      budget();
      const text = s.owner[s.key];
      for (const candidate of detectNameCandidates(text, protectedNames)) collect(candidate, s);
      if (s.nameField) collect(nameFieldCandidate(text, s.nameField, protectedNames), s);
      if (s.source === "user") for (const name of directive(text)?.names || []) addCandidate({ name, source: "turn_directive" });
      if (text.includes("\\u")) for (const q of text.matchAll(ESCAPED_STRING)) {
        let t;
        try {
          t = JSON.parse(q[0]);
        } catch {
          continue;
        }
        for (const candidate of detectNameCandidates(t, protectedNames)) collect(candidate, s);
      }
    }
    addRequestCandidates([...detected.values()], configured, addCandidate);
    const candidates = [...names.keys()].filter((n) => typeof n === "string" && n.length >= 2).sort((a, b) => b.length - a.length);
    const recognition = ctx.state.guard.recognition = /* @__PURE__ */ Object.create(null), folded = /* @__PURE__ */ new Map();
    for (const [name, info] of names) {
      const key = name.toLowerCase(), prior = folded.get(key) || { sources: /* @__PURE__ */ new Set(), boundaries: /* @__PURE__ */ new Set() };
      for (const source of info.sources) prior.sources.add(source);
      for (const boundary of info.boundaries) prior.boundaries.add(boundary);
      folded.set(key, prior);
    }
    const pattern = candidates.length ? namePattern(candidates) : "";
    const matcher = candidates.length ? new RegExp("\\[\\[NERO_ORG_[a-f0-9]{24}\\]\\]|(?:" + pattern + ")", "gi") : null;
    const prefixMatcher = candidates.length ? new RegExp(namePattern([...new Set(candidates.map((n) => n.slice(0, 2)))]), "i") : null;
    const literalMatchers = !ctx.sign ? candidates.map((n, rank) => ({ re: new RegExp(escapeRE(n), "gi"), rank })) : null;
    const opaque = new RegExp(TOKEN.source, "gi");
    const approvedMatcher = proof?.pattern ? new RegExp(proof.pattern, "gi") : null;
    const id = identity(body);
    const scope = [ctx.session, id?.thread].filter(Boolean).join(":") || "request:" + Date.now() + ":" + Math.random();
    const signName = ctx.sign ? (name) => ctx.sign(o.authKey, scope + "\0" + name) : scopedSigner(o.authKey, scope + "\0");
    const forward = /* @__PURE__ */ Object.create(null), reverse = ctx.state.guard.reverse;
    const allowedFold = new Set([...allowed].map((n) => n.toLowerCase()));
    const tokenFor = (name) => {
      if (forward[name]) return forward[name];
      const token = TOKEN_PREFIX + signName(name).slice(0, 24) + "]]";
      if (reverse[token] && reverse[token] !== name) throw new Error("\u540D\u79F0\u4EE3\u53F7\u51B2\u7A81");
      forward[name] = token;
      reverse[token] = name;
      return token;
    };
    const replaceName = (name, offset, original, allow, linked = false) => {
      if (/^\[\[NERO_ORG_[a-f0-9]{24}\]\]$/.test(name)) return name;
      if (/[A-Za-z0-9_]/.test(name[0]) && offset > 0 && /[A-Za-z0-9_]/.test(original[offset - 1])) return name;
      if (/[A-Za-z0-9_]/.test(name.at(-1)) && /[A-Za-z0-9_]/.test(original[offset + name.length] || "")) return name;
      matched.add(name);
      metrics.matchedNames = matched.size;
      if (allow && allowedFold.has(name.toLowerCase())) {
        metrics.allowedOccurrences++;
        return name;
      }
      const token = tokenFor(name);
      const info = folded.get(name.toLowerCase());
      if (info) recognition[token] = { sources: [...info.sources], boundaries: [...info.boundaries].filter((b) => b !== "uncertain" || !info.sources.has("configured")) };
      else if (linked) recognition[token] = { sources: ["automatic"], boundaries: ["linked_subject"] };
      metrics.replacements++;
      metrics.scopes[currentScope].replacements++;
      return token;
    };
    const sub = (text, allow) => {
      if (!matcher && !approvedMatcher) return text;
      if (!literalMatchers && !approvedMatcher) return text.replace(matcher, (n, i, s) => replaceName(n, i, s, allow));
      const hits = [];
      let m;
      opaque.lastIndex = 0;
      while (m = opaque.exec(text)) hits.push({ at: m.index, name: m[0], rank: -1 });
      if (approvedMatcher) {
        approvedMatcher.lastIndex = 0;
        while (m = approvedMatcher.exec(text)) hits.push({ at: m.index, name: m[0], rank: 0 });
      }
      if (!literalMatchers && matcher) {
        matcher.lastIndex = 0;
        while (m = matcher.exec(text)) hits.push({ at: m.index, name: m[0], rank: 1 });
      }
      for (const item of literalMatchers || []) {
        item.re.lastIndex = 0;
        while (m = item.re.exec(text)) {
          hits.push({ at: m.index, name: m[0], rank: item.rank });
          item.re.lastIndex = m.index + 1;
        }
      }
      hits.sort((a, b) => a.at - b.at || (approvedMatcher ? b.name.length - a.name.length : 0) || a.rank - b.rank);
      const pieces = [];
      let after = 0;
      for (const hit of hits) {
        if (hit.at < after) continue;
        pieces.push(text.slice(after, hit.at), replaceName(hit.name, hit.at, text, allow));
        after = hit.at + hit.name.length;
      }
      return after ? pieces.join("") + text.slice(after) : text;
    };
    let schemaIndex = -1;
    for (const s of view.slots) {
      budget();
      currentScope = scopeOf(s);
      if (s.source === "schema") schemaIndex++;
      const allow = !!proof && (proof.mode === "original" || s.source === "user" && s.index === view.user?.index || ["tool", "call"].includes(s.source) && webTool(s.tool));
      let text = s.owner[s.key];
      if (!matcher && !approvedMatcher || !approvedMatcher && ctx.sign && !text.includes("\\u") && !prefixMatcher.test(text)) continue;
      if (text.includes("\\")) text = text.replace(ESCAPED_STRING, (raw) => {
        let value;
        try {
          value = JSON.parse(raw);
        } catch {
          return raw;
        }
        const next = sub(value, allow);
        return next === value ? raw : JSON.stringify(next);
      });
      text = sub(text, allow);
      if ((s.source === "user" || s.source === "tool") && text !== s.owner[s.key] && text.includes(TOKEN_PREFIX)) {
        let start = 0, result = "";
        for (const m of text.matchAll(LINKED_COMPANY)) {
          if (!/(?:有限公司|有限责任公司|股份公司|集团公司)$/.test(reverse[m[2]] || "")) continue;
          const end = m.index + m[0].length;
          const subject = linkedSubject(text.slice(Math.max(0, m.index - 32), m.index), m[1], text.slice(end, end + 24));
          if (!subject) continue;
          const at = m.index - subject.length;
          result += text.slice(start, at) + replaceName(subject, at, text, allow, true);
          start = m.index;
        }
        if (start) text = result + text.slice(start);
      }
      if (s.sealed && text !== s.owner[s.key]) throw new Error("\u7B7E\u540D\u601D\u8003\u5185\u5BB9\u4E0D\u80FD\u5B89\u5168\u6539\u5199\uFF0C\u8BF7\u4F7F\u7528\u5E72\u51C0\u7684\u65B0\u4E0A\u4E0B\u6587");
      if (s.source === "schema" && ctx.schemaUpdates) {
        if (text !== s.owner[s.key]) ctx.schemaUpdates.push([schemaIndex, text]);
      } else s.owner[s.key] = text;
    }
    metrics.replacedNames = Object.keys(reverse).length;
    if (metrics.replacedNames) addNote(body, ctx.protocol);
    ctx.state.guard.ready = true;
    return body;
  } catch (e) {
    fail(ctx, e instanceof Error ? e.message : "\u672C\u5730\u68C0\u67E5\u5931\u8D25");
  }
}
function restore(text, state, json = false) {
  if (typeof text !== "string" || !text.includes(TOKEN_PREFIX)) return text;
  return text.replace(TOKEN, (token) => {
    const name = state.reverse[token];
    if (name !== void 0 && state.restoredTokens) state.restoredTokens[token] = true;
    return name === void 0 ? token : json ? JSON.stringify(name).slice(1, -1) : name;
  });
}
var structuralKeys = /* @__PURE__ */ new Set(["id", "type", "role", "name", "model", "call_id", "tool_call_id", "tool_use_id", "signature", "encrypted_content"]);
function whole(value, state, depth = 0, data = false) {
  if (!value || typeof value !== "object" || depth > 64) return;
  for (const key of Object.keys(value)) {
    if (!data && structuralKeys.has(key)) continue;
    const item = value[key];
    if (typeof item === "string") {
      if (item.includes(TOKEN_PREFIX)) value[key] = restore(item, state, key === "arguments");
    } else if (item && typeof item === "object") whole(item, state, depth + 1, data || key === "args" || key === "input" && value.type === "tool_use");
  }
}
function chunk(text, state, key, json = false, final = false) {
  if (typeof text !== "string") return text;
  if (!state.buffers[key] && !text.includes("[")) return text;
  let value = (state.buffers[key] || "") + text;
  delete state.buffers[key];
  if (!final) {
    let cut = value.lastIndexOf(TOKEN_PREFIX);
    if (cut >= 0) {
      const tail = value.slice(cut);
      if (tail.length < TOKEN_PREFIX.length + 26 && /^\[\[NERO_ORG_[a-f0-9]*\]?$/.test(tail)) {
        state.buffers[key] = tail;
        value = value.slice(0, cut);
      }
    }
    if (!state.buffers[key]) for (let n = Math.min(value.length, TOKEN_PREFIX.length - 1); n > 0; n--) {
      if (value.endsWith(TOKEN_PREFIX.slice(0, n))) {
        state.buffers[key] = value.slice(-n);
        value = value.slice(0, -n);
        break;
      }
    }
  }
  return restore(value, state, json);
}
function clear(state, prefix) {
  for (const key of Object.keys(state.buffers)) if (key.startsWith(prefix)) delete state.buffers[key];
}
function pending(state, prefix = "") {
  return Object.keys(state.buffers).some((k) => k.startsWith(prefix) && state.buffers[k]);
}
function streamError(ctx, state) {
  state.failed = true;
  receiptEvent(state, "reply_processed", false, "restoration_incomplete");
  const message = "NERO \u516C\u53F8\u540D\u8FD8\u539F\u672A\u5B8C\u6210\uFF0C\u5DF2\u505C\u6B62\u6B64\u56DE\u590D\uFF0C\u8BF7\u91CD\u8BD5\u3002";
  if (ctx.protocol === "responses") return { type: "error", code: "nero_restore_incomplete", message, param: null };
  if (ctx.protocol === "anthropic") return { type: "error", error: { type: "api_error", message } };
  return { error: { type: "nero_restore_incomplete", message } };
}
function onEvent(ev, ctx) {
  const state = ctx.state.guard;
  if (!state?.ready) return;
  state.hasNames ?? (state.hasNames = Object.keys(state.reverse).length > 0);
  if (!state.hasNames) {
    if (terminalEvent(ev, ctx.protocol)) receiptEvent(state, "reply_processed", terminalOK(ev), terminalOK(ev) ? "processed" : "upstream_incomplete", terminalLabel(ev, ctx.protocol));
    return;
  }
  if (state.failed) return null;
  try {
    if (ctx.protocol === "responses") {
      const p = "r:" + (ev.output_index ?? 0) + ":";
      const type = ev.type || "", delta = type.endsWith(".delta"), done = type.endsWith(".done");
      const key = p + (ev.content_index ?? ev.summary_index ?? 0) + ":" + (delta ? type.slice(0, -6) : done ? type.slice(0, -5) : type);
      if (typeof ev.delta === "string" && delta) {
        if (!state.buffers[key] && !ev.delta.includes("[")) return;
        ev.delta = chunk(ev.delta, state, key, type === "response.function_call_arguments.delta");
      } else {
        whole(ev, state);
        if (done) {
          if (ev.type === "response.output_item.done") clear(state, p);
          else delete state.buffers[key];
        }
        if (["response.completed", "response.incomplete", "response.failed"].includes(ev.type)) {
          if (Array.isArray(ev.response?.output) && ev.response.output.length) clear(state, "r:");
          if (pending(state)) return streamError(ctx, state);
        }
      }
    } else if (ctx.protocol === "anthropic") {
      const p = "a:" + (ev.index ?? 0) + ":";
      if (ev.type === "content_block_delta") {
        for (const key of ["text", "thinking", "partial_json"]) if (typeof ev.delta?.[key] === "string") ev.delta[key] = chunk(ev.delta[key], state, p + key, key === "partial_json");
      } else {
        whole(ev, state);
        if (ev.type === "content_block_stop" && pending(state, p)) return streamError(ctx, state);
        if (ev.type === "message_stop" && pending(state)) return streamError(ctx, state);
      }
    } else if (Array.isArray(ev.choices)) {
      for (const c of ev.choices) {
        const p = "c:" + (c.index ?? 0) + ":", end = c.finish_reason != null;
        c.delta || (c.delta = {});
        for (const key of ["content", "reasoning", "reasoning_content", "refusal"]) if (typeof c.delta[key] === "string" || end && state.buffers[p + key]) c.delta[key] = chunk(c.delta[key] || "", state, p + key, false, end);
        for (const t of c.delta.tool_calls || []) if (t.function) t.function.arguments = chunk(t.function.arguments || "", state, p + "tool:" + (t.index ?? 0), true, end);
        if (c.delta.function_call) c.delta.function_call.arguments = chunk(c.delta.function_call.arguments || "", state, p + "function", true, end);
        if (end && pending(state, p)) return streamError(ctx, state);
      }
    } else if (Array.isArray(ev.candidates)) {
      for (let ci = 0; ci < ev.candidates.length; ci++) {
        const c = ev.candidates[ci], parts = c.content?.parts || [];
        for (let pi = 0; pi < parts.length; pi++) {
          const part = parts[pi], key = "g:" + (c.index ?? ci) + ":" + pi + ":" + !!part.thought;
          if (typeof part.text === "string") part.text = chunk(part.text, state, key, false, !!c.finishReason);
          if (part.functionCall) whole(part.functionCall.args, state, 0, true);
        }
        if (c.finishReason && pending(state, "g:" + (c.index ?? ci) + ":")) return streamError(ctx, state);
      }
    } else whole(ev, state);
    if (terminalEvent(ev, ctx.protocol)) receiptEvent(state, "reply_processed", terminalOK(ev) && !state.failed && !pending(state), !terminalOK(ev) ? "upstream_incomplete" : state.failed || pending(state) ? "restoration_incomplete" : "processed", terminalLabel(ev, ctx.protocol));
    return ev;
  } catch {
    return streamError(ctx, state);
  }
}
function onResponse(body, ctx) {
  const state = ctx.state.guard;
  if (!state?.ready) return;
  whole(body, state);
  receiptEvent(state, "reply_processed", !state.failed && !pending(state));
  return body;
}
var PREPARED = "__nero_company_prepared";
function diagnostic(code) {
  try {
    console.info("NERO_COMPANY_GUARD_DIAGNOSTIC " + code);
  } catch {
  }
}
function onRequest(body, ctx) {
  const envelope = body[PREPARED];
  delete body[PREPARED];
  delete body[PROOF];
  const key = ctx.options?.authKey;
  try {
    if (!validKey(key)) throw new Error("\u672C\u5730\u4FDD\u62A4\u5BC6\u94A5\u4E0D\u53EF\u7528");
    if (envelope === void 0 || envelope === null) {
      let metadata = body?.client_metadata?.["x-codex-turn-metadata"] || body?.client_metadata;
      if (typeof metadata === "string") {
        try {
          metadata = JSON.parse(metadata);
        } catch {
          metadata = null;
        }
      }
      const hint = /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(metadata?.thread_id || "") ? metadata.thread_id : void 0;
      const result = prepareRequest(body, { ...ctx, session: ctx.session || hint });
      const state = ctx.state.guard;
      if (state?.ready) {
        state.fallback = true;
        state.fallbackIdentity = identity(body);
        state.restoredTokens = /* @__PURE__ */ Object.create(null);
        receiptEvent(state, "request_checked", true);
      }
      return result;
    }
    if (!envelope || typeof envelope.payload !== "string") throw new Error("\u672C\u5730\u8131\u654F\u5904\u7406\u672A\u5B8C\u6210\uFF1A\u7F3A\u5C11\u5904\u7406\u7ED3\u679C");
    if (!same(sign(key, envelope.payload), envelope.mac)) throw new Error("\u672C\u5730\u8131\u654F\u5904\u7406\u7ED3\u679C\u7B7E\u540D\u4E0D\u5339\u914D");
    const p = JSON.parse(envelope.payload), now = Date.now();
    const legacy = p.v === 1 && p.grant === void 0 && p.reviewOrigin === void 0;
    if (p.v !== 1 || !legacy && (p.grant === void 0 || p.reviewOrigin === void 0)) throw new Error("\u63D2\u4EF6\u7EC4\u4EF6\u7248\u672C\u4E0D\u5339\u914D\uFF0C\u8BF7\u91CD\u65B0\u8F7D\u5165\u63D2\u4EF6");
    if (p.protocol !== ctx.protocol || !Number.isFinite(p.expires) || p.expires > now + 3e4)
      throw new Error("\u8BF7\u6C42\u534F\u8BAE\u6216\u65F6\u95F4\u5F02\u5E38\uFF0C\u8BF7\u91CD\u8BD5");
    if (p.error) throw new Error(p.error);
    const origin = p.reviewOrigin;
    const review = reviewOrigin(body.client_metadata, ctx, origin?.parent);
    if (!legacy && (review || origin) && (!review || !origin || review.parent !== origin.parent || review.thread !== origin.thread || review.turn !== origin.turn)) throw new Error("\u540E\u53F0\u5BA1\u6279\u6765\u6E90\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u8BD5");
    const id = identity(body);
    if (p.thread !== (id?.thread || "")) throw new Error("\u4F1A\u8BDD\u6765\u6E90\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u8BD5");
    const expired = p.expires < now;
    if (expired && (now - p.expires > 5e3 || legacy || p.grant !== null || origin || review || !id || !p.turn || p.turn !== id.turn || p.session !== id.thread || sessionIdentity(body, ctx)?.session !== id.thread))
      throw new Error("\u672C\u5730\u8131\u654F\u7ED3\u679C\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u53D1\u9001\u672C\u6B21\u8BF7\u6C42");
    let suppressSuccess = false;
    if (!legacy && p.grant !== null) {
      const grant = p.grant;
      const id2 = review ? { session: review.parent, turn: review.turn } : sessionIdentity(body, ctx);
      const workspace = review ? ctx.cwd : sessionWorkspace(body, ctx);
      const current = currentAuthorization(grant.session, ctx);
      if (id2?.session !== grant.session || id2.turn !== grant.turn || !same(current.mac, grant.mac) || current.record?.workspace !== grant.workspace || workspace && workspace !== grant.workspace || review && current.record.allowApprovalReview !== true) throw new Error("\u4F1A\u8BDD\u6388\u6743\u5DF2\u53D8\u66F4\uFF0C\u9700\u6309\u5F53\u524D\u6388\u6743\u91CD\u65B0\u5904\u7406\u8BF7\u6C42");
      suppressSuccess = !review && current.record.coverage === "all";
    }
    const reverse = /* @__PURE__ */ Object.create(null);
    for (const [token, name] of Object.entries(p.reverse || {})) {
      if (!/^\[\[NERO_ORG_[a-f0-9]{24}\]\]$/.test(token) || !validName(name)) throw new Error("\u540D\u79F0\u8FD8\u539F\u8BB0\u5F55\u65E0\u6548");
      reverse[token] = name;
    }
    if (p.schema?.length) {
      const slots = inspectRequest({ tools: body.tools }, ctx.protocol).slots;
      for (const [i, text] of p.schema) {
        if (!slots[i] || typeof text !== "string") throw new Error("\u5DE5\u5177\u8BF4\u660E\u5904\u7406\u7ED3\u679C\u65E0\u6548");
        slots[i].owner[slots[i].key] = text;
      }
    }
    if (legacy || expired) {
      const checked = prepareRequest(body, ctx, { managed: true, record: null, reason: expired ? "expired_handoff" : "legacy_handoff" });
      if (!checked || !ctx.state.guard?.ready) return;
      for (const [token, name] of Object.entries(ctx.state.guard.reverse)) {
        if (reverse[token] && reverse[token] !== name) throw new Error("\u540D\u79F0\u4EE3\u53F7\u51B2\u7A81");
        reverse[token] = name;
      }
      diagnostic(expired ? "expiry_remasked" : "legacy_remasked");
    }
    ctx.state.guard = { reverse, buffers: /* @__PURE__ */ Object.create(null), ready: true, failed: false, receiptId: p.receiptId, restoredTokens: /* @__PURE__ */ Object.create(null) };
    ctx.state.guard.requestChecked = true;
    ctx.state.guard.suppressSuccess = suppressSuccess;
    return body;
  } catch (e) {
    const message = e.message || "\u672C\u5730\u5904\u7406\u5931\u8D25";
    diagnostic(message.includes("\u7EC4\u4EF6\u7248\u672C") ? "version_mismatch" : message.includes("\u6388\u6743\u5DF2\u53D8\u66F4") ? "grant_changed" : message.includes("\u8FC7\u671F") ? "expired" : message.includes("\u6765\u6E90\u5DF2\u53D8\u66F4") ? "identity_changed" : message.includes("\u7B7E\u540D\u4E0D\u5339\u914D") ? "signature_invalid" : "check_failed");
    fail(ctx, message);
  }
}
function terminalOK(ev) {
  return !["error", "response.failed", "response.incomplete"].includes(ev.type);
}
function terminalLabel(ev, protocol) {
  if (protocol === "chat") return ev.choices?.length && ev.choices.every((c) => ["stop", "tool_calls", "function_call"].includes(c.finish_reason)) ? "chat.completed" : void 0;
  if (protocol === "gemini") return ev.candidates?.length && ev.candidates.every((c) => c.finishReason === "STOP") ? "gemini.completed" : void 0;
  return ev.type;
}
function terminalEvent(ev, protocol) {
  if (protocol === "responses") return ["response.completed", "response.failed", "response.incomplete"].includes(ev.type);
  if (protocol === "anthropic") return ["message_stop", "error"].includes(ev.type);
  if (protocol === "chat") return ev.choices?.length && ev.choices.every((c) => c.finish_reason != null);
  return ev.candidates?.length && ev.candidates.every((c) => c.finishReason);
}
function receiptEvent(state, phase, ok, reason, eventType) {
  if (!state?.fallback && !/^[a-f0-9-]{36}$/.test(state?.receiptId || "")) return;
  if (phase === "reply_processed" && state.receiptDone) return;
  if (phase === "reply_processed") state.receiptDone = true;
  if (state.suppressSuccess && ok) return;
  const replyReason = phase === "reply_processed" ? reason || (ok ? "processed" : "restoration_incomplete") : void 0;
  const terminalType = ["response.completed", "response.failed", "response.incomplete", "message_stop", "chat.completed", "gemini.completed", "error"].includes(eventType) ? eventType : void 0;
  if (state.fallback) {
    const metrics = state.metrics || {};
    try {
      console.info("NERO_COMPANY_GUARD_FALLBACK " + JSON.stringify({ phase, ok, thread: state.fallbackIdentity?.thread || null, turn: state.fallbackIdentity?.turn || null, cause: "prepared_result_unavailable", authorization: metrics.authorization || "masked", authorizationCoverage: metrics.authorizationCoverage || "none", matchedNames: metrics.matchedNames || 0, replacements: metrics.replacements || 0, reason: replyReason, eventType: terminalType, restoredNames: Object.keys(state.restoredTokens).length }));
    } catch {
    }
    return;
  }
  try {
    console.info("NERO_COMPANY_GUARD_RECEIPT " + JSON.stringify({ id: state.receiptId, phase, ok, requestChecked: state.requestChecked === true, reason: replyReason, eventType: terminalType, restoredNames: Object.keys(state.restoredTokens || {}).length }));
  } catch {
  }
}
export {
  PREPARED,
  onEvent,
  onRequest,
  onResponse,
  prepareRequest
};
