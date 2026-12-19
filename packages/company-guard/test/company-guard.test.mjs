import test, {after} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {randomBytes} from "node:crypto";
import {sign} from "../src/crypto.js";
import {prepareRequest, onRequest, onResponse, onEvent, PREPARED} from "../src/company-guard.js";
import {onRequest as hookRequest, onResponse as hookResponse} from "../company-guard.hooks.mjs";
import {newReceipt,retainReceipts} from "../src/receipts.mjs";
import {getReceiptReport,getRetainedReceiptRows} from "../src/receipt-report.mjs";
import {onRequest as middlewareRequest, onResponse as middlewareResponse, onEvent as middlewareEvent} from "../dist/company-guard.middleware.js";
import {initializeOptions,requireSupportedHost,validateCompanyRules,companyRulesRevision} from "../src/local-options.mjs";
import {signAuthorization,readAuthorization,planAuthorizationEntries,AUTHORIZATION_ENTRY_LIMIT,receiptAuthorizationTarget,receiptAuthorizationSessions} from "../src/session-authorization.js";
import {queueAuthorizationRequest,listAuthorizationRequests,closeAuthorizationRequest,reviewHeader,trustedReviewFile,reviewAuthorization,matchesReviewOrigin} from '../src/grant-store.mjs';
import * as pageEntry from "../receipt-page.mjs";
import {recordRuleRevision,recordAuthorizationEvent,readAuditHistory} from '../src/rule-history.mjs';

// Synthetic fixtures only: no user credentials, companies, grants or history.
const NAME = ["单元", "测试", "科技", "有限", "公司"].join("");
const SESSION = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";
const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const keyFields = ["authKey", "receiptReadKey", "authorizationKey"];
const newKeys = () => Object.fromEntries(keyFields.map(field => [field, randomBytes(32).toString("hex")]));
test("plugin entry exposes only the host factory",()=>assert.deepEqual(Object.keys(pageEntry),["ReceiptPage"]));
test("rule editing validates the same names as the request processor without mutating options",()=>{
  const companies=[{name:NAME,aliases:[NAME.slice(0,4),NAME.slice(0,2)]}],before=JSON.stringify(companies);
  const result=validateCompanyRules(companies);
  assert.equal(result.ruleCount,1);assert.equal(result.nameCount,3);
  assert.equal(result.revision,companyRulesRevision(companies));
  assert.equal(result.revision,companyRulesRevision([{aliases:companies[0].aliases,name:NAME}]));
  assert.equal(JSON.stringify(companies),before);
  assert.notEqual(result.revision,companyRulesRevision([NAME]));
  assert.deepEqual(validateCompanyRules([]),{ruleCount:0,nameCount:0,revision:companyRulesRevision([])});
});
test("rule editing rejects malformed, numeric, repeated and oversized lists",()=>{
  for(const value of [null,{},[null],[{name:NAME,aliases:NAME}]])assert.throws(()=>validateCompanyRules(value),/invalid_rules/);
  for(const value of [[SESSION],[NAME+'\n'],[{name:NAME,aliases:[null]}]])assert.throws(()=>validateCompanyRules(value),/invalid_names/);
  assert.throws(()=>validateCompanyRules([NAME,NAME]),/duplicate_names/);
  assert.throws(()=>validateCompanyRules([{name:NAME,aliases:[NAME]}]),/duplicate_names/);
  assert.throws(()=>validateCompanyRules(Array(513).fill(NAME)),/too_many_names/);
});
function context(protocol, options = {}) {
  return {protocol, origin:"local", agent:"codex", session:SESSION, cwd:"/tmp/company-guard-fixture", state:{},
    options:{...newKeys(), companies:[NAME], ...options}, reject(status, message) { throw new Error(status + ": " + message); }};
}
const metadata = () => ({thread_source:"user", thread_id:SESSION, turn_id:TURN});
function request(protocol, text = NAME) {
  const body = {
    responses:() => ({input:[{role:"user", content:[{type:"input_text", text}]}]}),
    chat:() => ({messages:[{role:"user", content:text}]}),
    anthropic:() => ({messages:[{role:"user", content:[{type:"text", text}]}]}),
    gemini:() => ({contents:[{role:"user", parts:[{text}]}]})
  }[protocol]();
  body.client_metadata = metadata();
  return body;
}
function prepare(protocol, options) {
  const ctx = context(protocol, options), body = request(protocol);
  prepareRequest(body, ctx);
  assert.equal(ctx.state.guard.ready, true);
  assert(!JSON.stringify(body).includes(NAME));
  const token = Object.keys(ctx.state.guard.reverse)[0];
  assert(token?.startsWith("[[NERO_ORG_"));
  return {ctx, body, token};
}

test("multiple aliases each match and restore their original spelling",()=>{
  const aliases=[NAME.slice(0,4),NAME.slice(0,2)],original=[NAME,...aliases].join("\n");
  const ctx=context("responses",{companies:[{name:NAME,aliases}]}),body=request("responses",original);
  prepareRequest(body,ctx);
  assert.equal(ctx.state.guard.metrics.replacedNames,3);
  assert.deepEqual(new Set(Object.values(ctx.state.guard.reverse)),new Set([NAME,...aliases]));
  const response={output:[{type:"message",content:[{type:"output_text",text:body.input[0].content[0].text}]}]};
  onResponse(response,ctx);assert.equal(response.output[0].content[0].text,original);
});

test("schema value fields are protected by source and released middleware without changing structural keys",()=>{
  for(const prepare of [prepareRequest,middlewareRequest]){
    const ctx=context('responses'),body=request('responses');
    body.tools=[{type:'function',name:'lookup',parameters:{type:'object',properties:{default:{type:'string',const:NAME,default:NAME,examples:[NAME,{company:NAME}]}},required:['default']}}];
    prepare(body,ctx);
    const schema=body.tools[0].parameters;
    assert.equal(body.tools[0].name,'lookup');assert.equal(schema.properties.default.type,'string');assert.deepEqual(schema.required,['default']);
    assert(!JSON.stringify(schema).includes(NAME));
    assert(Object.values(ctx.state.guard.reverse).includes(NAME));
  }
});

for (const protocol of ["responses", "chat", "anthropic", "gemini"]) {
  test(protocol + ": request masking and reply restoration", () => {
    const {ctx, token} = prepare(protocol);
    const response = {
      responses:() => ({output:[{type:"message", content:[{type:"output_text", text:token}]}]}),
      chat:() => ({choices:[{message:{role:"assistant", content:token}}]}),
      anthropic:() => ({content:[{type:"text", text:token}]}),
      gemini:() => ({candidates:[{content:{parts:[{text:token}]}}]})
    }[protocol]();
    onResponse(response, ctx);
    assert(JSON.stringify(response).includes(NAME));
    assert(!JSON.stringify(response).includes(token));
  });

  test(protocol + ": restore a name split across streaming chunks", t => {
    const {ctx, token} = prepare(protocol);
    const confirmations=[], info=console.info;
    ctx.state.guard.receiptId=SESSION;
    console.info=value=>confirmations.push(value);
    t.after(()=>{console.info=info;});
    const events = [token.slice(0, 19), token.slice(19)].map((text, index) => ({
      responses:() => ({type:"response.output_text.delta", output_index:0, content_index:0, delta:text}),
      chat:() => ({choices:[{index:0, delta:{content:text}, finish_reason:index ? "stop" : null}]}),
      anthropic:() => ({type:"content_block_delta", index:0, delta:{type:"text_delta", text}}),
      gemini:() => ({candidates:[{index:0, content:{parts:[{text}]}, ...(index ? {finishReason:"STOP"} : {})}]})
    }[protocol]()));
    const output = events.map(event => {
      const restored = onEvent(event, ctx);
      assert(restored);
      return protocol === "responses" ? restored.delta : protocol === "chat" ? restored.choices[0].delta.content :
        protocol === "anthropic" ? restored.delta.text : restored.candidates[0].content.parts[0].text;
    }).join("");
    assert.equal(output, NAME);
    assert.equal(ctx.state.guard.failed, false);
    if (["chat","gemini"].includes(protocol)) {
      const row=confirmations.map(line=>JSON.parse(line.slice("NERO_COMPANY_GUARD_RECEIPT ".length))).find(r=>r.phase==="reply_processed");
      assert.equal(row.ok,true);
      assert.equal(row.eventType,protocol+".completed");
    }
  });

  test(protocol + ": mask company names in tool arguments", () => {
    const ctx = context(protocol), args = {company_name:NAME};
    const body = {
      responses:() => ({input:[{type:"function_call", name:"lookup", call_id:"fixture", arguments:JSON.stringify(args)}]}),
      chat:() => ({messages:[{role:"assistant", tool_calls:[{id:"fixture", type:"function", function:{name:"lookup", arguments:JSON.stringify(args)}}]}]}),
      anthropic:() => ({messages:[{role:"assistant", content:[{type:"tool_use", id:"fixture", name:"lookup", input:args}]}]}),
      gemini:() => ({contents:[{role:"model", parts:[{functionCall:{name:"lookup", args}}]}]})
    }[protocol]();
    prepareRequest(body, ctx);
    assert.equal(ctx.state.guard.ready, true);
    assert(!JSON.stringify(body).includes(NAME));
    assert.equal(Object.values(ctx.state.guard.reverse)[0], NAME);
    // Reuse the same tool input as structured results, including a nested
    // dataset and a binary field that must not be rewritten.
    const result={data:[{data:NAME},{company_name:NAME}],type:"tool_result"};
    const value={data:result,attachment:{type:"base64",data:NAME},id:NAME};
    const output={
      responses:()=>({input:[{type:"function_call_output",output:value}]}),
      chat:()=>({messages:[{role:"tool",content:[value]}]}),
      anthropic:()=>({messages:[{role:"user",content:[{type:"tool_result",content:[value]}]}]}),
      gemini:()=>({contents:[{role:"user",parts:[{functionResponse:{response:value}}]}]})
    }[protocol]();
    for (const processRequest of [prepareRequest,middlewareRequest]) {
      const copy=structuredClone(output), target=context(protocol);
      processRequest(copy,target);
      assert.equal(target.state.guard.metrics.scopes.tool_results.replacements,2);
      assert.equal(JSON.stringify(copy).split(NAME).length-1,2);
    }
  });
}

function authorization(ctx, state = "active", coverage = "names") {
  return signAuthorization({v:1, session:SESSION, workspace:ctx.cwd, state, coverage,
    names:coverage === "all" ? [] : [NAME], created:Date.now()}, ctx.options.authKey);
}
for (const coverage of ["names", "all"]) {
  test("session authorization: " + coverage + " approval and revocation", () => {
    const ctx = context("responses"), body = request("responses");
    ctx.options.sessionAuthorizations = [authorization(ctx, "active", coverage)];
    prepareRequest(body, ctx);
    assert(JSON.stringify(body).includes(NAME));
    assert.equal(ctx.state.guard.metrics.authorizationCoverage, coverage);
    ctx.options.sessionAuthorizations = [authorization(ctx, "revoked", coverage)];
    const next = request("responses");
    prepareRequest(next, ctx);
    assert(!JSON.stringify(next).includes(NAME));
    assert.equal(ctx.state.guard.metrics.authorizationReason, "session_revoked");
  });
}
test("revoked sessions do not exhaust authorization slots; active and legacy limits remain enforced", () => {
  const ctx=context("responses"),key=ctx.options.authKey;
  const record=(session,state="active")=>({v:1,session,workspace:ctx.cwd,state,coverage:"all",names:[],created:Date.now()});
  let entries=[];
  for(let index=0;index<AUTHORIZATION_ENTRY_LIMIT+6;index++){
    const session=SESSION+"_"+index;
    entries=planAuthorizationEntries(entries,record(session),key).entries;
    entries=planAuthorizationEntries(entries,record(session,"revoked"),key).entries;
    assert.equal(entries.length,1);
    assert.equal(readAuthorization(entries[0],key).state,"revoked");
  }
  entries=planAuthorizationEntries(entries,record(SESSION),key).entries;
  assert.equal(entries.length,1);
  ctx.options.sessionAuthorizations=entries;
  const approved=request("responses");prepareRequest(approved,ctx);
  assert(JSON.stringify(approved).includes(NAME));

  const fullRevoked=Array.from({length:64},(_,index)=>signAuthorization(record(SESSION+"_"+index,"revoked"),key));
  assert.equal(planAuthorizationEntries(fullRevoked,record(SESSION),key).entries.length,1,"existing 64 revoked records must recover without hand-editing options");
  const fullActive=Array.from({length:AUTHORIZATION_ENTRY_LIMIT},(_,index)=>signAuthorization(record(SESSION+"_"+index),key));
  ctx.options.sessionAuthorizations=fullActive;ctx.session=fullActive.at(-1).session;
  const last=request("responses");last.client_metadata.thread_id=ctx.session;
  prepareRequest(last,ctx);assert(JSON.stringify(last).includes(NAME),"the request runtime must honor the last grant in a full table");
  const before=JSON.stringify(fullActive);
  assert.throws(()=>planAuthorizationEntries(fullActive,record(SESSION),key),/authorization_too_large/);
  assert.equal(JSON.stringify(fullActive),before,"capacity rejection cannot evict active grants");
  const revoked=planAuthorizationEntries(fullActive,record(SESSION+"_0","revoked"),key).entries;
  assert.equal(planAuthorizationEntries(revoked,record(SESSION),key).entries.length,AUTHORIZATION_ENTRY_LIMIT,"revoking a full table frees a slot for the next approval");

  const legacySession=SESSION+"_legacy",marker=signAuthorization(record(legacySession,"revoked"),key);
  const protectedPlan=planAuthorizationEntries([marker],record(SESSION),key,new Set([legacySession]));
  assert(protectedPlan.entries.some(e=>e.session===legacySession),"legacy-backed revocation cannot be discarded");
  assert(!planAuthorizationEntries(protectedPlan.entries,record(TURN),key).entries.some(e=>e.session===legacySession),"marker can be removed once the independent grant is gone");
  const large=Array.from({length:63},(_,index)=>signAuthorization({...record(SESSION+"_"+index),workspace:"/"+"x".repeat(50000)},key));
  assert.throws(()=>planAuthorizationEntries(large,{...record(SESSION),workspace:"/"+"x".repeat(50000)},key),/authorization_too_large/,"the size limit remains in force");
});
test("authorization cannot cross sessions or workspaces; altered seals do not authorize", () => {
  const ctx = context("responses"), approved = authorization(ctx);
  ctx.options.sessionAuthorizations = [approved];
  const other = request("responses"); other.client_metadata.thread_id = TURN; ctx.session = TURN;
  prepareRequest(other, ctx); assert(!JSON.stringify(other).includes(NAME));
  ctx.session = SESSION; ctx.cwd += "/different";
  const moved = request("responses"); prepareRequest(moved, ctx); assert(!JSON.stringify(moved).includes(NAME));
  ctx.cwd = "/tmp/company-guard-fixture";
  ctx.options.sessionAuthorizations = [{...approved, mac:"0".repeat(64)}];
  const altered = request("responses"); prepareRequest(altered, ctx); assert(!JSON.stringify(altered).includes(NAME));
});

// An installation test points the process-wide XDG_CONFIG_HOME at its own
// folder, and initializeOptions reads it again after every await. A test the
// runner gives up on keeps writing (a write in flight can't be cancelled), so
// these tests run one at a time: each starts once the one before has ended,
// its cleanup included, and the file waits for the last one (Bun holds a
// file's after hook to its 5s hook budget). Their fsyncs can take seconds
// each on a busy disk, so they get INSTALLATION_TIMEOUT instead of the
// runner's default 5s (#2294).
const INSTALLATION_TIMEOUT = 120_000;
let installations = Promise.resolve();
after(() => installations);
test("unsupported hosts reject initialization before writing settings", async () => {
  for (const platform of ["win32","linux"]) assert.throws(()=>requireSupportedHost(platform),/仅支持 macOS/);
  assert.throws(()=>requireSupportedHost("darwin",null),/仅支持 macOS/);
  if (process.platform !== "darwin") {
    await assert.rejects(initializeOptions({}), /仅支持 macOS/);
    assert(!process.env.COMPANY_GUARD_PREVIOUS_ROOT && process.env.COMPANY_GUARD_REQUIRE_PREVIOUS !== "1", "Run upgrade validation on macOS");
  }
});
function installationTest(name, fn) {
  if (process.platform !== "darwin") return test.skip(name + " (macOS only)", fn);
  test(name, {timeout:INSTALLATION_TIMEOUT}, async () => {
    const previous = installations, cleanups = [];
    let ended;
    installations = new Promise(resolve => { ended = resolve; });
    try {
      await previous;
      await fn({after:cleanup => { cleanups.push(cleanup); }});
    } finally {
      try { for (const cleanup of cleanups.reverse()) await cleanup(); }
      finally { ended(); }
    }
  });
}
async function installation(t, supplied = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "company-guard-test-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = directory;
  t.after(async () => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; await fs.rm(directory, {recursive:true, force:true}); });
  const configDirectory = path.join(directory, "magpie"); await fs.mkdir(configDirectory, {mode:0o700});
  const configFile = path.join(configDirectory, "plugins.json");
  const config = {plugins:[{spec:ROOT, options:{companies:[NAME], ...supplied}}, {spec:"fixture-other", options:{keep:true}}], prefer:{fixture:"fixture-other"}};
  await fs.writeFile(configFile, JSON.stringify(config), {mode:0o600});
  return {options:{...config.plugins[0].options}, configFile, keyFile:path.join(configDirectory, "company-guard", "keys.json"), config};
}
installationTest("fresh install generates three private persistent keys and preserves unrelated settings", async t => {
  const setup = await installation(t);
  const options = await initializeOptions(setup.options);
  for (const field of keyFields) assert.match(options[field], /^[a-f0-9]{64}$/);
  assert.equal(new Set(keyFields.map(field => options[field])).size, 3);
  assert.equal((await fs.stat(setup.keyFile)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(setup.keyFile))).mode & 0o777, 0o700);
  const saved = JSON.parse(await fs.readFile(setup.configFile));
  assert.deepEqual(saved.plugins[1], setup.config.plugins[1]); assert.deepEqual(saved.prefer, setup.config.prefer);
  const again = await initializeOptions({...saved.plugins[0].options});
  const auditRoot=path.dirname(setup.keyFile);
  await recordRuleRevision(auditRoot,options.companies);await recordRuleRevision(auditRoot,options.companies);
  const history=await readAuditHistory(auditRoot);
  assert.equal(history.rules.length,1);assert.equal(history.rules[0].revision,companyRulesRevision(options.companies));
  assert(!JSON.stringify(history).includes(NAME));
  for (const field of keyFields) assert.equal(again[field], options[field]);
  assert.equal((await fs.stat(setup.configFile)).mode & 0o777, 0o600);
});
installationTest("a pinned GitHub installation initializes without a local-path registration", async t => {
  const setup = await installation(t);
  setup.config.plugins[0].spec = "github:cyanask/magpie-company-guard#main";
  await fs.writeFile(setup.configFile, JSON.stringify(setup.config));
  const options = await initializeOptions(setup.options);
  const saved = JSON.parse(await fs.readFile(setup.configFile));
  for (const field of keyFields) assert.equal(saved.plugins[0].options[field], options[field]);
});
for (const spec of ["@magpie-community/middleware-company-guard", "@magpie-community/middleware-company-guard@0.4.7"]) {
  installationTest("community installation initializes: " + spec, async t => {
    const setup = await installation(t);
    setup.config.plugins[0].spec = spec;
    await fs.writeFile(setup.configFile, JSON.stringify(setup.config));
    const options = await initializeOptions(setup.options);
    const saved = JSON.parse(await fs.readFile(setup.configFile));
    for (const field of keyFields) assert.equal(saved.plugins[0].options[field], options[field]);
  });
}
installationTest("duplicate installations are rejected instead of changing both entries", async t => {
  const setup = await installation(t);
  setup.config.plugins.push({spec:"github:cyanask/magpie-company-guard"});
  const before = JSON.stringify(setup.config); await fs.writeFile(setup.configFile, before);
  await assert.rejects(initializeOptions(setup.options), /installation_not_unique/);
  assert.equal(await fs.readFile(setup.configFile, "utf8"), before);
});
installationTest("existing keys, explicit port and signed authorizations survive initialization", async t => {
  const keys = newKeys(), ctx = context("responses", keys), approved = authorization(ctx);
  const setup = await installation(t, {...keys, receiptPort:3478, sessionAuthorizations:[approved]});
  const before = await fs.readFile(setup.configFile, "utf8");
  const options = await initializeOptions(setup.options);
  assert.equal(await fs.readFile(setup.configFile, "utf8"), before);
  assert.equal(options.receiptPort, 3478);
  for (const field of keyFields) assert.equal(options[field], keys[field]);
  const body = request("responses"); prepareRequest(body, context("responses", options));
  assert(JSON.stringify(body).includes(NAME));
});
installationTest("partial configuration retains its existing protection key", async t => {
  const authKey = randomBytes(32).toString("hex"), setup = await installation(t, {authKey});
  const options = await initializeOptions(setup.options);
  assert.equal(options.authKey, authKey);
  assert.match(options.receiptReadKey, /^[a-f0-9]{64}$/);
  assert.match(options.authorizationKey, /^[a-f0-9]{64}$/);
});
installationTest("concurrent initializers share one complete key file", async t => {
  const setup = await installation(t);
  const results = await Promise.all(Array.from({length:6}, () => initializeOptions({...setup.options})));
  for (const options of results) for (const field of keyFields) assert.equal(options[field], results[0][field]);
  assert.deepEqual(JSON.parse(await fs.readFile(setup.keyFile)), Object.fromEntries(keyFields.map(field => [field, results[0][field]])));
});
installationTest("invalid existing options are rejected without overwriting configuration", async t => {
  const setup = await installation(t, {authKey:"invalid"});
  const before = await fs.readFile(setup.configFile, "utf8");
  await assert.rejects(initializeOptions(setup.options), /invalid_existing_key/);
  assert.equal(await fs.readFile(setup.configFile, "utf8"), before);
  await assert.rejects(fs.stat(setup.keyFile), {code:"ENOENT"});
});
installationTest("corrupt or conflicting stored keys are preserved and rejected", async t => {
  const setup = await installation(t); await initializeOptions(setup.options);
  const original = await fs.readFile(setup.keyFile, "utf8");
  await assert.rejects(initializeOptions({...setup.options, authKey:randomBytes(32).toString("hex")}), /key_conflict/);
  assert.equal(await fs.readFile(setup.keyFile, "utf8"), original);
  await fs.writeFile(setup.keyFile, "invalid-json");
  await assert.rejects(initializeOptions(setup.options), /invalid_key_file/);
  assert.equal(await fs.readFile(setup.keyFile, "utf8"), "invalid-json");
});
installationTest("symlinked or permissive key files are rejected", async t => {
  const setup = await installation(t); await initializeOptions(setup.options);
  await fs.chmod(setup.keyFile, 0o644);
  await assert.rejects(initializeOptions(setup.options), /invalid_key_file/);
  await fs.chmod(setup.keyFile, 0o600);
  const target = setup.keyFile + ".saved"; await fs.rename(setup.keyFile, target); await fs.symlink(target, setup.keyFile);
  await assert.rejects(initializeOptions(setup.options), /invalid_key_file/);
});
installationTest("fresh hook preparation and native middleware share keys and remove the private envelope", async t => {
  const setup = await installation(t), body = request("responses"), hook = context("responses", setup.options);
  hook.options = setup.options;
  await hookRequest(body, hook);
  assert(body[PREPARED]);
  const signed = structuredClone(body);
  const native = context("responses", JSON.parse(await fs.readFile(setup.configFile)).plugins[0].options);
  const messages=[], info=console.info;
  console.info=value=>messages.push(value);
  t.after(()=>{console.info=info;});
  middlewareRequest(body, native);
  assert.equal((await getReceiptReport({root:path.dirname(setup.keyFile)})).rows[0].statusCode,"awaiting_completion");
  assert.equal(body[PREPARED], undefined);
  assert(!JSON.stringify(body).includes(NAME));
  for (const field of keyFields) assert(!JSON.stringify(body).includes(native.options[field]));
  const token = Object.keys(native.state.guard.reverse)[0], reply = {output:[{content:[{type:"output_text", text:token}]}]};
  middlewareEvent({type:"response.completed",response:reply}, native);
  middlewareResponse(reply, native); assert(JSON.stringify(reply).includes(NAME));
  console.info=info;
  assert.equal(messages.length,1);
  assert.equal(JSON.parse(messages[0].slice("NERO_COMPANY_GUARD_RECEIPT ".length)).requestChecked,true);
  const now = Date.now, expiry = JSON.parse(signed[PREPARED].payload).expires;
  try {
    Date.now = () => expiry + 1;
    const retry = structuredClone(signed), restored = context("responses",native.options);
    middlewareRequest(retry,restored);
    assert.equal(retry[PREPARED],undefined);
    assert.equal(restored.state.guard.reverse[token],NAME);
    assert(!JSON.stringify(retry).includes(NAME));
    const other = structuredClone(signed);
    other.client_metadata.turn_id = SESSION;
    assert.throws(()=>middlewareRequest(other,context("responses",native.options)),/过期/);
    const invalid = structuredClone(signed);
    invalid[PREPARED].mac = "";
    assert.throws(()=>middlewareRequest(invalid,context("responses",native.options)),/签名不匹配/);
    Date.now = () => expiry + 5001;
    assert.throws(()=>middlewareRequest(structuredClone(signed),context("responses",native.options)),/过期/);
  } finally { Date.now = now; }

  // Magpie can reload the middleware before replacing its running hook.
  // Exercise both mixed pairs when the previous release is available.
  if (process.env.COMPANY_GUARD_REQUIRE_PREVIOUS === "1")
    assert(process.env.COMPANY_GUARD_PREVIOUS_ROOT,"升级检查必须指定当前安装版本的独立目录");
  if (process.env.COMPANY_GUARD_PREVIOUS_ROOT) {
    const prior = await fs.realpath(process.env.COMPANY_GUARD_PREVIOUS_ROOT);
    const manifest = async root => JSON.parse(await fs.readFile(path.join(root,"package.json"),"utf8"));
    const before = await manifest(prior), next = await manifest(ROOT);
    assert.equal(before.name,next.name);
    assert.notEqual(before.version,next.version);
    assert.notEqual(prior,await fs.realpath(ROOT));
    const previous = file => import(pathToFileURL(path.resolve(process.env.COMPANY_GUARD_PREVIOUS_ROOT,file)).href);
    const oldHook=await previous("company-guard.hooks.mjs");
    const oldMiddleware=await previous("dist/company-guard.middleware.js");
    for(const [producer,consumer] of [[oldHook.onRequest,middlewareRequest],[hookRequest,oldMiddleware.onRequest]]) {
      const opts={...native.options,stateDir:path.join(path.dirname(setup.keyFile),"mixed")};
      const incoming=await producer(request("responses"),context("responses",opts));
      const gateway=context("responses",opts);
      delete gateway.cwd; delete gateway.origin; delete gateway.session;
      consumer(incoming,gateway);
      assert(!JSON.stringify(incoming).includes(NAME));
      assert.equal(incoming[PREPARED],undefined);
      assert.equal(Object.values(gateway.state.guard.reverse)[0],NAME);
      const key = Object.keys(gateway.state.guard.reverse)[0];
      const response = structuredClone(reply);
      response.output[0].content[0].text = key;
      (consumer === middlewareRequest ? middlewareResponse : oldMiddleware.onResponse)(response,gateway);
      assert.equal(response.output[0].content[0].text,NAME);
    }
    const opts={...native.options,stateDir:path.join(path.dirname(setup.keyFile),"mixed")};
    const previousCtx=context("responses",opts);
    previousCtx.options.sessionAuthorizations=[authorization(previousCtx,"active","all")];
    const incoming=await oldHook.onRequest(request("responses"),previousCtx);
    assert(JSON.stringify(incoming.input).includes(NAME));
    if (JSON.parse(incoming[PREPARED].payload).grant) {
      assert.throws(()=>middlewareRequest(incoming,context("responses",opts)),/授权已变更/);
      const current = await hookRequest(request("responses"),previousCtx);
      oldMiddleware.onRequest(structuredClone(current),context("responses",previousCtx.options));
      assert.throws(()=>oldMiddleware.onRequest(current,context("responses",opts)),/授权已变更/);
    } else {
      middlewareRequest(incoming,context("responses",opts));
      assert(!JSON.stringify(incoming).includes(NAME));
    }
  }

  // Reuse this real hook/middleware exchange to exercise confirmation loss.
  const root=path.dirname(setup.keyFile), appLog=path.join(root,"app.log"), day=hook.state.receipt.startedAt.slice(0,10);
  await fs.writeFile(appLog,messages.join("\n")+"\n",{mode:0o600});
  await retainReceipts(root,undefined,appLog);
  const file=path.join(root,"receipts",day+".jsonl"), records=(await fs.readFile(file,"utf8")).trim().split("\n").map(JSON.parse);
  const report=async(saved=[]) => (await getReceiptReport({day,root,appLog,records:saved})).rows.find(r=>r.id===hook.state.receipt.id);
  assert.equal((await report()).statusCode,"completed");
  assert.equal((await report()).completionSource,"stream");
  assert.equal((await report()).agent,"codex");
  await fs.writeFile(appLog,"");
  assert.equal((await report()).statusCode,"completed","persisted confirmations survive log rotation");
  const original=await fs.readFile(file,'utf8'),damaged=original+JSON.stringify(records[0]).slice(0,-1);
  await fs.writeFile(file,damaged);
  await retainReceipts(root,undefined,appLog);
  assert.equal((await report()).statusCode,'completed');
  const backups=await fs.readdir(path.join(root,'receipt-recovery'));
  assert.equal(backups.length,1);
  assert.equal(await fs.readFile(path.join(root,'receipt-recovery',backups[0]),'utf8'),damaged);
  assert.equal((await getReceiptReport({day,root,appLog})).health.recoveredFiles,1);
  await retainReceipts(root,records[0],appLog);
  assert.equal((await getReceiptReport({day,root,appLog})).health.writeFailed,false);
  await fs.chmod(file,0o644);
  await assert.rejects(retainReceipts(root,undefined,appLog),/unsafe_receipt_file/);
  assert.equal((await getReceiptReport({day,root,appLog})).health.writeFailed,true);
  await fs.chmod(file,0o600);await retainReceipts(root,undefined,appLog);
  assert.equal((await getReceiptReport({day,root,appLog})).health.writeFailed,false);
  await fs.unlink(file);
  assert.equal((await report(records)).statusCode,"completed","fixed snapshots survive recent-window eviction");
  assert.equal((await report(records.filter(r=>r.phase!=="request_checked"))).statusCode,"request_confirmation_missing");
  await hookResponse(reply,{...hook,success:false});
  assert.equal((await report(records)).statusCode,"call_incomplete","explicit failed completion is never promoted by a stream checkpoint");
  await hookResponse({output:[{content:[{type:"output_text",text:token}]}]},{...hook,success:true});
  assert.equal((await report(records)).statusCode,"restoration_residue","actual residual tokens still fail");
});

test("receipt requests require a verified Codex directory and session states survive receipt eviction",()=>{
  const ctx=context("responses"),row={id:TURN,task:SESSION,thread:SESSION,agent:"codex",at:new Date().toISOString(),authorizationWorkspace:ctx.cwd};
  assert.equal(receiptAuthorizationTarget(row).workspace,ctx.cwd);
  for(const invalid of [{...row,agent:"claude"},{...row,thread:TURN},{...row,authorizationWorkspace:null},{...row,authorizationWorkspace:"relative"}])assert.equal(receiptAuthorizationTarget(invalid),null);
  const all=authorization(ctx,"active","all"),names=authorization(ctx,"active","names");
  assert.equal(receiptAuthorizationSessions([],[all],ctx.options.authKey)[0].authorizationState,"all");
  assert.equal(receiptAuthorizationSessions([row,{...row,id:SESSION,authorizationWorkspace:null,agent:null}],[],ctx.options.authKey).length,1,"old receipt display merges only when one verified directory is known");
  assert.equal(receiptAuthorizationSessions([row],[names],ctx.options.authKey)[0].authorizationState,"names");
  const different=receiptAuthorizationSessions([{...row,authorizationWorkspace:ctx.cwd+"/other"}],[all],ctx.options.authKey);
  assert(different.some(r=>r.workspace===ctx.cwd+"/other"&&r.authorizationState==="masked"));
  const pending=receiptAuthorizationSessions([row],[],ctx.options.authKey,[{session:SESSION,workspace:ctx.cwd}]);assert(pending[0].pending);assert.equal(pending[0].receiptId,TURN);
  assert(receiptAuthorizationSessions([row],[{...all,mac:"0".repeat(64)}],ctx.options.authKey).every(r=>r.authorizationState!=="all"));
});
installationTest("receipt application reuses the pending queue and cannot grant authorization",async t=>{
  const setup=await installation(t),root=path.dirname(setup.keyFile),before=await fs.readFile(setup.configFile,"utf8");
  const first=await queueAuthorizationRequest(root,{session:SESSION,turn:TURN},ROOT);
  const again=await queueAuthorizationRequest(root,{session:SESSION,turn:SESSION},ROOT);
  assert.equal(first.id,again.id);const pending=await listAuthorizationRequests(root);assert.equal(pending.length,1);assert.equal(pending[0].source,"receipt");
  assert.equal(await fs.readFile(setup.configFile,"utf8"),before);await assert.rejects(fs.stat(path.join(root,"grants")),{code:"ENOENT"});
  const closed=await closeAuthorizationRequest(root,first.id,'rejected');assert.equal((await listAuthorizationRequests(root)).length,0);assert.equal(closed.resolution,'rejected');assert(closed.closedAt);
  await recordAuthorizationEvent(root,{at:closed.closedAt,session:SESSION,action:'reject',coverage:'none',nameCount:0,requestId:first.id});
  const audit=await readAuditHistory(root);assert.equal(audit.authorizations[0].action,'reject');assert.equal(audit.authorizations[0].session,SESSION);assert.equal(await fs.readFile(setup.configFile,'utf8'),before);
  await assert.rejects(closeAuthorizationRequest(root,first.id,'rejected'),/request_expired/);
  assert.equal(await queueAuthorizationRequest(root,{session:SESSION,turn:TURN},ROOT),null,'a retry of the rejected turn cannot recreate its pending application');
  const rejected=await listAuthorizationRequests(root,{rejected:true});assert.equal(rejected.length,1);assert.equal(rejected[0].id,first.id);
  const stale={id:TURN,task:SESSION,thread:SESSION,agent:'codex',at:new Date().toISOString(),authorizationWorkspace:null};
  const state=receiptAuthorizationSessions([stale],[],setup.options.authKey,[],rejected)[0];assert.equal(state.reapplyRequestId,first.id);assert.equal(state.workspace,ROOT);assert.equal(state.authorizationState,'masked');
  assert(receiptAuthorizationSessions([{...stale,authorizationWorkspace:ROOT+'/other'}],[],setup.options.authKey,[],rejected).every(r=>r.workspace!==ROOT+'/other'||!r.reapplyRequestId),'a different verified workspace never reuses the rejected scope');
  const renewed=await queueAuthorizationRequest(root,{session:SESSION,turn:SESSION},ROOT);assert.notEqual(renewed.id,first.id);assert.equal((await listAuthorizationRequests(root)).length,1);assert.equal(await fs.readFile(setup.configFile,'utf8'),before);
});
installationTest("independent Codex approval review has its own thread receipt and remains masked", async t => {
  const setup = await installation(t);
  const options = await initializeOptions(setup.options);
  const ctx = context("responses", options);
  ctx.options.sessionAuthorizations = [authorization(ctx, "active", "all")];
  const body = request("responses");
  body.client_metadata = {"x-codex-turn-metadata": JSON.stringify({
    ...metadata(), thread_source:"guardian_review", thread_id:TURN
  })};
  const checked = await hookRequest(body, ctx);
  assert(!JSON.stringify(checked.input).includes(NAME));
  const report = await getReceiptReport({root:path.dirname(setup.keyFile)});
  const row = report.rows.find(r => r.id === ctx.state.receipt.id);
  assert.equal(row.requestSource, "guardian_review");
  assert.equal(row.authorizationReason, "independent_approval_review");
  assert.equal(row.authorizationCoverage, "none");
  assert.equal(row.thread, TURN);
  assert.equal(row.task, SESSION);
  assert.equal(receiptAuthorizationTarget(row), null);

  // Even an opted-in parent cannot confer access using request metadata alone.
  const opted = signAuthorization({...readAuthorization(ctx.options.sessionAuthorizations[0],options.authKey),allowApprovalReview:true},options.authKey);
  ctx.options.sessionAuthorizations = [opted];
  const next = request("responses");
  next.client_metadata = body.client_metadata;
  const masked = await hookRequest(next,ctx);
  assert(!JSON.stringify(masked.input).includes(NAME));
  const after = await getReceiptReport({root:path.dirname(setup.keyFile)});
  assert.equal(after.rows.find(r=>r.id===ctx.state.receipt.id).authorizationReason,"review_identity_unverified");
});
installationTest("a prepared Guardian review belongs to one originating chat, reviewer and turn", async t => {
  const setup = await installation(t);
  const options = await initializeOptions(setup.options);
  const ctx = context("responses", options);
  ctx.options.sessionAuthorizations = [authorization(ctx, "active", "all")];
  const review = {...metadata(), thread_source:"guardian_review", thread_id:TURN, parent_thread_id:SESSION};
  const body = request("responses");
  body.client_metadata = {"x-codex-turn-metadata":JSON.stringify(review),
    "x-codex-parent-thread-id":SESSION, "x-openai-subagent":"guardian", thread_id:TURN, turn_id:review.turn_id};
  const prepared = await hookRequest(body, ctx);
  const consume = (mutate, outer) => {
    const copy = structuredClone(prepared);
    if (mutate) mutate(copy.client_metadata);
    const native = {...context("responses", ctx.options), session:outer};
    middlewareRequest(copy, native);
    return copy;
  };
  assert(!JSON.stringify(consume(undefined, undefined).input).includes(NAME));
  assert.throws(() => consume(cm => {
    cm["x-codex-parent-thread-id"] = "changed-id";
    cm["x-codex-turn-metadata"] = JSON.stringify({...review, parent_thread_id:"changed-id"});
  }), /审批来源/);
  for (const field of ["parent_thread_id","thread_id","turn_id","thread_source"]) {
    assert.throws(() => consume(cm => {
      cm["x-codex-turn-metadata"] = JSON.stringify({...review, [field]:field === "thread_source" ? "other" : "changed-id"});
    }), /审批来源/);
  }
  assert.throws(() => consume(cm => {cm["x-codex-parent-thread-id"]="changed-id";}), /审批来源/);
  assert.throws(() => consume(undefined, TURN), /审批来源/);
  const stat = await fs.stat(setup.configFile);
  assert(trustedReviewFile(stat,process.getuid()));
  assert(!trustedReviewFile(stat,process.getuid()+1));
  await fs.chmod(setup.configFile,0o620);
  assert(!trustedReviewFile(await fs.stat(setup.configFile),process.getuid()));
  await fs.chmod(setup.configFile,0o600);
});

// The POSIX header checks also run without the macOS-only installation hook.
test("Guardian review: verify one private rollout and fail closed on each mismatch",
  {skip:typeof process.getuid!=="function", timeout:INSTALLATION_TIMEOUT}, async () => {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"company-guard-test-"));
  const previous=process.env.CODEX_HOME;
  try {
    // Scoped to this test process. Never search or write a user's sessions.
    process.env.CODEX_HOME=home;
    const started=new Date(), stamp=started.getTime().toString(16).padStart(12,"0");
    const thread=stamp.slice(0,8)+"-"+stamp.slice(8)+"-7"+TURN.slice(15);
    const day=started.toISOString().slice(0,10).replaceAll("-","/");
    const dir=path.join(home,"sessions",day), file=path.join(dir,"rollout-test-"+thread+".jsonl");
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const ctx=context("responses",{stateDir:path.join(home,"company-guard")});
    const base=readAuthorization(authorization(ctx,"active","all"),ctx.options.authKey);
    const seal=fields=>signAuthorization({...base,allowApprovalReview:true,...fields},ctx.options.authKey);
    const grant=seal({}), review={...metadata(),thread_id:thread,thread_source:"guardian_review",parent_thread_id:SESSION};
    const header={id:thread,thread_source:review.thread_source,source:{subagent:{other:"guardian"}},
      parent_thread_id:SESSION,cwd:ctx.cwd};
    const write=changes=>fs.writeFile(file,JSON.stringify({type:"session_meta",payload:{...header,...changes}})+"\n",{mode:0o600});
    const receipt=newReceipt(ctx,null,review);
    const origin={parent:SESSION,thread,turn:TURN};
    assert(matchesReviewOrigin(origin,receipt,ctx));
    assert(!matchesReviewOrigin({...origin,parent:TURN},receipt,ctx));
    const check=async (label,allowed,{entry=grant,cwd=ctx.cwd,parent=SESSION}={})=>{
      const body=request("responses"), target={...ctx,cwd,state:{},options:{...ctx.options,sessionAuthorizations:[entry]}};
      body.client_metadata={...review,parent_thread_id:parent};
      const result=await reviewAuthorization(receipt,target,body.client_metadata);
      assert.equal(!!result?.record,allowed,label);
      prepareRequest(body,target,result);
      assert.equal(target.state.guard.ready,true,label);
      const text=body.input[0].content[0].text;
      if (allowed) assert.equal(text,NAME,label);
      else assert.match(text,/^\[\[NERO_ORG_[a-f0-9]{24}\]\]$/,label);
    };
    await check("missing rollout",false);
    await write({});
    await check("verified opt-in",true);
    if (process.platform==="darwin") await checkReviewHandoff(header,ctx.options);
    await check("request workspace",false,{cwd:ctx.cwd+"/other"});
    await check("metadata parent",false,{parent:TURN});
    await check("disabled",false,{entry:seal({allowApprovalReview:false})});
    await check("revoked",false,{entry:seal({state:"revoked"})});
    for (const [label,change] of [
      ["header parent",{parent_thread_id:TURN}], ["header workspace",{cwd:ctx.cwd+"/other"}],
      ["subagent",{source:{subagent:{other:"user"}}}], ["thread source",{thread_source:"user"}],
      ["header id",{id:TURN}]
    ]) {
      await write(change);
      await check(label,false);
    }
    await write({});
    await fs.chmod(file,0o620);
    await check("group writable",false);
    await fs.chmod(file,0o600);
    const second=path.join(dir,"rollout-duplicate-"+thread+".jsonl");
    await fs.copyFile(file,second);
    await check("ambiguous rollout",false);
    await fs.unlink(second);
    await fs.writeFile(file,"{\n");
    await check("malformed first line",false);
    await write({});
    await check("verified after invalid headers",true);
  } finally {
    if (previous===undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME=previous;
    await fs.rm(home,{recursive:true,force:true});
  }
});

// Exercise both the default isolated header and the optional local header
// through the same macOS hook and the shipped middleware.
async function checkReviewHandoff(header, options) {
  assert(header?.thread_source==="guardian_review" && header.source?.subagent?.other==="guardian");
  const ctx={...context("responses",options),session:header.parent_thread_id,cwd:header.cwd};
  const otherParent=ctx.session===SESSION ? TURN : SESSION, otherCwd=ctx.cwd+"/other";
  const review={...metadata(),thread_source:header.thread_source,thread_id:header.id,parent_thread_id:ctx.session};
  const prepared=async (grant, override={}, fields={})=>{
    const body=request("responses");
    body.client_metadata={...review,...fields};
    return hookRequest(body,{...ctx,...override,state:{},options:{...options,sessionAuthorizations:[grant]}});
  };
  for (const coverage of ["all","names"]) {
    const base=readAuthorization(authorization(ctx,"active",coverage),options.authKey);
    const record={...base,session:ctx.session,allowApprovalReview:true};
    const seal=fields=>signAuthorization({...record,...fields},options.authKey);
    const grant=seal({}), body=await prepared(grant);
    const forward=(entries,edit={},preparedBody=body)=>{
      const native=context("responses",{...options,sessionAuthorizations:entries});
      const copy=structuredClone(preparedBody);
      Object.assign(copy.client_metadata,edit);
      middlewareRequest(copy,{...native,cwd:undefined,session:undefined});
      return copy;
    };
    assert(JSON.stringify(forward([grant]).input).includes(NAME));
    const revoked=seal({state:"revoked"}), disabled=seal({allowApprovalReview:false});
    for (const entries of [[],[grant,grant],[revoked],[disabled]])
      assert.throws(()=>forward(entries),/授权已变更/);
    // A changed grant normally fails the MAC check first. Bind the handoff
    // to the disabled grant as well, so only the opt-in recheck can stop it.
    const rebound=structuredClone(body), payload=JSON.parse(rebound[PREPARED].payload);
    payload.grant.mac=payload.review.grantMac=disabled.mac;
    rebound[PREPARED].payload=JSON.stringify(payload);
    rebound[PREPARED].mac=sign(options.authKey,rebound[PREPARED].payload);
    assert.throws(()=>forward([disabled],{},rebound),/授权已变更/);
    for (const edit of [{parent_thread_id:otherParent},{turn_id:SESSION},{thread_source:"user"}])
      assert.throws(()=>forward([grant],edit),/审批来源/);
    for(const masked of [
      await prepared(revoked),await prepared(disabled),
      await prepared(grant,{cwd:otherCwd}),
      await prepared(seal({workspace:otherCwd}),{cwd:undefined}),
      await prepared(grant,{}, {parent_thread_id:otherParent}),
      await prepared(seal({session:otherParent}),{session:otherParent},{parent_thread_id:otherParent}),
      await prepared(grant,{}, {thread_id:TURN})
    ]) assert(!JSON.stringify(masked.input).includes(NAME));
  }
}

// Optional local integration check. Use only a specified real session header,
// without committing a private rollout or reading its conversation.
if (process.env.COMPANY_GUARD_REVIEW_THREAD) installationTest("local Guardian header: opt-in, scope and handoff", async t => {
  const setup=await installation(t), options=await initializeOptions(setup.options);
  await checkReviewHandoff(await reviewHeader(process.env.COMPANY_GUARD_REVIEW_THREAD),options);
});
// Exercise the real hook -> bundled middleware handoff with the two option snapshots.
for (const coverage of ["all", "names"]) {
  installationTest("recheck the prepared " + coverage + " grant before forwarding", async t => {
    const setup = await installation(t);
    const options = await initializeOptions(setup.options);
    const hook = context("responses", options);
    const grant = authorization(hook, "active", coverage);
    hook.options.sessionAuthorizations = [grant];
    const prepared = await hookRequest(request("responses"), hook);
    const forward = (entries, edit, overrides = {}) => {
      const body = structuredClone(prepared);
      if (edit) edit(body);
      const ctx = {...context("responses", {...options, sessionAuthorizations:entries}), ...overrides};
      middlewareRequest(body, ctx);
      assert.equal(ctx.state.guard.ready, true);
      return body;
    };
    assert(JSON.stringify(forward([grant]).input).includes(NAME));
    // Use an ordinary user turn so the independent review checks cannot
    // conceal a regression in the expired, signed grant guard.
    const now=Date.now, expiry=JSON.parse(prepared[PREPARED].payload).expires;
    try {
      Date.now=()=>expiry+1;
      assert.throws(()=>forward([grant]),/过期/);
    } finally { Date.now=now; }
    // Activity in an unrelated session must not invalidate this authorization.
    const otherGrant = signAuthorization({...readAuthorization(grant, options.authKey), session:TURN}, options.authKey);
    assert(JSON.stringify(forward([grant,otherGrant]).input).includes(NAME));
    // The native middleware can lack cwd; the authenticated hook saw it.
    assert(JSON.stringify(forward([grant], null, {cwd:undefined,session:undefined}).input).includes(NAME));
    for (const replacement of [
      [], [authorization(hook, "revoked", coverage)],
      [signAuthorization({...readAuthorization(grant, options.authKey), requestId:TURN}, options.authKey)],
      [authorization(hook, "active", coverage === "all" ? "names" : "all")],
      [grant, grant]
    ]) {
      assert.throws(() => forward(replacement), /会话授权已变更/);
    }
    assert.throws(() => forward([grant], body => {body.client_metadata.turn_id = SESSION;}), /会话授权已变更/);
    assert.throws(() => forward([grant], null, {cwd:hook.cwd + "/other"}), /会话授权已变更/);
    const revoked = authorization(hook, "revoked", coverage);
    hook.options.sessionAuthorizations = [revoked];
    const fresh = await hookRequest(request("responses"), hook);
    middlewareRequest(fresh, context("responses", hook.options));
    assert(!JSON.stringify(fresh.input).includes(NAME));
  });
}
installationTest("full-session approval suppresses ordinary receipts; partial approvals and failures remain visible",async t=>{
  const setup=await installation(t),options=await initializeOptions(setup.options),root=path.dirname(setup.keyFile);
  const all=context("responses",options);all.options.sessionAuthorizations=[authorization(all,"active","all")];
  await hookRequest(request("responses"),all);assert.equal(all.state.receiptSuppressed,true);all.success=true;
  await hookResponse({output:[{content:[{type:"output_text",text:NAME}]}]},all);
  assert.equal((await getReceiptReport({root})).rows.length,0);
  const partial=context("responses",options);partial.options.sessionAuthorizations=[authorization(partial,"active","names")];
  await hookRequest(request("responses"),partial);assert.equal(partial.state.receiptSuppressed,false);
  let report=await getReceiptReport({root});assert.equal(report.rows.length,1);assert.equal(report.rows[0].authorizationCoverage,"names");assert.equal(report.rows[0].authorizationWorkspace,partial.cwd);
  let recent=await getRetainedReceiptRows(root);assert.deepEqual(recent.map(r=>r.id),report.rows.map(r=>r.id));assert.equal(recent[0].authorizationWorkspace,partial.cwd);
  const failed=context("responses",options);failed.options.sessionAuthorizations=[authorization(failed,"active","all")];
  await hookRequest(request("responses"),failed);failed.success=false;await hookResponse({},failed);
  report=await getReceiptReport({root});assert.equal(report.rows.find(r=>r.id===failed.state.receipt.id).statusCode,"call_incomplete");
  const revoked=context("responses",options);revoked.options.sessionAuthorizations=[authorization(revoked,"revoked","all")];
  await hookRequest(request("responses"),revoked);assert.equal(revoked.state.receiptSuppressed,false);
  assert((await getReceiptReport({root})).rows.some(r=>r.id===revoked.state.receipt.id&&r.authorizationReason==="session_revoked"));
  recent=await getRetainedReceiptRows(root);assert.equal(new Set(recent.map(r=>r.id)).size,3,"multiple receipt phases count once per request");
  const sessions=receiptAuthorizationSessions(recent,revoked.options.sessionAuthorizations,options.authKey).filter(r=>r.requestCount>0);assert.equal(sessions.reduce((n,s)=>n+s.requestCount,0),3);assert(sessions.every(r=>r.latestAt));
});
