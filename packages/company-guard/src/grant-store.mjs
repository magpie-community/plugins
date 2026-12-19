import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import * as zlib from "node:zlib";
import {Readable} from "node:stream";
import { createHash, randomBytes } from "node:crypto";
import {inspectRequest} from "./protocols.js";
import {currentAuthorization, reviewOrigin, sessionIdentity, sessionWorkspace} from "./session-authorization.js";

export const hash = s => createHash("sha256").update(s).digest("hex");
export const configRoot = () => path.join(path.isAbsolute(process.env.XDG_CONFIG_HOME || "") ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), ".config"), "magpie");
export const stateRoot = explicit => explicit || path.join(configRoot(), "company-guard");
export const grantPath = (root, session) => path.join(root, "grants", hash(session) + ".json");

export async function secureDir(dir, create = false) {
  if (create) await fs.mkdir(dir, {recursive: true, mode: 0o700});
  const s = await fs.lstat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || (s.mode & 0o077)) throw new Error("insecure_grant_directory");
}
export async function readGrant(root, session) {
  await secureDir(root); await secureDir(path.join(root, "grants"));
  const f = await fs.open(grantPath(root, session), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await f.stat();
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o077) || s.size > 4 * 1024 * 1024) throw new Error("insecure_grant_record");
    const record = JSON.parse(await f.readFile("utf8"));
    if (record.v !== 2 && s.size > 16384) throw new Error("insecure_grant_record");
    return record;
  } finally { await f.close(); }
}
const HEADER_LIMIT = 256 * 1024;
export function trustedReviewFile(stat, uid) {
  return stat.isFile() && stat.uid === uid && !(stat.mode & 0o022);
}
async function* headerChunks(file) {
  for (let offset = 0; offset < HEADER_LIMIT + 8192;) {
    const chunk = Buffer.alloc(8192);
    const {bytesRead} = await file.read(chunk,0,chunk.length,offset);
    if (!bytesRead) break;
    offset += bytesRead;
    yield chunk.subarray(0,bytesRead);
  }
}

// Bound compressed input and decoded output independently. Stop at line one.
async function firstHeader(file, compressed) {
  const input = Readable.from(headerChunks(file),{objectMode:false, highWaterMark:8192});
  const stream = compressed ? zlib.createZstdDecompress() : input;
  if (compressed) input.on("error",error=>stream.destroy(error)).pipe(stream);
  try {
    const buffer = Buffer.alloc(HEADER_LIMIT);
    let pos = 0;
    for await (const chunk of stream) {
      const end = chunk.indexOf(10);
      const n = end < 0 ? chunk.length : end;
      if (pos + n >= HEADER_LIMIT) return null;
      chunk.copy(buffer,pos,0,n);
      pos += n;
      if (end >= 0) {
        const header = JSON.parse(buffer.toString("utf8",0,pos));
        return header.type === "session_meta" ? header.payload : null;
      }
    }
    return null;
  } finally { input.destroy(); stream.destroy(); }
}

// A configured root may be a link. Never follow a link below that resolved root.
export async function reviewHeader(thread) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(thread)) return null;
  const started = parseInt(thread.slice(0, 13).replace("-", ""), 16);
  const home = await fs.realpath(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  const root = await fs.stat(home);
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o022)) return null;
  const matches = [];
  for (const offset of [0, -1, 1]) {
    const day = new Date(started + offset * 86400000).toISOString().slice(0,10).replaceAll("-", "/");
    const dir = path.join(home, "sessions", day);
    let names;
    try {
      if (await fs.realpath(dir) !== dir) return null;
      names = await fs.readdir(dir);
    } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    for (const name of names) {
      if (name.startsWith("rollout-") && [".jsonl",".jsonl.zst"].some(ext=>name.endsWith("-"+thread+ext))) matches.push(path.join(dir,name));
    }
  }
  if (matches.length !== 1 || await fs.realpath(matches[0]) !== matches[0]) return null;
  const file = await fs.open(matches[0], constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!trustedReviewFile(stat,process.getuid())) return null;
    return await firstHeader(file,matches[0].endsWith(".zst"));
  } finally { await file.close(); }
}

// Check the normalized identity independently of the metadata parser.
export function matchesReviewOrigin(origin, receipt, ctx) {
  return !!origin && origin.parent === ctx.session && origin.thread === receipt.thread &&
    origin.turn === receipt.turn && receipt.task === ctx.session &&
    ["local","magpie-key"].includes(ctx.origin);
}

export async function reviewAuthorization(receipt, ctx, metadata) {
  const masked = reason => ({managed:true,record:null,reason});
  if (receipt.requestSource !== "guardian_review") return null;
  const {record,mac} = currentAuthorization(ctx.session,ctx);
  if (record?.allowApprovalReview !== true) return masked("independent_approval_review");
  const origin = reviewOrigin(metadata,ctx);
  if (!matchesReviewOrigin(origin,receipt,ctx)) return masked("review_identity_unverified");
  try {
    const header = await reviewHeader(receipt.thread);
    if (header?.source?.subagent?.other === "guardian" && header.thread_source === "guardian_review" &&
        header.id === receipt.thread && header.parent_thread_id === ctx.session && header.cwd === record.workspace &&
        (!ctx.cwd || ctx.cwd === record.workspace)) {
      return {managed:true,record,mac,reason:record.coverage === "all" ? "review_all_active" : "review_names_active"};
    }
  } catch { /* Missing or malformed local metadata keeps the request masked. */ }
  return masked("review_identity_unverified");
}

export async function writeGrant(root, session, record) {
  await secureDir(root, true); await secureDir(path.join(root, "grants"), true);
  const file = grantPath(root, session), temp = file + "." + randomBytes(8).toString("hex");
  await fs.writeFile(temp, JSON.stringify(record) + "\n", {flag: "wx", mode: 0o600});
  try { await fs.rename(temp, file); } finally { await fs.rm(temp, {force: true}); }
}
export async function revokeGrant(root, session, turn = null) {
  let record; try { record = await readGrant(root, session); } catch (e) { if (e.code === "ENOENT") return; throw e; }
  if (turn && record.turn !== turn) return;
  await fs.unlink(grantPath(root, session));
}

const pendingWrites = new Map();
function authorizationRequested(value) {
  if(typeof value!=="string"||value.length>200||/(?:^|\n)\s*>|```|~~~/.test(value))return false;
  let text=value.trim().replace(/[*_`]/g,"").replace(/\s+/g,"").replace(/(?:[，,]?(?:谢谢|麻烦了)|吧|一下)?[。！!]*$/,"");
  const scope="(?:(?:本|当前|这个|该|此|这次|本次|本轮)(?:会话|对话|任务|聊天)(?:中|里)?的?|本轮|本次)";
  text=text.replace(/^(?:(?:我)?(?:想要?|希望|需要)|请(?:帮我|帮忙|为我)?|帮我|麻烦(?:帮我)?|我要)/,"").replace(/^(?:我)?(?:申请|请求)/,"");
  text=text.replace(new RegExp("^(?:对|为|给|将|让|把)?"+scope),"").replace(/^(?:我)?(?:申请|请求)/,"");
  // Match the whole current user request. Questions, explanations, quoted
  // examples and instructions to restore masking cannot create applications.
  const names="(?:公司名称|公司名|企业名称|企业名|名称)?";
  return new RegExp("^(?:(?:取消|关闭|停止|停用)(?:一下)?(?:对)?(?:"+scope+")?"+names+"脱敏|"+names+"(?:不再|不|不用|无需|不需要)脱敏|原名(?:放行|授权)|(?:放行|允许|保留|使用|允许使用)(?:公司|企业)?原名)$").test(text);
}
const requestDirectory = root => path.join(root,"authorization-requests");
export async function listAuthorizationRequests(root, {rejected=false} = {}) {
  const dir = requestDirectory(root);
  try { await secureDir(root); await secureDir(dir); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const rows = [];
  for (const name of (await fs.readdir(dir)).filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
    const fd = await fs.open(path.join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 4096) continue;
      const row = JSON.parse(await fd.readFile("utf8"));
      const eligible=rejected?row.state==="closed"&&row.resolution==="rejected"&&Date.parse(row.closedAt)>Date.now()-7*86400000:row.state==="pending"&&row.requestedAt>Date.now()-86400000;
      if (row.v === 1 && eligible && row.id===name.slice(0,-5) && typeof row.session === "string" && typeof row.workspace === "string") rows.push(row);
    } finally { await fd.close(); }
  }
  return rows.sort((a,b)=>rejected?Date.parse(b.closedAt)-Date.parse(a.closedAt):b.requestedAt-a.requestedAt).slice(0,rejected?100:64);
}

export async function observeAuthorizationRequest(body, ctx) {
  const id = sessionIdentity(body,ctx), workspace = sessionWorkspace(body,ctx);
  if (!id || !workspace || !authorizationRequested(inspectRequest(body,ctx.protocol).user?.text)) return;
  return queueAuthorizationRequest(stateRoot(ctx.options?.stateDir),id,workspace,"message");
}

export async function queueAuthorizationRequest(root, id, workspace, source = "receipt") {
  const requestId = hash(id.session+"\0"+id.turn);
  const previous = pendingWrites.get(root) || Promise.resolve();
  const current = previous.catch(()=>{}).then(async () => {
    const dir = requestDirectory(root); await secureDir(root,true); await secureDir(dir,true);
    for(const name of (await fs.readdir(dir)).filter(n=>/^[a-f0-9]{64}\.json$/.test(n))){const file=path.join(dir,name),stat=await fs.lstat(file);if(stat.isFile()&&!stat.isSymbolicLink()&&stat.mtimeMs<Date.now()-7*24*60*60*1000)await fs.unlink(file);}
    const pending=await listAuthorizationRequests(root),existing=pending.find(r=>r.session===id.session&&r.workspace===workspace);
    if(existing)return existing;
    if(pending.length>=64)return null;
    const row = {v:1,id:requestId,...id,workspace,source,state:"pending",requestedAt:Date.now()};
    const text=JSON.stringify(row)+"\n";if(Buffer.byteLength(text)>4096)throw new Error("invalid_request");
    try { await fs.writeFile(path.join(dir,requestId+".json"),text,{flag:"wx",mode:0o600}); }
    catch (error) { if (error.code !== "EEXIST") throw error;return null; }
    return row;
  });
  pendingWrites.set(root,current);
  try { return await current; } finally { if(pendingWrites.get(root)===current)pendingWrites.delete(root); }
}

export async function closeAuthorizationRequest(root, id, resolution) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("invalid_request");
  if(resolution!==undefined&&resolution!=="rejected")throw new Error("invalid_request");
  const dir = requestDirectory(root); await secureDir(dir);
  // Keep a small marker so retries of the same user turn do not recreate it.
  const file = path.join(dir,id+".json"), fd = await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  let row; try {const stat=await fd.stat();if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>4096)throw new Error("invalid_request");row=JSON.parse(await fd.readFile("utf8"));} finally { await fd.close(); }
  if(resolution&&row.state!=="pending")throw new Error("request_expired");
  const closed={...row,state:"closed",...(resolution?{resolution,closedAt:new Date().toISOString()}: {})};
  const temp=file+"."+randomBytes(8).toString("hex");
  await fs.writeFile(temp,JSON.stringify(closed)+"\n",{flag:"wx",mode:0o600});
  try { await fs.rename(temp,file); } finally { await fs.rm(temp,{force:true}); }
  return closed;
}

export async function legacyTaskGrants(root) {
  const dir=path.join(root,"grants");
  try { await secureDir(root); await secureDir(dir); } catch(error) {if(error.code==="ENOENT")return [];throw error;}
  const rows=[];
  for(const name of (await fs.readdir(dir)).filter(n=>/^[a-f0-9]{64}\.json$/.test(n))) {
    const fd=await fs.open(path.join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW);
    let session;try{const stat=await fd.stat();if(stat.size>4*1024*1024||!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077))continue;session=JSON.parse(await fd.readFile("utf8")).session;}finally{await fd.close();}
    if(typeof session!=="string")continue;
    const row=await readGrant(root,session);
    if(row.v===2&&row.scope==="session_task"&&row.state==="active"&&row.mode==="original"&&Array.isArray(row.names))rows.push(row);
  }
  return rows;
}
