import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { applyMedia, mediaPaths } from "./media-sync.mjs"
import { mediaCapability, mediaSpec } from "./media-capabilities.mjs"

const app = process.env.MINIMAX_APP
if (!app) throw new Error("Set MINIMAX_APP for native media validation.")
const root = fs.mkdtempSync(path.join(os.tmpdir(), "minimax-native-media-"))
const paths = mediaPaths(root, "darwin")
const gateway = { baseURL: "http://127.0.0.1:3425/v1", key: "magpie-minimax-design" }
const catalogue = [
  { ref: "minimax-code/MiniMax-Image", name: "Fixture image", type: "image", images: true },
  { ref: "minimax-code/MiniMax-Hailuo-2.3", name: "Fixture video", type: "video", images: true },
  { ref: "xiaoyunque/Seedance_2.5", name: "Seedance 2.5 · 小云雀", type: "video", images: true },
  { ref: "mlx-audio-tools/mlx-community/Ming-3.0-tts-0.5B-8bit", name: "Fixture speech", type: "speech" },
  { ref: "rightimage/gemini-nano-banana-2.1", requestModel: "image-models/rightimage/gemini-nano-banana-2.1", name: "Fixture Gemini", type: "image", images: false, parameters: { input_references: { type: "range", min: 0, max: 4 } } },
  { ref: "rightimage/gpt-image-2.6-flare", requestModel: "image-models/rightimage/gpt-image-2.6-flare", name: "Fixture GPT", type: "image", images: false, parameters: { input_references: { type: "range", min: 0, max: 4 } } },
]
applyMedia(paths, gateway, catalogue)
const generated = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
const imageFolder = path.join(paths.store, "models", generated.models.find((model) => model.type === "image").id)
const videoFolder = path.join(paths.store, "models", generated.models.find((model) => model.type === "video").id)
const speechFolder = path.join(paths.store, "models", generated.models.find((model) => model.type === "speech").id)
const geminiFolder = path.join(paths.store, "models", generated.models.find((model) => model.name === "Fixture Gemini").id)
const gptFolder = path.join(paths.store, "models", generated.models.find((model) => model.name === "Fixture GPT").id)
const source = fs.readFileSync(path.join(app, "Contents/Resources/gateway/dist/main.js"), "utf8")
const controlsFixture = mediaSpec(mediaCapability({ ref: "unrelated/future-image", type: "image",
  mediaRequest: { size: "aspect-resolution" }, parameters: {
    aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
    resolution: { type: "enum", values: ["1K", "2K"] },
  } }))
const constrainedCapability = mediaCapability({ ref: "unrelated/conditional-image", type: "image",
  mediaRequest: { size: "aspect-resolution" },
  parameters: {
    resolution: { type: "enum", values: ["1K", "2K"], default: "2K" },
    quality: { type: "enum", values: ["low", "high"], default: "high" },
    output_format: { type: "enum", values: ["png", "webp"], default: "png" },
  },
  sourceCapabilities: { parameter_config: {
    dimensions: [{ key: "resolution" }, { key: "effort" }],
    need_available_combinations: true,
    combination_dimension_keys: ["resolution", "effort"],
    available_combinations: [{ option_values: { resolution: "2K", effort: "high" } }],
  } } })
const constrainedAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(constrainedCapability)}`)
const soundFixture = mediaSpec(mediaCapability({ ref: "unrelated/future-video", type: "video",
  parameters: { generate_audio: { type: "boolean", default: true },
    seconds: { type: "range", min: 5, max: 30 } } }))
const pixelCapability = mediaCapability({ ref: "unrelated/pixel-image", type: "image",
  parameters: { size: { type: "enum", values: ["512x512", "1536x1024", "1584x1056", "3072x3072"] } } })
const pixelAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(pixelCapability)}`)
const referenceCapability = mediaCapability({ ref: "unrelated/reference-video", type: "video", images: true,
  mediaRequest: { reference_modes: ["first-last-frame", "reference"], frame_ratio: "auto" },
  parameters: { seconds: { type: "range", min: 4, max: 30 },
    input_references: { type: "range", min: 0, max: 12 } } })
const referenceAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(referenceCapability)}`)
const rightModel = "image-models/rightimage/gemini-nano-banana-3"
const rightCapability = mediaCapability({ ref: rightModel, type: "image" })
const rightAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(rightCapability)}`)
const largeReferenceCapability = mediaCapability({ ref: "unrelated/large-image-budget", type: "image",
  parameters: { input_references: { type: "range", min: 0, max: 30 } } })
const largeReferenceAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(largeReferenceCapability)}`)
const mixedCapability = mediaCapability({ ref: "xiaoyunque/Seedance_2.5", type: "video", images: true,
  parameters: { seconds: { type: "range", min: 4, max: 30, default: 10 }, input_references: { type: "range", min: 0, max: 30 } },
  mediaRequest: { reference_modes: ["reference", "first-last-frame"] }, sourceCapabilities: {
    supports_seed: true, video_total_limit: 10, audio_total_limit: 10, total_limit: 50,
    creation_mode_config: { modes: [{ key: "reference_generation" }, { key: "video_edit", duration_policy: "smart_disabled" }] },
  } })
const mixedAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(mixedCapability)}`)
const layerCapability = mediaCapability({ ref: "codex/gpt-image-2", type: "image",
  parameters: { input_references: { type: "range", min: 0, max: 1 } } })
const layerAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(layerCapability)}`)
const draftRoute = "xiaoyunque/Seedance_2.5_draft"
const draftFixture = mediaCapability({ ref: draftRoute, type: "video" })
draftFixture.draft = { scope: "fixture", route: draftRoute, tool: "minimax-design_sd_draft", url: "http://127.0.0.1:3425/mcp/magpie/tools",
  choices: { "2026-12-12 09:15:10 · abcdef": "fixture-handle" } }
draftFixture.params.push({ key: "saved_draft", type: "string", title: "选择原样片", enum: ["自动", ...Object.keys(draftFixture.draft.choices)], default: "自动" },
  { key: "confirm_upgrade", title: "确认升级", type: "boolean", default: false })
const draftAdapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
  .replace("const capability = null", () => `const capability = ${JSON.stringify(draftFixture)}`)
const bootstrap = source.lastIndexOf("bootstrap().catch(")
assert.ok(bootstrap > 0)
const driver = `
{
const { default: assert } = await import("node:assert/strict");
const { default: fs } = await import("node:fs");
const service = CustomMediaModelsService.at(${JSON.stringify(paths.store)});
const controlsSpec = parseMediaSpec(${JSON.stringify(controlsFixture)});
for (const param of controlsSpec.params) {
  assert.equal(ownParam(param)[1].widget, "select");
  assert.ok(param.enum.length > 1);
}
assert.deepEqual(controlsSpec.params.map(param => param.key), ["aspect_ratio", "resolution"]);
const soundSpec = parseMediaSpec(${JSON.stringify(soundFixture)});
const soundParam = soundSpec.params.find(param => param.key === "generate_audio");
assert.equal(ownParam(soundParam)[1].presentation.widget, "switch");
assert.equal(soundParam.default, true);
assert.deepEqual(soundSpec.params.find(param => param.key === "duration").enum, Array.from({length: 26}, (_, index) => String(index + 5)));
console.log("PASS: actual Design parser produces selects and sound switch for unrelated declared models");
const pixelSpec = parseMediaSpec(${JSON.stringify(mediaSpec(pixelCapability))});
assert.deepEqual(pixelSpec.params.find(param => param.key === "resolution").enum,
  ["自动", "0.5K", "1.5K (1536x1024)", "1.5K (1584x1056)", "3K"]);
const models = await service.models();
assert.deepEqual(models.map(model => model.type).sort(), ["image", "image", "image", "speech", "video", "video"]);
const sd = models.find(model => model.name === "豆包视频 SD 2.5 · 小云雀");
assert.ok(sd);
assert.equal(sd.upstreamModel, "magpie-video/" + sd.id);
const sdResult = await submitOnce({ bundle: await service.bundle(sd.adapter.hash),
  endpoint: { baseUrl: "http://127.0.0.1:3425/v1", headers: {} },
  fetch: async (url, init) => {
    assert.equal(JSON.parse(init.body).model, "xiaoyunque/Seedance_2.5");
    return Response.json({ id: "sd-fixture" });
  }, job: { type: "video", model: sd.upstreamModel, prompt: "test", params: {}, references: {} } });
assert.equal(sdResult.kind, "task");
console.log("PASS: Design loads the SD label and the adapter submits the original Magpie route");
console.log("PASS: installed Design loads image, speech and video models and adapters");
const imageSpec = parseMediaSpec(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(imageFolder, "spec.json"))})));
const videoSpec = parseMediaSpec(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(videoFolder, "spec.json"))})));
assert.equal(imageSpec.references.image.max, 16);
assert.deepEqual(videoSpec.params[0].enum, ["自动", "768P", "1080P"]);
assert.equal(videoSpec.params[0].default, "自动");
const imageBundle = { source: fs.readFileSync(${JSON.stringify(path.join(imageFolder, "adapter.js"))}, "utf8") };
const videoBundle = { source: fs.readFileSync(${JSON.stringify(path.join(videoFolder, "adapter.js"))}, "utf8") };
const speechSpec = parseMediaSpec(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(speechFolder, "spec.json"))})));
assert.equal(speechSpec.params.find(param => param.key === "speed").type, "number");
assert.equal(speechSpec.params.find(param => param.key === "response_format").default, "wav");
const speechBundle = { source: fs.readFileSync(${JSON.stringify(path.join(speechFolder, "adapter.js"))}, "utf8") };
const geminiBundle = { source: fs.readFileSync(${JSON.stringify(path.join(geminiFolder, "adapter.js"))}, "utf8") };
const gptBundle = { source: fs.readFileSync(${JSON.stringify(path.join(gptFolder, "adapter.js"))}, "utf8") };
for (const folder of ${JSON.stringify([geminiFolder, gptFolder])}) {
  assert.equal(parseMediaSpec(JSON.parse(fs.readFileSync(folder + "/spec.json"))).references.image.max, 4);
}
const endpoint = { baseUrl: "http://127.0.0.1:3425/v1", headers: { authorization: "Bearer magpie-minimax-design" } };
const pixelBundle = { source: ${JSON.stringify(pixelAdapter)} };
const requests = [];
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const wav = Buffer.alloc(48);
wav.write("RIFF"); wav.writeUInt32LE(40, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24);
wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(4, 40);
let polls = 0;
const fakeFetch = async (url, init) => {
  const address = new URL(url);
  requests.push(address.pathname);
  assert.equal(new Headers(init.headers).get("authorization"), "Bearer magpie-minimax-design");
  const headers = { "content-type": "application/json" };
  if (address.pathname === "/v1/images/edits" && JSON.parse(init.body).model.startsWith("image-models/rightimage/")) {
    const body = JSON.parse(init.body);
    assert.equal(body.images.length, 4);
    for (const image of body.images) assert.equal(image.image_url, "data:image/png;base64," + png.toString("base64"));
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }), { headers });
  }
  if (address.pathname === "/v1/audio/speech") {
    const body = JSON.parse(init.body);
    assert.equal(body.input, "native speech fixture");
    assert.equal(body.voice, "default");
    assert.equal(body.response_format, "wav");
    assert.equal(body.speed, 1.25);
    return new Response(wav, { headers: { "content-type": "audio/wav" } });
  }
  if (address.pathname.endsWith("/images/generations") || address.pathname.endsWith("/images/edits")) {
    const body = JSON.parse(init.body);
    assert.equal(body.model, "minimax-code/MiniMax-Image");
    if (address.pathname.endsWith("/edits")) {
      assert.equal(body.images.length, 2);
      assert.match(body.images[0].image_url, /^data:image\\/png;base64,/);
    }
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }), { headers });
  }
  if (address.pathname === "/v1/videos") {
    const body = JSON.parse(init.body);
    assert.equal(body.model, "minimax-code/MiniMax-Hailuo-2.3");
    assert.equal(body.size, "1080P");
    assert.equal(body.seconds, "6");
    return new Response(JSON.stringify({ id: "video_fixture", status: "queued" }), { headers });
  }
  if (address.pathname === "/v1/videos/video_fixture/content") return new Response(new Uint8Array([0,0,0,20,102,116,121,112,105,115,111,109]), { headers: { "content-type": "video/mp4" } });
  if (address.pathname === "/v1/videos/video_fixture") return new Response(JSON.stringify({ status: ++polls === 1 ? "in_progress" : "completed", progress: 50 }), { headers });
  throw new Error("Unexpected fixture URL: " + address.pathname);
};
const common = { bundle: imageBundle, endpoint, fetch: fakeFetch };
await assert.rejects(submitOnce({ ...common,
  fetch: async () => Response.json({ error: { message: "quota", code: 2068 } }),
  job: { type: "image", model: "minimax-code/MiniMax-Image", prompt: "quota fixture", params: {}, references: {} }
}), { kind: "noQuota", serviceCode: "2068", status: 200 });
console.log("PASS: Design's executor preserves quota category and provider code on HTTP 200");
for (const [bundle, type, model, kind] of [
  [imageBundle, "image", "minimax-code/MiniMax-Image", "noQuota"],
  [videoBundle, "video", "minimax-code/MiniMax-Hailuo-2.3", "noQuota"],
  [geminiBundle, "image", "rightimage/gemini-nano-banana-2.1", "fail"],
]) {
  const submitted = submitOnce({ ...common, bundle,
    fetch: async () => Response.json({ error: { message: "insufficient balance", code: 1008 } }),
    job: { type, model, prompt: "quota fixture", params: {}, references: {} }
  });
  if (kind === "noQuota") await assert.rejects(submitted, { kind, serviceCode: "1008", status: 200 });
  else {
    const result = await submitted;
    assert.equal(result.kind, kind);
    assert.equal(result.serviceCode, "1008");
  }
}
for (const status of [402, 502]) {
  await assert.rejects(submitOnce({ ...common, bundle: videoBundle,
    fetch: async () => Response.json({ error: { message: "MiniMax: insufficient balance (1008) (tried first: other account (502))", code: "api_error" } }, { status }),
    job: { type: "video", model: "minimax-code/MiniMax-Hailuo-2.3", prompt: "quota fixture", params: {}, references: {} }
  }), { kind: "noQuota", serviceCode: "1008", status });
}
console.log("PASS: older MiniMax gateway balance messages retain the original code and category");
const constrainedSpec = parseMediaSpec(${JSON.stringify(mediaSpec(constrainedCapability))});
assert.equal(constrainedSpec.params.find(param => param.key === "resolution").default, "2K");
assert.equal(constrainedSpec.params.find(param => param.key === "quality").default, "high");
let constrainedRequests = 0;
const constrainedOptions = { bundle: { source: ${JSON.stringify(constrainedAdapter)} }, endpoint,
  fetch: async (url, init) => {
    constrainedRequests++;
    const body = JSON.parse(init.body);
    assert.equal(body.size, "auto@2K");
    assert.equal(body.quality, "high");
    assert.equal(body.output_format, "png");
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
      { headers: { "content-type": "application/json" } });
  } };
const constrainedResult = await submitOnce({ ...constrainedOptions, job: {
  type: "image", model: "unrelated/conditional-image", prompt: "defaults fixture", params: {}, references: {} } });
assert.equal(constrainedResult.kind, "done");
await assert.rejects(submitOnce({ ...constrainedOptions, job: {
  type: "image", model: "unrelated/conditional-image", prompt: "invalid combination",
  params: { resolution: "1K", quality: "high" }, references: {} } }));
assert.equal(constrainedRequests, 1);
console.log("PASS: native defaults and output format reach HTTP, unsupported source combinations stop before HTTP");
let pixelRequests = 0;
for (const [ratio, resolution, size] of [
  ["1:1", "0.5K", "512x512"], ["3:2", "1.5K (1536x1024)", "1536x1024"],
  ["3:2", "1.5K (1584x1056)", "1584x1056"], ["1:1", "3K", "3072x3072"],
]) {
  const result = await submitOnce({ bundle: pixelBundle, endpoint,
    fetch: async (url, init) => {
      pixelRequests++;
      assert.equal(JSON.parse(init.body).size, size);
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
        { headers: { "content-type": "application/json" } });
    },
    job: { type: "image", model: "unrelated/pixel-image", prompt: "pixel fixture",
      params: { aspect_ratio: ratio, resolution }, references: {} } });
  assert.equal(result.kind, "done");
}
await assert.rejects(submitOnce({ bundle: pixelBundle, endpoint,
  fetch: async () => { pixelRequests++; throw new Error("Invalid combination reached HTTP"); },
  job: { type: "image", model: "unrelated/pixel-image", prompt: "invalid",
    params: { aspect_ratio: "自动", resolution: "3K" }, references: {} } }));
assert.equal(pixelRequests, 4);
console.log("PASS: native pixel tiers retain each size and reject automatic ratio before HTTP");
const image = await submitOnce({ ...common, job: { type: "image", model: "minimax-code/MiniMax-Image", prompt: "native fixture", params: {}, references: {} } });
assert.equal(image.kind, "done");
assert.equal(image.outputs.length, 1);
console.log("PASS: Design's actual executor resolves image fixture output");
const referencePath = ${JSON.stringify(path.join(root, "reference.png"))};
fs.writeFileSync(referencePath, png);
const reference = { path: referencePath, mime: "image/png", name: "reference.png", size: png.length, blob: async () => new Blob([png], { type: "image/png" }) };
const layerSpec = parseMediaSpec(${JSON.stringify(mediaSpec(layerCapability))});
assert.equal(layerSpec.references.image.max, 2);
for (const edit_layer of ["mask", "markup"]) {
  const result = await submitOnce({ bundle: { source: ${JSON.stringify(layerAdapter)} }, endpoint,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.images.length, 1);
      assert.equal(body[edit_layer].image_url, "data:image/png;base64," + png.toString("base64"));
      return Response.json({ data: [{ b64_json: png.toString("base64") }] });
    }, job: { type: "image", model: "codex/gpt-image-2", prompt: "edit fixture", params: { edit_layer },
      references: { image: [reference, reference] } } });
  assert.equal(result.kind, "done");
}
console.log("PASS: native single-reference edits send the mask or markup separately");
const mixedSpec = parseMediaSpec(${JSON.stringify(mediaSpec(mixedCapability))});
assert.equal(mixedSpec.references.video.max, 10);
assert.equal(mixedSpec.references.audio.max, 10);
assert.throws(() => parseMediaSpec({ references: { image: { max: 17 } } }));
const clip = { ...reference, name: "video.mp4", mime: "video/mp4" };
const sound = { ...reference, name: "sound.wav", mime: "audio/wav" };
const mixed = await submitOnce({ bundle: { source: ${JSON.stringify(mixedAdapter)} }, endpoint,
  fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.seed, 0);
    assert.equal(body.reference_images.length, 16);
    assert.equal(body.reference_videos.length, 10);
    assert.equal(body.reference_audios.length, 10);
    assert.ok(body.reference_videos[0].startsWith("data:video/mp4;base64,"));
    assert.ok(body.reference_audios[0].startsWith("data:audio/wav;base64,"));
    return Response.json({ id: "mixed-fixture" });
  }, job: { type: "video", model: "xiaoyunque/Seedance_2.5", prompt: "mixed", params: { seed: 0 },
    references: { image: Array(16).fill(reference), video: Array(10).fill(clip), audio: Array(10).fill(sound) } } });
assert.equal(mixed.kind, "task");
console.log("PASS: native mixed reference tokens resolve for 16 images, 10 videos and 10 audios");
const largeReferenceSpec = parseMediaSpec(${JSON.stringify(mediaSpec(largeReferenceCapability))});
assert.equal(largeReferenceSpec.references.image.max, 16);
const largeReferenceResult = await submitOnce({ bundle: { source: ${JSON.stringify(largeReferenceAdapter)} }, endpoint,
  fetch: async (url, init) => {
    assert.equal(JSON.parse(init.body).images.length, 16);
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
      { headers: { "content-type": "application/json" } });
  },
  job: { type: "image", model: "unrelated/large-image-budget", prompt: "native fixture", params: {},
    references: { image: Array(16).fill(reference) } } });
assert.equal(largeReferenceResult.kind, "done");
console.log("PASS: a 30-image source budget projects to Design's 16-image bridge limit and submits all sixteen");
const rightModel = ${JSON.stringify(rightModel)};
const rightSpec = parseMediaSpec(${JSON.stringify(mediaSpec(rightCapability))});
assert.equal(rightSpec.references.image.max, 14);
const rightResult = await submitOnce({ endpoint, bundle: { source: ${JSON.stringify(rightAdapter)} },
  fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, "/v1/images/edits");
    const body = JSON.parse(init.body);
    assert.equal(body.model, rightModel);
    assert.equal(body.images.length, 14);
    assert.equal(body.n, 1);
    return Response.json({ data: [{ b64_json: png.toString("base64") }] });
  },
  job: { type: "image", model: rightModel, prompt: "native fixture", params: {}, references: { image: Array(14).fill(reference) } } });
assert.equal(rightResult.kind, "done");
assert.equal(rightResult.outputs.length, 1);
console.log("PASS: Right Code Nano Banana 3 submits fourteen references for one output");
const referenceSpec = parseMediaSpec(${JSON.stringify(mediaSpec(referenceCapability))});
assert.ok(referenceSpec.params.find(param => param.key === "image_mode").enum.includes("reference"));
let emptyFrameSent = false;
await assert.rejects(submitOnce({ bundle: { source: ${JSON.stringify(referenceAdapter)} }, endpoint,
  fetch: async () => { emptyFrameSent = true; return Response.json({ id: "unexpected" }); },
  job: { type: "video", model: "unrelated/reference-video", prompt: "frame fixture",
    params: { image_mode: "first-last-frame" }, references: {} } }));
assert.equal(emptyFrameSent, false);
for (const [image_mode, count] of [["reference", 12], ["first-last-frame", 2]]) {
  let sent = false;
  const result = await submitOnce({ bundle: { source: ${JSON.stringify(referenceAdapter)} }, endpoint,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.seconds, "30");
      if (image_mode === "reference") assert.equal(body.reference_images.length, 12);
      else assert.ok(body.input_reference && body.last_frame);
      sent = true;
      return new Response(JSON.stringify({ id: "reference-fixture" }), { headers: { "content-type": "application/json" } });
    },
    job: { type: "video", model: "unrelated/reference-video", prompt: "reference fixture",
      params: { duration: "30", image_mode }, references: { image: Array(count).fill(reference) } } });
  assert.ok(sent);
  assert.equal(result.kind, "task");
}
console.log("PASS: native video executor preserves declared subject/frame modes and 30 second duration");
for (const [bundle, model] of [[geminiBundle, "rightimage/gemini-nano-banana-2.1"], [gptBundle, "rightimage/gpt-image-2.6-flare"]]) {
  const output = await submitOnce({ bundle, endpoint, fetch: fakeFetch, job: {
    type: "image", model, prompt: "four reference fixture", params: {}, references: { image: Array(4).fill(reference) },
  } });
  assert.equal(output.kind, "done");
  assert.deepEqual(Buffer.from(output.outputs[0].bytes), png);
}
console.log("PASS: Design's real executor sends four exact reference images to both Magpie image protocols");
const edit = await submitOnce({ ...common, job: { type: "image", model: "minimax-code/MiniMax-Image", prompt: "edit", params: {},
  references: { image: [reference, reference] } } });
assert.equal(edit.kind, "done");
common.bundle = videoBundle;
const beforeInvalid = requests.length;
await assert.rejects(submitOnce({ ...common, job: { type: "video", model: "minimax-code/MiniMax-Hailuo-2.3", prompt: "invalid", params: { resolution: "1080P", duration: "10" }, references: {} } }));
assert.equal(requests.length, beforeInvalid);
console.log("PASS: native enum/default/reference limits and invalid combination rejected before HTTP");
const video = await submitOnce({ ...common, job: { type: "video", model: "minimax-code/MiniMax-Hailuo-2.3", prompt: "native fixture", params: { resolution: "1080P", duration: "6" }, references: {} } });
assert.equal(video.kind, "task");
const task = { id: video.taskId };
assert.equal((await pollOnce({ ...common, task })).kind, "running");
const done = await pollOnce({ ...common, task });
assert.equal(done.kind, "done");
assert.equal(done.outputs.length, 1);
assert.ok(requests.includes("/v1/videos/video_fixture/content"));
console.log("PASS: Design's actual executor edits an image, submits/polls video and fetches authenticated content");
const draftSpec = parseMediaSpec(${JSON.stringify(mediaSpec(draftFixture))});
const selectDraft = draftSpec.params.find(p => p.key === "saved_draft");
assert.equal(ownParam(selectDraft)[1].widget, "select");
assert.equal(ownParam(draftSpec.params.find(p => p.key === "confirm_upgrade"))[1].presentation.widget, "switch");
const draftActions = [];
const draftOptions = { endpoint, bundle: { source: ${JSON.stringify(draftAdapter)} },
  lookup: async () => ["93.184.216.34"],
  fetch: async (url, init) => {
    const address = new URL(url);
    if (address.hostname === "example.invalid") {
      assert.equal(new Headers(init.headers).has("authorization"), false);
      return new Response(new Uint8Array([0,0,0,20,102,116,121,112,105,115,111,109]), { headers: { "content-type": "video/mp4" } });
    }
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer magpie-minimax-design");
    if (address.pathname === "/v1/videos/video_fixture") return Response.json({ status: "completed", draft_task_id: "original" });
    if (address.pathname === "/v1/videos/video_fixture/content") return fakeFetch(url, init);
    assert.equal(address.pathname, "/mcp/magpie/tools");
    const { action, handle, confirm } = JSON.parse(init.body).params.arguments;
    draftActions.push(action);
    if (action !== "save") assert.equal(handle, "fixture-handle");
    if (action === "upgrade") assert.equal(confirm, true);
    const response = { save: { saved: true }, preview: { url: "https://example.invalid/preview.mp4" },
      upgrade: { submitted: true }, result: { status: "done", url: "https://example.invalid/final.mp4" } }[action];
    return Response.json({ result: { content: [{ text: JSON.stringify(response) }] } });
  } };
const saving = await pollOnce({ ...draftOptions, task });
assert.equal(saving.taskId, "sd-save:fixture:video_fixture");
assert.equal((await pollOnce({ ...draftOptions, task: { id: saving.taskId } })).kind, "done");
const draftJob = { type: "video", model: "magpie-video/fixture", prompt: "test", params: { saved_draft: selectDraft.enum[1] }, references: {} };
assert.equal((await submitOnce({ ...draftOptions, job: draftJob })).kind, "done");
const upgrade = await submitOnce({ ...draftOptions, job: { ...draftJob, params: { ...draftJob.params, confirm_upgrade: true } } });
assert.equal(upgrade.taskId, "sd-final:fixture-handle");
const finalVideo = await pollOnce({ ...draftOptions, task: { id: upgrade.taskId } });
assert.equal(finalVideo.kind, "done");
assert.equal(finalVideo.outputs[0].kind, "url");
assert.equal(finalVideo.outputs[0].url, "https://example.invalid/final.mp4");
const finalDownload = await fetchAdapterOutput(finalVideo.outputs[0].url, endpoint, draftOptions);
assert.equal(finalDownload.headers.get("content-type"), "video/mp4");
assert.equal((await finalDownload.arrayBuffer()).byteLength, 12);
assert.deepEqual(draftActions, ["preview", "upgrade", "result"]);
console.log("PASS: Design draft selection, preview, confirmation and final download without gateway headers on the CDN");
const speechJob = { type: "speech", model: "mlx-audio-tools/mlx-community/Ming-3.0-tts-0.5B-8bit",
  prompt: "native speech fixture", params: { speed: 1.25 }, references: {} };
const speech = await submitOnce({ bundle: speechBundle, endpoint, fetch: fakeFetch, job: speechJob });
assert.equal(speech.kind, "done");
assert.equal(speech.outputs[0].kind, "bytes");
assert.equal(speech.outputs[0].mime, "audio/wav");
assert.deepEqual(Buffer.from(speech.outputs[0].bytes), wav);
const beforeBadSpeech = requests.length;
await assert.rejects(submitOnce({ bundle: speechBundle, endpoint, fetch: fakeFetch,
  job: { ...speechJob, params: { speed: 5 } } }));
assert.equal(requests.length, beforeBadSpeech);
const badSpeech = await submitOnce({ bundle: speechBundle, endpoint, job: speechJob,
  fetch: async () => new Response('{"message":"not audio"}', { headers: { "content-type": "application/json" } }) });
assert.equal(badSpeech.kind, "fail");
console.log("PASS: Design's actual speech executor returns exact WAV bytes and rejects invalid speed/non-audio output");
process.exit(0);
}
`
const program = path.join(root, "native-runtime.mjs")
fs.symlinkSync(path.join(app, "Contents/Resources/gateway/node_modules"), path.join(root, "node_modules"), "dir")
fs.writeFileSync(program, source.slice(0, bootstrap) + driver)
const result = await promisify(execFile)(path.join(app, "Contents/MacOS/MiniMax Design"), [program], {
  env: { ...process.env, HOME: root, XDG_CONFIG_HOME: path.join(root, ".config"), ELECTRON_RUN_AS_NODE: "1",
    NODE_ENV: "production", HILO_RELEASE_REGION: "domestic", HILO_RELEASE_CHANNEL: "prod" },
  timeout: 60000, maxBuffer: 2 << 20,
})
console.log(result.stdout)
console.log(`Native media validation passed. Sandbox: ${root}`)
