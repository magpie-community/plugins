import { magpie } from '../package.json';
import { homedir } from 'node:os';
import { join } from 'node:path';
export const DEFAULT_PORT = magpie.page.service.port;
const MIB = 1024 * 1024;
export interface Options {
  autoCheckBank?: boolean;
  /** Raw reply bytes one sample may take, streamed reasoning included. */
  maxSampleBytes?: number;
  port?: number;
  gateway?: string;
  apiKey?: string;
  dataDir?: string;
  bankSource?: string;
  demo?: boolean;
  uiDir?: string;
}
export function options(
  input: Options = {},
): Required<Omit<Options, 'bankSource' | 'uiDir'>> & Pick<Options, 'bankSource' | 'uiDir'> {
  const addr = process.env.MAGPIE_ADDR?.replace(/^(0\.0\.0\.0|\[::\]):/, '127.0.0.1:');
  const gateway = (
    input.gateway ||
    process.env.MAGPIE_FINGERPRINT_GATEWAY ||
    (addr ? `http://${addr}` : 'http://127.0.0.1:3425')
  ).replace(/\/+$/, '');
  const url = new URL(gateway);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new Error(
      'Gateway must be an HTTP(S) origin without credentials, path, query or fragment.',
    );
  if (input.autoCheckBank !== undefined && typeof input.autoCheckBank !== 'boolean')
    throw new Error('autoCheckBank must be true or false.');
  const maxSampleBytes =
    input.maxSampleBytes ??
    Number(process.env.MAGPIE_FINGERPRINT_MAX_SAMPLE_BYTES || magpie.options.maxSampleBytes);
  if (!Number.isInteger(maxSampleBytes) || maxSampleBytes < MIB || maxSampleBytes > 1024 * MIB)
    throw new Error('maxSampleBytes must be 1048576 (1 MiB) to 1073741824 (1 GiB).');
  const port = input.port ?? Number(process.env.MAGPIE_FINGERPRINT_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid service port.');
  return {
    port,
    autoCheckBank: input.autoCheckBank ?? magpie.options.autoCheckBank,
    maxSampleBytes,
    gateway,
    apiKey: input.apiKey || process.env.MAGPIE_FINGERPRINT_API_KEY || '',
    dataDir:
      input.dataDir ||
      process.env.MAGPIE_FINGERPRINT_DATA_DIR ||
      join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie', 'fingerprint'),
    bankSource: input.bankSource || process.env.MAGPIE_FINGERPRINT_BANK_SOURCE,
    demo: input.demo ?? false,
    uiDir: input.uiDir,
  };
}
