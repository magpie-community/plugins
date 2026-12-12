#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { BoundRequestError, createBoundClient } from './bound-client.mjs';
import { preview } from './routes.mjs';

try {
  const { values, positionals } = parseArgs({
    options: {
      host: { type: 'string' },
      incarnation: { type: 'string' },
      revision: { type: 'string' },
      'apply-once': { type: 'boolean' },
      selection: { type: 'string' },
      'provider-id': { type: 'string' },
      'use-for-chat': { type: 'boolean' },
      protocol: { type: 'string' },
      'allow-translation': { type: 'boolean' },
      'max-output-tokens': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
  const [operation] = positionals;
  if (positionals.length !== 1 || !['discover', 'connect', 'disconnect'].includes(operation)) {
    throw new Error('Choose discover, connect or disconnect explicitly.');
  }
  if (operation !== 'discover' && (!values['apply-once'] || !values.incarnation ||
      !/^(0|[1-9]\d*)$/.test(values.revision ?? ''))) {
    throw new Error('Bound writes require --apply-once, --incarnation and --revision from the reviewed Host; nothing was written.');
  }
  const client = createBoundClient({ origin: values.host, deviceId: process.env.BAMBOO_MAGPIE_DEVICE_ID,
    deviceBearer: process.env.BAMBOO_MAGPIE_DEVICE_BEARER });
  const cap = { version: 1, host_incarnation: values.incarnation, provider_revision: Number(values.revision) };
  if (operation === 'discover') {
    console.log(JSON.stringify(await client.discover()));
  } else if (operation === 'disconnect') {
    console.log(JSON.stringify(await client.disconnect(cap, values['provider-id'])));
  } else {
    if (!values.selection) throw new Error('Supply --selection explicitly. No saved selection was applied.');
    let selected;
    try { selected = JSON.parse(await readFile(values.selection, 'utf8')); } catch {
      throw new Error('Unable to read the selected Magpie handoff; nothing was written.');
    }
    const tokenCap = values['max-output-tokens'] === undefined ? undefined : Number(values['max-output-tokens']);
    const plan = preview(selected, { protocol: values.protocol, allowTranslation: values['allow-translation'],
      maxOutputTokens: tokenCap });
    console.log(JSON.stringify(await client.connect(cap, { model: plan.provider.model, protocol: plan.protocol,
      routing: plan.translation === 'advertised-native' ? 'reported_native' : 'allow_gateway_translation',
      maxOutputTokens: plan.provider.max_tokens, gatewayOrigin: new URL(plan.provider.base_url).origin,
      gatewayKey: process.env.MAGPIE_BAMBOO_GATEWAY_KEY, useForChat: values['use-for-chat'] ?? false })));
  }
} catch (error) {
  // Do not print a parser/transport response, arguments, or any other
  // untrusted error text: it could include an injected credential.
  console.error(error instanceof BoundRequestError ? error.message : 'Bound Magpie operation stopped. Verify the options and original Host receipt; do not rediscover or retry a write automatically.');
  process.exitCode = 1;
}
