// Evaluated by Magpie's embedded JavaScript engine. No Node APIs or network.
export const agent = {
  id: 'bamboo',
  name: 'Bamboo (setup preview)',
  bin: 'bamboo',
  config: '~/.config/magpie-bamboo/selection.json',
  format: 'json',
  model: 'model',
  ua: ['bamboo'],
  notice: 'Preview only. Bamboo settings are unchanged. Run bamboo-magpie-preview for the provider plan. 仅预览，未修改 Bamboo 设置。',
};

export function connect({ gateway, model }) {
  if (typeof gateway?.url !== 'string' || typeof model?.id !== 'string') {
    throw new Error('Magpie did not provide a gateway and model.');
  }
  // Do not return gateway.key. The selection file is not a credential store.
  const endpoints = Array.isArray(model.native_endpoints)
    ? model.native_endpoints.filter(x => typeof x === 'string').slice(0, 64)
    : [];
  return {
    'handoff.version': 1,
    'handoff.gateway': gateway.url,
    'handoff.native_endpoints': endpoints,
    ...(Number.isInteger(model.output) && model.output > 0 && model.output <= 4294967295
      ? { 'handoff.output_tokens': model.output } : {}),
  };
}
