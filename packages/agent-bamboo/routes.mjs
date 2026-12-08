const routes = Object.freeze({
  chat: {
    providerType: 'openai', base: '/v1',
    endpoint: '/v1/chat/completions',
  },
  responses: { providerType: 'openai', base: '/v1', endpoint: '/v1/responses' },
  anthropic: { providerType: 'anthropic', base: '/v1', endpoint: '/v1/messages' },
  gemini: {
    providerType: 'gemini', base: '/v1beta',
    endpoint: '/v1beta/models/{model}:streamGenerateContent',
  },
});

function classify(value) {
  if (value === '/v1/chat/completions') return 'chat';
  if (value === '/v1/responses') return 'responses';
  if (value === '/v1/messages') return 'anthropic';
  if (typeof value === 'string' &&
      /^\/v1beta\/models\/.+:(?:stream)?[Gg]enerateContent$/.test(value)) return 'gemini';
  return null;
}

function loopbackOrigin(value) {
  // Require an explicit port and literal loopback; no userinfo, extra path,
  // query, fragment or URL normalization shortcuts.
  if (typeof value !== 'string' ||
      !/^https?:\/\/(127\.0\.0\.1|\[::1\]):[0-9]{1,5}\/?$/.test(value)) {
    throw new Error('Expected an explicit local Magpie loopback gateway URL.');
  }
  const url = new URL(value);
  if (url.port === '0') throw new Error('Invalid Magpie port.');
  return url.origin;
}

function positiveU32(value) {
  return Number.isInteger(value) && value > 0 && value <= 4294967295;
}

export function preview(source, { protocol, allowTranslation = false, maxOutputTokens } = {}) {
  const handoff = source?.handoff;
  if (handoff?.version !== 1 || typeof source.model !== 'string' ||
      !source.model || source.model.length > 512 ||
      /[\s\u0000-\u001f\u007f]/u.test(source.model)) {
    throw new Error('No valid model selection. Choose a Magpie model on the Bamboo setup preview row first.');
  }
  const origin = loopbackOrigin(handoff.gateway);
  const nativeRoutes = [...new Set((Array.isArray(handoff.native_endpoints)
    ? handoff.native_endpoints : []).map(classify).filter(Boolean))];
  if (protocol === undefined) {
    if (nativeRoutes.length !== 1) {
      throw new Error('No unique native route. Select --protocol chat|responses|anthropic|gemini.');
    }
    [protocol] = nativeRoutes;
  }
  if (!Object.hasOwn(routes, protocol)) throw new Error('Unsupported protocol.');
  const isNative = nativeRoutes.includes(protocol);
  if (!isNative && !allowTranslation) {
    throw new Error('Magpie did not advertise this route as native. Select --allow-translation explicitly to preview it.');
  }
  const route = routes[protocol];
  const provider = {
    provider_type: route.providerType,
    base_url: origin + route.base,
    model: source.model,
  };
  if (protocol === 'responses') provider.openai_wire_protocol = 'responses';
  if (protocol === 'chat') provider.openai_wire_protocol = 'chat_completions';
  const advertised = positiveU32(handoff.output_tokens) ? handoff.output_tokens : undefined;
  let gate = route.gate;
  if (maxOutputTokens !== undefined) {
    if (protocol !== 'anthropic' || !positiveU32(maxOutputTokens)) {
      throw new Error('--max-output-tokens requires an Anthropic route and a positive integer ≤ 4294967295.');
    }
    if (advertised !== undefined && maxOutputTokens > advertised) {
      throw new Error('--max-output-tokens exceeds Magpie\'s advertised model output ceiling.');
    }
  }
  if (protocol === 'anthropic') {
    const maxTokens = maxOutputTokens ?? advertised;
    if (maxTokens === undefined) {
      gate = 'Bamboo Anthropic Messages requires max_tokens. Magpie did not advertise a model output ceiling; supply --max-output-tokens after checking the model.';
    } else {
      provider.max_tokens = maxTokens;
    }
  }
  return {
    state: 'preview-only',
    protocol,
    translation: isNative ? 'advertised-native' : 'not-advertised-native',
    expected_gateway_endpoint: route.endpoint,
    provider,
    ...advertised !== undefined && { advertised_output_tokens: advertised },
    ...gate && { bamboo_gate: gate },
  };
}
