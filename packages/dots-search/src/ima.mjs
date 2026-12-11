import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const BASE_URL = "https://ima.qq.com/openapi/wiki/v1";
const ERROR = "[magpie-ima-search]";

async function readCredential(fileName) {
  try {
    return (await readFile(path.join(os.homedir(), ".config", "ima", fileName), "utf8")).trim();
  } catch {
    return "";
  }
}

async function credentials(options) {
  const clientId = options?.imaClientId
    || process.env.IMA_CLIENT_ID
    || process.env.IMA_OPENAPI_CLIENTID
    || await readCredential("client_id");
  const apiKey = options?.imaApiKey
    || process.env.IMA_API_KEY
    || process.env.IMA_OPENAPI_APIKEY
    || await readCredential("api_key");
  if (!clientId || !apiKey) {
    throw new Error("IMA 未配置：请设置 IMA_CLIENT_ID 与 IMA_API_KEY，或把凭证保存到 ~/.config/ima/");
  }
  return { clientId, apiKey };
}

async function request(apiPath, body, { clientId, apiKey }, signal) {
  const response = await fetch(`${BASE_URL}/${apiPath}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "ima-openapi-clientid": clientId,
      "ima-openapi-apikey": apiKey,
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new Error(`IMA ${apiPath}: HTTP ${response.status}`);
  }
  const data = await response.json();
  if (data.code !== 0) {
    throw new Error(`IMA ${apiPath}: ${data.msg}`);
  }
  return data.data;
}

export async function imaSearch({
  query,
  knowledgeBaseId,
  timeoutMs,
  maxResults,
  options,
  signal,
  requestFn = request,
} = {}) {
  const credentialsValue = await credentials(options);
  const searchOptions = { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)) };
  const knowledge = await requestFn("search_knowledge", {
    query,
    knowledge_base_id: knowledgeBaseId,
    cursor: "",
  }, credentialsValue, searchOptions.signal);
  const pages = [];
  for (const item of (knowledge.info_list ?? []).slice(0, maxResults)) {
    try {
      const media = await requestFn("get_media_info", { media_id: item.media_id }, credentialsValue, searchOptions.signal);
      const url = media.url_info?.url;
      if (url) {
        pages.push({
          title: item.title,
          url,
          text: item.highlight_content || "来自 IMA 个人知识库",
        });
      }
    } catch (error) {
      console.warn(`${ERROR} get_media_info failed: ${error?.message ?? error}`);
    }
  }
  return pages;
}
