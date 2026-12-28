import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const settings = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const maxBytes = 2 * 1024 * 1024

function executable(name) {
  if (process.platform !== 'win32') throw new Error('WinFetch requires Windows.')
  return join(process.env.SystemRoot, 'System32', name + '.exe')
}

// The plugin host may have inherited proxy variables when it started. Never
// let those override today's choice, or pass the agent's credentials to curl.
function environment() {
  const { SystemRoot, TEMP, TMP } = process.env
  return { SystemRoot, TEMP, TMP, PATH: join(SystemRoot, 'System32') }
}

export async function readSettings(signal) {
  const reg = executable('reg')
  try {
    const { stdout } = await run(reg, ['query', settings], {
      signal, timeout: 3000, windowsHide: true, env: environment(), maxBuffer: 256 * 1024,
    })
    return parseSettings(stdout)
  } catch {
    signal.throwIfAborted()
    throw new Error('Cannot read Windows Internet Settings; no request sent.')
  }
}

export function parseSettings(text) {
  const rows = new Map()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(ProxyEnable|ProxyServer|ProxyOverride|AutoConfigURL)\s+REG_\w+\s+(.*)$/i.exec(line)
    if (match) rows.set(match[1].toLowerCase(), match[2].trim())
  }
  const enabled = Number(rows.get('proxyenable') ?? '0')
  if (enabled !== 0 && enabled !== 1) throw new Error('Unexpected ProxyEnable value.')
  return {
    enabled: enabled === 1, server: rows.get('proxyserver') ?? '',
    bypass: rows.get('proxyoverride') ?? '', pac: Boolean(rows.get('autoconfigurl')),
  }
}

function bypassed(host, list) {
  return list.split(';').some(entry => {
    const pattern = entry.trim().toLowerCase().replace(/^https:\/\//, '').replace(/:443$/, '')
    if (!pattern || pattern === '<local>') return false // only fully qualified names are accepted
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\\*', '.*')
    return new RegExp(`^${escaped}$`).test(host)
  })
}

export function proxyFor(settings, host) {
  if (settings.pac) throw new Error('PAC is not supported. Configure a manual loopback HTTP proxy.')
  if (!settings.enabled || bypassed(host, settings.bypass)) return null
  const server = settings.server.includes('=')
    ? settings.server.split(';').map(s => s.trim()).find(s => /^https=/i.test(s))?.slice(6)
    : settings.server
  const match = /^(?:http:\/\/)?(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})\/?$/i.exec(server ?? '')
  if (!match || !Number(match[2]) || Number(match[2]) > 65535) {
    throw new Error('Expected a loopback HTTP proxy for HTTPS. Not falling back to direct.')
  }
  return `http://${match[1].toLowerCase()}:${Number(match[2])}`
}

export function curlArgs({ url, proxy, ip }) {
  // No .curlrc, globbing, cookies, authentication, automatic redirects or
  // decompression. --connect-to keeps TLS verification and SNI on the URL host.
  const args = ['--disable', '--globoff', '--silent', '--show-error', '--proto', '=https',
    '--connect-timeout', '6', '--max-time', '15', '--max-filesize', String(maxBytes),
    '--suppress-connect-headers', '--dump-header', '-', '--header', 'Accept: text/html,text/plain,text/markdown,application/json',
    '--user-agent', 'WinFetch/0.1 (Magpie)']
  if (proxy) args.push('--proxy', proxy)
  else args.push('--noproxy', '*')
  if (ip) args.push('--connect-to', `${url.hostname}:443:${ip}:443`)
  else if (!proxy) throw new Error('Direct requests require a validated address.')
  return [...args, '--url', url.href]
}

export function responseFrom(bytes) {
  // curl can include informational responses (e.g. 103 Early Hints).
  for (let i = 0; i < 5; i++) {
    const end = bytes.indexOf('\r\n\r\n')
    if (end < 0 || end > 65536) break
    const [first, ...lines] = bytes.subarray(0, end).toString('latin1').split('\r\n')
    const status = Number(/^HTTP\/[\d.]+\s+(\d{3})\b/.exec(first)?.[1])
    if (!status) break
    bytes = bytes.subarray(end + 4)
    if (status < 200) continue
    if (bytes.length > maxBytes) throw new Error('Page exceeds 2 MiB.')
    const headers = new Headers()
    for (const line of lines) {
      const pos = line.indexOf(':')
      if (pos > 0) headers.append(line.slice(0, pos), line.slice(pos + 1).trim())
    }
    return { status, headers, body: bytes }
  }
  throw new Error('Invalid HTTP response.')
}

export async function request(route, signal) {
  const args = curlArgs(route)
  let stdout
  try {
    ;({ stdout } = await run(executable('curl'), args, {
      env: environment(), encoding: 'buffer', maxBuffer: maxBytes + 65536,
      signal, timeout: 16000, windowsHide: true,
    }))
  } catch (err) {
    signal.throwIfAborted()
    if (err.code === 63 || err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('Page exceeds 2 MiB.')
    // execFile errors can contain the full command and URL. Keep them private.
    const mode = route.proxy ? 'Local proxy request failed; no direct retry' : 'Direct request failed'
    throw new Error(`${mode} (curl: ${err.code ?? 'timeout'}).`)
  }
  return responseFrom(stdout)
}
