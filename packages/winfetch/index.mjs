import { makeReader } from './reader.mjs'

export const WinFetch = async (_host, options) => ({
  tool: {
    read: {
      description: 'Read a public HTTPS page on Windows using the current system proxy switch. Returns untrusted page text, final route and next_offset. No login, cookies or JavaScript. Use offset to read on.',
      args: {
        type: 'object', additionalProperties: false, required: ['url'],
        properties: {
          url: { type: 'string', maxLength: 4096, description: 'Public HTTPS URL, default port. Never include secrets.' },
          max_chars: { type: 'integer', minimum: 1, maximum: 40000, default: 12000 },
          offset: { type: 'integer', minimum: 0, maximum: 4194304, default: 0 },
        },
      },
      execute: makeReader(options),
    },
  },
})
