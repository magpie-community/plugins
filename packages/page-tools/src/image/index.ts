import { endpoint, loadSettings, scrubSecrets, type RuntimeEnv, type ToolsConfig } from "../config.ts";
import type { McpContent, McpServerDef } from "../mcp-http.ts";
import { storeBuffer } from "../media-store.ts";
import { readBodyWithCap, safeFetchPublic, type FetchFn, type LookupFn } from "../safe-fetch.ts";

const INLINE_IMAGE_CAP = 4 * 1024 * 1024;
const MODEL_CACHE_TTL_MS = 60_000;

export interface ImageModelInfo {
  id: string;
  label: string;
}

interface ModelCacheEntry {
  at: number;
  models: ImageModelInfo[];
}

const modelCache = new Map<string, ModelCacheEntry>();

export function resetImageModelCache(): void {
  modelCache.clear();
}

function magpieOrigin(env: RuntimeEnv): string {
  try {
    return new URL(env.magpieLocalUrl).origin;
  } catch {
    return "";
  }
}

function authHeaders(cfg: ToolsConfig): Record<string, string> {
  // The optional gateway key is only ever sent to the magpieLocalUrl origin;
  // every image backend call in this file targets exactly that origin.
  return cfg.image.apiKey ? { Authorization: `Bearer ${cfg.image.apiKey}` } : {};
}

export async function fetchImageModels(
  env: RuntimeEnv,
  cfg: ToolsConfig,
  opts?: { fetchFn?: FetchFn; force?: boolean },
): Promise<ImageModelInfo[]> {
  const cacheKey = `${env.magpieLocalUrl}|${cfg.image.apiKey ? "key" : "nokey"}`;
  const now = Date.now();
  const hit = modelCache.get(cacheKey);
  if (!opts?.force && hit && now - hit.at <= MODEL_CACHE_TTL_MS) return hit.models;

  const fetchFn: FetchFn = opts?.fetchFn ?? ((input, init) => fetch(input, init));
  const res = await fetchFn(endpoint(env.magpieLocalUrl, "/v1/models?kind=image"), {
    headers: { ...authHeaders(cfg) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Magpie image model list HTTP ${res.status}`);
  }
  const body = (await res.json()) as any;
  const arr = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
  const models: ImageModelInfo[] = [];
  for (const item of arr) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    const label =
      typeof item.magpie_label === "string" && item.magpie_label
        ? item.magpie_label
        : typeof item.display_name === "string" && item.display_name
          ? item.display_name
          : item.id;
    models.push({ id: item.id, label });
  }
  modelCache.set(cacheKey, { at: now, models });
  return models;
}

export function resolveImageModel(
  requested: string | undefined,
  cfg: ToolsConfig,
  models: ImageModelInfo[],
): string {
  const ids = models.map((m) => m.id);
  if (requested && requested.trim()) {
    const wanted = requested.trim();
    if (ids.includes(wanted)) return wanted;
    throw new Error(
      ids.length > 0
        ? `image model not enabled in Magpie: ${wanted} (available: ${ids.join(", ")})`
        : `image model not enabled in Magpie: ${wanted} (no image models are enabled)`,
    );
  }
  if (cfg.image.defaultModel && ids.includes(cfg.image.defaultModel)) return cfg.image.defaultModel;
  if (ids.length > 0) return ids[0];
  throw new Error(
    'no image model enabled in Magpie — enable an image model in Magpie first (see GET /v1/models?kind=image)',
  );
}

export async function fetchReferenceImage(
  ref: string,
  timeoutMs: number,
  opts?: { lookupFn?: LookupFn; fetchFn?: FetchFn },
): Promise<{ buf: Buffer; mimeType: string; filename: string }> {
  if (ref.startsWith("data:")) {
    const m = ref.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/is);
    if (!m) throw new Error("invalid data URI reference image");
    const buf = Buffer.from(m[2].replace(/\s/g, ""), "base64");
    if (buf.byteLength === 0) throw new Error("empty data URI reference image");
    if (buf.byteLength > 25 * 1024 * 1024) throw new Error("reference image too large (>25 MiB)");
    const ext = m[1].split("/")[1].replace("jpeg", "jpg");
    return { buf, mimeType: m[1], filename: `reference.${ext}` };
  }
  if (!/^https?:\/\//i.test(ref)) {
    throw new Error("reference_images entries must be http(s) URLs or data URIs");
  }
  const res = await safeFetchPublic(ref, {
    timeoutMs,
    lookupFn: opts?.lookupFn,
    fetchFn: opts?.fetchFn,
  });
  if (!res.ok) throw new Error(`reference image download HTTP ${res.status}`);
  const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
  if (!mime.startsWith("image/")) throw new Error(`reference URL is not an image (${mime})`);
  const buf = await readBodyWithCap(res, 25 * 1024 * 1024);
  const ext = mime.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return { buf, mimeType: mime, filename: `reference.${ext}` };
}

interface GeneratedImage {
  buf: Buffer;
  mimeType: string;
}

export function detectImageMime(b64: string): string {
  if (b64.startsWith("data:image/")) {
    const m = b64.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
    if (m) return m[1];
  }
  const head = b64.slice(0, 12);
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("UklGR")) return "image/webp";
  if (head.startsWith("R0lGOD")) return "image/gif";
  return "image/png";
}

export async function downloadIfUrl(
  item: any,
  env: RuntimeEnv,
  cfg: ToolsConfig,
  timeoutMs: number,
  opts?: { lookupFn?: LookupFn; fetchFn?: FetchFn },
): Promise<GeneratedImage | null> {
  if (typeof item?.b64_json === "string" && item.b64_json) {
    const raw = item.b64_json.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").replace(/\s/g, "");
    return { buf: Buffer.from(raw, "base64"), mimeType: detectImageMime(item.b64_json) };
  }
  if (typeof item?.url === "string" && item.url) {
    let targetUrl: URL;
    try {
      targetUrl = new URL(item.url);
    } catch {
      return null;
    }
    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
      return null;
    }
    const origin = magpieOrigin(env);
    // The gateway key is attached only when the result URL lives on the
    // magpieLocalUrl origin itself; anywhere else the fetch is keyless and
    // passes the SSRF guard. safeFetchPublic also strips the Authorization
    // header if a redirect chain ever leaves that origin.
    const headers = origin && targetUrl.origin === origin ? authHeaders(cfg) : {};
    const res = await safeFetchPublic(targetUrl.toString(), {
      timeoutMs,
      headers,
      allowOrigin: origin || undefined,
      lookupFn: opts?.lookupFn,
      fetchFn: opts?.fetchFn,
    });
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    return { buf: await readBodyWithCap(res, 50 * 1024 * 1024), mimeType: mime.startsWith("image/") ? mime : "image/png" };
  }
  return null;
}

function buildImageContent(
  images: GeneratedImage[],
  meta: Record<string, unknown>,
  env: RuntimeEnv,
): McpContent[] {
  const content: McpContent[] = [];
  const stored: Array<Record<string, unknown>> = [];
  images.forEach((img, i) => {
    const rec = storeBuffer(img.buf, img.mimeType, undefined, env.dataDir, env.publicUrl);
    if (img.buf.byteLength <= INLINE_IMAGE_CAP) {
      content.push({ type: "image", data: img.buf.toString("base64"), mimeType: img.mimeType });
    }
    stored.push({ index: i, url: rec.url, bytes: rec.bytes, mimeType: rec.mimeType });
  });
  content.push({
    type: "text",
    text: JSON.stringify({ ...meta, images: stored }, null, 2),
  });
  return content;
}

async function callMagpieImages(
  env: RuntimeEnv,
  cfg: ToolsConfig,
  path: string,
  body: Record<string, unknown> | FormData,
  timeoutMs: number,
): Promise<any> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await fetch(endpoint(env.magpieLocalUrl, path), {
    method: "POST",
    headers: {
      ...authHeaders(cfg),
      ...(isForm ? {} : { "Content-Type": "application/json" }),
    },
    body: isForm ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw Object.assign(new Error(`${path} HTTP ${res.status}: ${scrubSecrets(text, [], env)}`), {
      status: res.status,
    });
  }
  return res.json();
}

function sizeQualityArgs(args: Record<string, unknown>, cfg: ToolsConfig) {
  const size = typeof args.size === "string" && args.size.trim() ? args.size.trim() : cfg.image.defaultSize;
  const quality = typeof args.quality === "string" && args.quality.trim() ? args.quality.trim() : cfg.image.defaultQuality;
  const n = Math.min(4, Math.max(1, Math.floor(Number(args.n) || 1)));
  return { size, quality, n };
}

async function collectImages(
  resp: any,
  env: RuntimeEnv,
  cfg: ToolsConfig,
  timeoutMs: number,
): Promise<GeneratedImage[]> {
  const arr = Array.isArray(resp?.data) ? resp.data : [];
  const images: GeneratedImage[] = [];
  for (const item of arr) {
    const img = await downloadIfUrl(item, env, cfg, timeoutMs);
    if (img) images.push(img);
  }
  return images;
}

async function generateImages(
  args: Record<string, unknown>,
  env: RuntimeEnv,
): Promise<{ content: McpContent[] }> {
  const cfg = loadSettings(env.dataDir);
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required");
  const models = await fetchImageModels(env, cfg);
  const model = resolveImageModel(typeof args.model === "string" ? args.model : undefined, cfg, models);
  const { size, quality, n } = sizeQualityArgs(args, cfg);
  const timeoutMs = cfg.image.timeoutMs;

  const body: Record<string, unknown> = { model, prompt, n };
  if (size && size !== "auto") body.size = size;
  if (quality && quality !== "auto") body.quality = quality;
  const resp = await callMagpieImages(env, cfg, "/v1/images/generations", body, timeoutMs);
  const images = await collectImages(resp, env, cfg, timeoutMs);
  if (images.length === 0) throw new Error("Magpie returned no image data");
  return {
    content: buildImageContent(images, { model, size, quality, n: images.length, endpoint: "images/generations" }, env),
  };
}

async function editImages(
  args: Record<string, unknown>,
  env: RuntimeEnv,
): Promise<{ content: McpContent[] }> {
  const cfg = loadSettings(env.dataDir);
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required");
  const refs = Array.isArray(args.reference_images) ? args.reference_images.map((r) => String(r)) : [];
  if (refs.length === 0) throw new Error("reference_images is required (array of http(s) URLs or data URIs)");
  if (refs.length > 4) throw new Error("at most 4 reference images");
  const models = await fetchImageModels(env, cfg);
  const model = resolveImageModel(typeof args.model === "string" ? args.model : undefined, cfg, models);
  const { size, quality, n } = sizeQualityArgs(args, cfg);
  const timeoutMs = cfg.image.timeoutMs;

  const form = new FormData();
  form.set("model", model);
  form.set("prompt", prompt);
  form.set("n", String(n));
  if (size && size !== "auto") form.set("size", size);
  if (quality && quality !== "auto") form.set("quality", quality);
  for (const ref of refs) {
    const img = await fetchReferenceImage(ref, Math.min(timeoutMs, 30000));
    const blob = new Blob([new Uint8Array(img.buf)], { type: img.mimeType });
    form.append("image[]", blob, img.filename);
  }

  const resp = await callMagpieImages(env, cfg, "/v1/images/edits", form, timeoutMs);
  const images = await collectImages(resp, env, cfg, timeoutMs);
  if (images.length === 0) throw new Error("Magpie returned no image data");
  return {
    content: buildImageContent(images, { model, size, quality, n: images.length, endpoint: "images/edits" }, env),
  };
}

export function createImageServerDef(getEnv: () => RuntimeEnv): McpServerDef {
  return {
    serverName: "image-gen",
    tools: [
      {
        name: "generate_image",
        description:
          "Generate images with an image model enabled in the local Magpie gateway. Returns inline image content plus signed download URLs.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            model: { type: "string", description: "optional image model id enabled in Magpie (see image_status); default = configured default or first available" },
            size: { type: "string" },
            n: { type: "number", minimum: 1, maximum: 4 },
            quality: { type: "string" },
          },
          required: ["prompt"],
        },
      },
      {
        name: "edit_image",
        description:
          "Edit/generate images with a Magpie-enabled image model using reference images (public http(s) URLs or data URIs) via the images/edits endpoint.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            reference_images: { type: "array", items: { type: "string" } },
            model: { type: "string" },
            size: { type: "string" },
            n: { type: "number", minimum: 1, maximum: 4 },
            quality: { type: "string" },
          },
          required: ["prompt", "reference_images"],
        },
      },
      {
        name: "image_status",
        description: "List the image models enabled in the local Magpie gateway plus the configured defaults.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    handlers: {
      generate_image: (args) => generateImages(args, getEnv()),
      edit_image: (args) => editImages(args, getEnv()),
      async image_status() {
        const env = getEnv();
        const cfg = loadSettings(env.dataDir);
        let models: ImageModelInfo[] = [];
        let reachable = false;
        let error = "";
        try {
          models = await fetchImageModels(env, cfg, { force: true });
          reachable = true;
        } catch (err) {
          error = scrubSecrets(err instanceof Error ? err.message : String(err), [], env).slice(0, 200);
        }
        const status = {
          ready: reachable && models.length > 0,
          reachable,
          ...(error ? { error } : {}),
          magpieLocalUrl: env.magpieLocalUrl,
          defaultModel: cfg.image.defaultModel,
          defaultSize: cfg.image.defaultSize,
          defaultQuality: cfg.image.defaultQuality,
          hasGatewayKey: Boolean(cfg.image.apiKey),
          models,
        };
        return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
      },
    },
    backendForTool() {
      return "image-gen";
    },
  };
}
