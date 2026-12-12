#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { preview } from './routes.mjs';

try {
  const { values } = parseArgs({
    options: {
      protocol: { type: 'string' },
      'allow-translation': { type: 'boolean' },
      'max-output-tokens': { type: 'string' },
      selection: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.log('bamboo-magpie-preview [--protocol chat|responses|anthropic|gemini] [--allow-translation] [--max-output-tokens N] [--selection FILE]');
  } else {
    const file = values.selection ?? join(homedir(), '.config/magpie-bamboo/selection.json');
    let selection;
    try {
      selection = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      throw new Error('No readable Magpie selection. Pick a model on the Bamboo setup preview row.');
    }
    const cap = values['max-output-tokens'];
    if (cap !== undefined && !/^[1-9][0-9]*$/.test(cap)) throw new Error('--max-output-tokens must be a positive integer.');
    const result = preview(selection, { protocol: values.protocol, allowTranslation: values['allow-translation'], maxOutputTokens: cap === undefined ? undefined : Number(cap) });
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
