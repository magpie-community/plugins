export const DEFAULTS = Object.freeze({
  enabled: true,
  triggerOnInterval: true,
  summaryModel: "",
  interval: 95,
  providers: [],
  modelPrefixes: [],
  triggerTokens: 1000000,
  stateDir: "",
  pagePort: 48196,
  recoverTurnLimit: true,
});

export function optionsOf(input = {}) {
  const value = { ...DEFAULTS, ...input };
  for (const name of ["interval", "triggerTokens"]) {
    if (!Number.isSafeInteger(value[name]) || value[name] < 1) {
      throw new Error(`${name} must be a positive integer`);
    }
  }
  if (!Array.isArray(value.modelPrefixes) || value.modelPrefixes.some(p => typeof p !== "string" || !p)) {
    throw new Error("modelPrefixes must be an array of non-empty strings");
  }
  if (!Array.isArray(value.providers) || value.providers.some(p => typeof p !== "string" || !p || p.includes("/") || p.trim() !== p)) {
    throw new Error("providers must be an array of provider IDs without slashes");
  }
  // Preserve an existing explicit prefix configuration while moving ordinary
  // provider prefixes into the new selector. An empty selection stays empty.
  value.providers = [...value.providers, ...value.modelPrefixes.filter(p => /^[^/]+\/$/.test(p)).map(p => p.slice(0, -1))];
  value.modelPrefixes = value.modelPrefixes.filter(p => !/^[^/]+\/$/.test(p));
  value.providers = [...new Set(value.providers)];
  if (typeof value.enabled !== "boolean" || typeof value.stateDir !== "string") {
    throw new Error("enabled must be boolean and stateDir must be a string");
  }
  if (typeof value.recoverTurnLimit !== "boolean") throw new Error("recoverTurnLimit must be boolean");
  if (typeof value.triggerOnInterval !== "boolean") throw new Error("triggerOnInterval must be boolean");
  if (typeof value.summaryModel !== "string" || (value.summaryModel && (!/^[\w.@-]+\/\S+$/.test(value.summaryModel) || value.summaryModel.startsWith("auto/")))) {
    throw new Error("summaryModel must be an explicit Magpie provider/model");
  }
  if (!Number.isSafeInteger(value.pagePort) || value.pagePort < 1 || value.pagePort > 65535) {
    throw new Error("pagePort must be an integer from 1 to 65535");
  }
  return value;
}

export function modelIsSelected(model, options) {
  return options.providers.includes(model.split("/")[0]) || options.modelPrefixes.some(prefix => model.startsWith(prefix));
}
