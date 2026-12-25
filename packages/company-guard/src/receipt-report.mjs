import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {stateRoot} from "./grant-store.mjs";
import {readTail, readReceiptConfirmations, receiptCheckpoint, receiptAgent, receiptHealth, RECEIPT_LIMIT} from "./receipts.mjs";

// Read only request identity metadata from the same retained files as the receipt page.
export async function getRetainedReceiptRows(root = stateRoot()) {
  const dir=path.join(root,"receipts"),groups=new Map();let files;
  try{files=await fs.readdir(dir);}catch(error){if(error.code==="ENOENT")return [];throw error;}
  for(const file of files.filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))){
    for(const line of (await readTail(path.join(dir,file))).split("\n")){
      let row;try{row=JSON.parse(line);}catch{continue;}
      if(!/^[a-f0-9-]{36}$/i.test(row?.id||"")||typeof row.startedAt!=="string"||row.startedAt.slice(0,10)!==file.slice(0,10)||!Number.isFinite(Date.parse(row.startedAt))||!["prepared","response_observed","request_checked","reply_processed"].includes(row.phase))continue;
      const group=groups.get(row.id)||{id:row.id,at:row.startedAt};
      if(group.at!==row.startedAt)continue;
      if(row.phase==="prepared"||row.phase==="response_observed")group[row.phase]={task:row.task,thread:row.thread,agent:receiptAgent(row.agent),authorizationWorkspace:row.authorizationWorkspace||null};
      groups.set(row.id,group);
    }
  }
  return [...groups.values()].sort((a,b)=>b.at.localeCompare(a.at)||b.id.localeCompare(a.id)).slice(0,RECEIPT_LIMIT).map(({prepared,response_observed,...base})=>({...base,...(prepared||response_observed||{})}));
}

export async function getReceiptReport({day = new Date().toISOString().slice(0,10), root = stateRoot(), task, appLog, records = []} = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("invalid_date");
  if (task && !/^(?:[a-f0-9-]{36}|id-[a-f0-9]{24})$/i.test(task)) throw new Error("invalid_task");
  const parse = s => { try { return JSON.parse(s); } catch { return null; } };
  const current = (await readTail(path.join(root,"receipts",day+".jsonl"))).split("\n").map(parse).filter(Boolean);
  const grouped = new Map();
  for (const row of [...records, ...current]) {
    if (!/^[a-f0-9-]{36}$/i.test(row?.id || "") || row.startedAt?.slice(0,10) !== day || !["prepared", "response_observed", "request_checked", "reply_processed"].includes(row.phase)) continue;
    if (task && row.task !== task && row.thread !== task) continue;
    const g = grouped.get(row.id) || {};
    g[row.phase] = row; grouped.set(row.id,g);
  }
  const log = await readTail(appLog || path.join(os.homedir(),"Library","Logs","magpie","app.log"),4*1024*1024);
  for (const row of await readReceiptConfirmations(grouped.keys(), appLog, log)) grouped.get(row.id)[row.phase] = row;
  const owner = " middleware " + path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const middleware = owner + " [error]: ", marker = owner + " [info]: NERO_COMPANY_GUARD_DIAGNOSTIC ";
  const errors = [], counts = {}, recoveries = {};
  const count = (group,code) => { group[code]=(group[code]||0)+1; };
  for (const line of log.split("\n")) {
    const errorAt = line.indexOf(middleware);
    const codeAt = line.indexOf(marker);
    if (errorAt < 0 && codeAt < 0) continue;
    const at = new Date(line.slice(0,19).replaceAll("/","-").replace(" ","T"));
    if (!Number.isFinite(at.getTime()) || at.toISOString().slice(0,10)!==day) continue;
    if (codeAt >= 0) {
      const code = line.slice(codeAt + marker.length);
      if (["expiry_remasked","legacy_remasked"].includes(code)) count(recoveries,code);
      else if (["version_mismatch","grant_changed","identity_changed","expired","signature_invalid","check_failed"].includes(code)) {
        count(counts,code);
        errors.push({at:at.toISOString(),hook:"onRequest",code,requestId:null});
      }
      continue;
    }
    if (errorAt >= 0) {
      const match = /^(onRequest|onAccount|onProvider|onEvent|onResponse): (.*)$/.exec(line.slice(errorAt + middleware.length));
      if (!match) continue;
      const code=match[2] === "took too long" ? "callback_timeout" : "callback_error";
      count(counts,code==="callback_timeout" ? match[1]+"_timeout" : code);
      errors.push({at:at.toISOString(), hook:match[1], code, requestId:null});
    }
  }
  const rows = [...grouped.entries()].map(([id,g]) => {
    const p = g.prepared, reply = g.response_observed;
    const streamComplete = g.request_checked?.ok === true && g.reply_processed?.ok === true && g.reply_processed.reason === "processed" && ["response.completed", "message_stop", "chat.completed", "gemini.completed"].includes(g.reply_processed.eventType) && reply?.hostCompletionObserved !== false;
    const hostComplete = reply?.hostCompletionObserved === true && reply.replyCaptured === true;
    const completionSource = hostComplete ? "host" : streamComplete ? "stream" : null;
    let status = "未确认";
    if (p?.status === "failed" || (g.reply_processed?.ok === false && g.reply_processed.reason !== "upstream_incomplete") || reply?.remainingCurrentPlaceholders > 0) status = "处理失败";
    else if (["replaced","authorized","no_match"].includes(p?.status) && g.request_checked?.ok && g.reply_processed?.ok && completionSource) status = p?.status === "replaced" ? "已替换，回复处理完成" : p?.status === "authorized" ? "授权放行" : "未命中";
    let statusCode, statusLabel, statusReason;
    if (status === "处理失败") {
      statusCode = p?.status === "failed" ? "preparation_failed" : reply?.remainingCurrentPlaceholders > 0 ? "restoration_residue" : "reply_processing_failed";
      statusLabel = status; statusReason = statusCode === "preparation_failed" ? "输入保护准备失败。" : statusCode === "restoration_residue" ? "已采集的回复仍有本次名称代号。" : "插件记录了回复处理未成功；需核对调用终止原因。";
    } else if (status !== "未确认") {
      statusCode = "completed"; statusLabel = status; statusReason = completionSource === "stream" ? "同步检查、回复处理和正常流式结束事件均已确认；独立完成通知未保留。" : "准备、同步检查、回复处理和宿主完成记录均已核对。";
    } else if (reply?.hostCompletionObserved === false || g.reply_processed?.reason === "upstream_incomplete") {
      statusCode = "call_incomplete"; statusLabel = "调用未完成"; statusReason = "宿主未取得完整回复；可能为调用取消、上游失败、回复不完整或采集超限，不能直接判为还原故障。";
    } else if (!p) {
      statusCode = "preparation_missing"; statusLabel = "准备回执缺失"; statusReason = "未取得输入保护的准备记录。";
    } else if (p.confirmationMode === "combined" && !reply && !g.reply_processed && !g.request_checked &&
               Date.now()-Date.parse(p.startedAt) < 10*60*1000) {
      statusCode = "awaiting_completion"; statusLabel = "等待完成通知"; statusReason = "已记录输入准备，等待同步检查与回复处理一并确认。";
    } else if (!g.request_checked?.ok) {
      statusCode = "request_confirmation_missing"; statusLabel = "同步确认缺失"; statusReason = "缺少同步检查确认，不能认定输入保护已完成。";
    } else if (reply?.hostCompletionObserved && !reply.replyCaptured) {
      statusCode = "reply_capture_missing"; statusLabel = "回复采集缺失"; statusReason = "宿主报告完成，但未取得可核对的回复副本。";
    } else if (reply?.hostCompletionObserved && !g.reply_processed) {
      statusCode = "reply_confirmation_missing"; statusLabel = "回复确认缺失"; statusReason = "宿主已完成且已采集回复，但缺少插件处理确认；不能仅凭代号残留为零认定还原成功。";
    } else {
      statusCode = "awaiting_completion"; statusLabel = "等待完成通知"; statusReason = g.reply_processed?.ok ? "插件已确认回复处理，尚未取得宿主完整完成通知。" : "输入已检查，尚未取得完整的回复处理及宿主完成通知；这不证明请求仍在运行。";
    }
    return {requestSource:(p?.requestSource || reply?.requestSource)==="guardian_review" ? "guardian_review" : null,authorizationWorkspace:p?.authorizationWorkspace||null,rulesRevision:p?.rulesRevision||null,taskAliases:p?.taskAliases??null,aliasConflicts:p?.aliasConflicts??null,aliasLimitReached:p?.aliasLimitReached===true,id, task:p?.task || reply?.task, thread:p?.thread || reply?.thread, agent:receiptAgent(p?.agent || reply?.agent), at:p?.startedAt || reply?.startedAt, version:p?.version || reply?.version, status, statusCode, statusLabel, statusReason, completionSource, preparedStatus:p?.status || "not_observed", authorization:p?.authorization || "unknown", authorizationCoverage:p?.authorizationCoverage || "none", authorizationReason:p?.authorizationReason || "unknown", allowedOccurrences:p?.allowedOccurrences ?? null, matchedNames:p?.matchedNames ?? null, replacedNames:p?.replacedNames ?? null, replacements:p?.replacements ?? null, scopes:p?.scopes || {}, processingMs:p?.processingMs ?? null, requestChecked:!!g.request_checked?.ok, replyProcessingObserved:!!g.reply_processed, replyProcessingOK:g.reply_processed?.ok ?? null, replyProcessingReason:["processed","upstream_incomplete","restoration_incomplete"].includes(g.reply_processed?.reason) ? g.reply_processed.reason : null, replyEventType:["response.completed","response.failed","response.incomplete","message_stop","chat.completed","gemini.completed","error"].includes(g.reply_processed?.eventType) ? g.reply_processed.eventType : null, requestCheckpoint:receiptCheckpoint(g.request_checked), replyCheckpoint:receiptCheckpoint(g.reply_processed), restoredNames:g.reply_processed?.restoredNames ?? null, hostCompletionObserved:reply?.hostCompletionObserved ?? null, replyCaptured:reply?.replyCaptured ?? null, remainingCurrentPlaceholders:reply?.remainingCurrentPlaceholders ?? (streamComplete ? 0 : null)};
  }).sort((a,b)=>(b.at||"").localeCompare(a.at||""));
  return {health:await receiptHealth(root),date:day,rows,diagnostics:{counts,recoveries,events:errors.slice(-25), observed:errors.length, omitted:Math.max(0,errors.length-25), requestAttribution:"unavailable"},limits:["未命中不代表没有敏感名称", "无回执或宿主回调、日志缺失均不能视为已保护", "本地检查和还原记录不证明所有名称均被识别", "status保留兼容分组；statusCode、statusLabel和statusReason说明当前分类及证据缺口", "回调错误日志没有请求编号，不能据此归因到某一条回执", "本工具读取每日回执末尾8MiB及应用日志末尾4MiB；日志轮转或宿主限流可能造成确认缺失"]};
}
