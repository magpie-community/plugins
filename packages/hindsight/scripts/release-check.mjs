// Compare all three sources of defaults. Errors never include the offending value.
import { DEFAULTS, configuration } from "../lib/config.mjs";

const secretField = /(?:api[_-]?key|authorization|bearer|credential|password|secret|access[_-]?token|auth[_-]?token|^token$)/i;

function assertNoCredentials(value) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (secretField.test(key) && child !== "") throw Error("Unsafe credential default");
    assertNoCredentials(child);
  }
}

export function checkRelease(manifest, defaults = DEFAULTS) {
  const options = manifest.magpie?.options;
  if (!options || manifest.magpie?.hooks !== "./hooks.mjs" ||
      !manifest.keywords?.includes("magpie-plugin") || manifest.license !== "Apache-2.0")
    throw Error("Invalid Magpie package metadata");
  for (const settings of [options, defaults, configuration({})]) {
    assertNoCredentials(settings);
    if (settings.capture !== false || settings.bank !== "hermes" ||
        settings.recall_max_tokens !== 1024 || settings.gatewayTimeoutMs !== 5000 ||
        settings.allowRemote || settings.allowInsecureHttp ||
        settings.hindsight_api !== "http://127.0.0.1:8888") throw Error("Unexpected connection or capture defaults");
    if (settings.max_replay_blocks !== 8 || settings.injection_max_bytes !== 16384)
      throw Error("Unsafe replay defaults");
  }
  for (const key of ["api_key_env", "injection_max_bytes", "max_replay_blocks"]) {
    if (options[key] !== defaults[key]) throw Error("Manifest and runtime defaults differ");
  }
  for (const [key, limit] of [["max_replay_blocks", 64], ["injection_max_bytes", 131072]]) {
    for (const value of [0, -1, limit + 1, Infinity, "8", 1.5]) {
      try { configuration({ [key]: value }); }
      catch (error) { if (error.message === "invalid plugin option: " + key) continue; throw error; }
      throw Error("Replay limit not enforced");
    }
  }
}
