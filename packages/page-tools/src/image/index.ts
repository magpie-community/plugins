import {
  endpoint,
  loadRuntimeEnv,
  loadSettings,
  resolveRemoteGateway,
  scrubSecrets,
} from "../config.ts";
import type { McpContent, McpServerDef } from "../mcp-http.ts";
import { storeBuffer } from "../media-store.ts";

const INLINE_IMAGE_CAP = 4 * 1024 * 1024;

// ChatGPT Image only: anything outside codex/gpt-image-* is rejected explicitly.
export function resolveImageModel(input: string | undefined, fallback: string): string {
  if (!input || !input.trim() || input.trim().toLowerCase() === "gpt") return fallback;
  const trimmed = input.trim();
  if (/^(?:codex\/)?gpt-image-/i.test(trimmed)) {
    return trimmed.toLowerCase().startsWith("codex/") ? trimmed : `codex/${trimmed}`;
  }
  throw new Error("only ChatGPT Image models (codex/gpt-image-*) are supported by image-gen");
}

const QUALITIES = ["low", "medium", "high", "xhigh", "max", "auto"];
const BACKGROUNDS = ["transparent", "opaque", "auto"];

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (h === "0.0.0.0" || h === "metadata.google.internal") return true;
  return false;
}

export async function fetchReferenceImage(
  ref: string,
  timeoutMs: number,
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
  const u = new URL(ref);
  if (isPrivateHost(u.hostname)) {
    throw new Error(`reference image URL host not allowed: ${u.hostname}`);
  }
  const res = await fetch(ref, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`reference image download HTTP ${res.status}`);
  const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
  if (!mime.startsWith("image/")) throw new Error(`reference URL is not an image (${mime})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > 25 * 1024 * 1024) throw new Error("reference image too large (>25 MiB)");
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

async function downloadIfUrl(
  item: any,
  key: string,
  timeoutMs: number,
): Promise<GeneratedImage | null> {
  if (typeof item?.b64_json === "string" && item.b64_json) {
    const raw = item.b64_json.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").replace(/\s/g, "");
    return { buf: Buffer.from(raw, "base64"), mimeType: detectImageMime(item.b64_json) };
  }
  if (typeof item?.url === "string" && item.url) {
    const res = await fetch(item.url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    return { buf: Buffer.from(await res.arrayBuffer()), mimeType: mime.startsWith("image/") ? mime : "image/png" };
  }
  return null;
}

function buildImageContent(
  images: GeneratedImage[],
  meta: Record<string, unknown>,
  dataDir: string,
): McpContent[] {
  const env = loadRuntimeEnv();
  const content: McpContent[] = [];
  const stored: Array<Record<string, unknown>> = [];
  images.forEach((img, i) => {
    const rec = storeBuffer(img.buf, img.mimeType, undefined, dataDir, env.publicUrl);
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

async function callImagesGenerations(
  base: string,
  key: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<any> {
  const res = await fetch(endpoint(base, "/v1/images/generations"), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw Object.assign(new Error(`images/generations HTTP ${res.status}: ${scrubSecrets(text)}`), {
      status: res.status,
    });
  }
  return res.json();
}

async function generateImages(
  args: Record<string, unknown>,
  dataDir: string,
): Promise<{ content: McpContent[] }> {
  const cfg = loadSettings(dataDir);
  const env = loadRuntimeEnv();
  const remote = resolveRemoteGateway(cfg.image.baseUrl || undefined, cfg.image.apiKey || undefined, env.modelKeysFile, env.modelDevice);
  if (!remote.base || !remote.key) throw new Error("image gateway not configured (no base/key)");

  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required");
  const model = resolveImageModel(typeof args.model === "string" ? args.model : undefined, cfg.image.defaultModel);
  const size = typeof args.size === "string" && args.size.trim() ? args.size.trim() : cfg.image.defaultSize;
  const n = Math.min(4, Math.max(1, Math.floor(Number(args.n) || 1)));
  const quality = typeof args.quality === "string" && QUALITIES.includes(args.quality)
    ? args.quality
    : cfg.image.defaultQuality;
  const background = typeof args.background === "string" && BACKGROUNDS.includes(args.background)
    ? args.background
    : undefined;
  const timeoutMs = cfg.image.timeoutMs;

  const images: GeneratedImage[] = [];
  const usedEndpoint = "images/generations";
  const body: Record<string, unknown> = { model, prompt, n };
  if (size && size !== "auto") body.size = size;
  if (quality && quality !== "auto") body.quality = quality;
  if (background && background !== "auto") body.background = background;
  const resp = await callImagesGenerations(remote.base, remote.key, body, timeoutMs);
  const arr = Array.isArray(resp?.data) ? resp.data : [];
  for (const item of arr) {
    const img = await downloadIfUrl(item, remote.key, timeoutMs);
    if (img) images.push(img);
  }

  if (images.length === 0) throw new Error("gateway returned no image data");
  return {
    content: buildImageContent(images, { model, size, quality, n: images.length, endpoint: usedEndpoint }, dataDir),
  };
}

async function editImages(
  args: Record<string, unknown>,
  dataDir: string,
): Promise<{ content: McpContent[] }> {
  const cfg = loadSettings(dataDir);
  const env = loadRuntimeEnv();
  const remote = resolveRemoteGateway(cfg.image.baseUrl || undefined, cfg.image.apiKey || undefined, env.modelKeysFile, env.modelDevice);
  if (!remote.base || !remote.key) throw new Error("image gateway not configured (no base/key)");

  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required");
  const refs = Array.isArray(args.reference_images) ? args.reference_images.map((r) => String(r)) : [];
  if (refs.length === 0) throw new Error("reference_images is required (array of http(s) URLs or data URIs)");
  if (refs.length > 4) throw new Error("at most 4 reference images");
  const model = resolveImageModel(typeof args.model === "string" ? args.model : undefined, cfg.image.defaultModel);
  const size = typeof args.size === "string" && args.size.trim() ? args.size.trim() : cfg.image.defaultSize;
  const n = Math.min(4, Math.max(1, Math.floor(Number(args.n) || 1)));
  const quality = typeof args.quality === "string" && QUALITIES.includes(args.quality)
    ? args.quality
    : cfg.image.defaultQuality;
  const background = typeof args.background === "string" && BACKGROUNDS.includes(args.background)
    ? args.background
    : undefined;
  const timeoutMs = cfg.image.timeoutMs;

  const form = new FormData();
  form.set("model", model);
  form.set("prompt", prompt);
  form.set("n", String(n));
  if (size && size !== "auto") form.set("size", size);
  if (quality && quality !== "auto") form.set("quality", quality);
  if (background && background !== "auto") form.set("background", background);
  for (const ref of refs) {
    const img = await fetchReferenceImage(ref, Math.min(timeoutMs, 30000));
    const blob = new Blob([new Uint8Array(img.buf)], { type: img.mimeType });
    form.append("image[]", blob, img.filename);
  }

  const res = await fetch(endpoint(remote.base, "/v1/images/edits"), {
    method: "POST",
    headers: { Authorization: `Bearer ${remote.key}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`images/edits HTTP ${res.status}: ${scrubSecrets(text)}`);
  }
  const resp = await res.json();
  const arr = Array.isArray(resp?.data) ? resp.data : [];
  const images: GeneratedImage[] = [];
  for (const item of arr) {
    const img = await downloadIfUrl(item, remote.key, timeoutMs);
    if (img) images.push(img);
  }
  if (images.length === 0) throw new Error("gateway returned no image data");
  return {
    content: buildImageContent(images, { model, size, quality, n: images.length, endpoint: "images/edits" }, dataDir),
  };
}

export function createImageServerDef(dataDir: string): McpServerDef {
  return {
    serverName: "image-gen",
    tools: [
      {
        name: "generate_image",
        description:
          "Generate images with ChatGPT Image (codex/gpt-image-2 default) via an OpenAI-compatible gateway. Returns inline image content plus signed LAN download URLs.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            model: { type: "string", description: "optional ChatGPT Image model (default codex/gpt-image-2; accepts gpt or [codex/]gpt-image-*)" },
            size: { type: "string" },
            n: { type: "number", minimum: 1, maximum: 4 },
            quality: { type: "string", enum: QUALITIES },
            background: { type: "string", enum: BACKGROUNDS },
          },
          required: ["prompt"],
        },
      },
      {
        name: "edit_image",
        description:
          "Edit/generate images with ChatGPT Image using reference images (http(s) URLs or data URIs) via the gateway images/edits endpoint.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            reference_images: { type: "array", items: { type: "string" } },
            model: { type: "string" },
            size: { type: "string" },
            n: { type: "number", minimum: 1, maximum: 4 },
            quality: { type: "string", enum: QUALITIES },
            background: { type: "string", enum: BACKGROUNDS },
          },
          required: ["prompt", "reference_images"],
        },
      },
      {
        name: "image_status",
        description: "Show image gateway readiness (base url, credential source, default model/size/quality).",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    handlers: {
      generate_image: (args) => generateImages(args, dataDir),
      edit_image: (args) => editImages(args, dataDir),
      async image_status() {
        const cfg = loadSettings(dataDir);
        const env = loadRuntimeEnv();
        const remote = resolveRemoteGateway(cfg.image.baseUrl || undefined, cfg.image.apiKey || undefined, env.modelKeysFile, env.modelDevice);
        const status = {
          ready: Boolean(remote.base && remote.key),
          baseUrl: remote.base,
          keySource: remote.keySource,
          defaultModel: cfg.image.defaultModel,
          defaultSize: cfg.image.defaultSize,
          defaultQuality: cfg.image.defaultQuality,
        };
        return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
      },
    },
    backendForTool() {
      return "image-gen";
    },
  };
}
