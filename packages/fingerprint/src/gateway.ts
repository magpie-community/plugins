import type { Account, Model, Provenance } from './types';
import { boundedText } from './http';
/**
 * X-Magpie-Account's value for an account. A header value is ASCII on the
 * wire and fetch refuses to send any other, so a name that isn't (北冥,
 * plugins#615) goes percent-encoded, which Magpie reads back decoded. An
 * ASCII name goes as it is, as every Magpie before that reads it.
 */
export function accountHeader(account: string) {
  return /^[\x20-\x7e]*$/.test(account) ? account : encodeURIComponent(account);
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

/**
 * Magpie's Go gateway writes X-Magpie-Model and X-Magpie-Provider as raw UTF-8
 * bytes on the wire, while WHATWG fetch exposes response headers as ISO-8859-1
 * ByteStrings (one code unit per byte). Decode valid UTF-8 byte sequences back
 * to text so non-ASCII provider or model IDs match the UTF-8 JSON target.
 */
export function decodeHeaderValue(value: string | null): string | undefined {
  if (!value) return undefined;
  if (/^[\x00-\x7f]*$/.test(value)) return value;
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) return value;
    bytes[i] = code;
  }
  try {
    return utf8Fatal.decode(bytes);
  } catch {
    return value;
  }
}
export class Gateway {
  constructor(
    readonly url: string,
    private key = '',
  ) {}
  headers(extra: Record<string, string> = {}) {
    return {
      'content-type': 'application/json',
      ...(this.key ? { authorization: `Bearer ${this.key}` } : {}),
      ...extra,
    };
  }
  redact(message: unknown) {
    return String(message instanceof Error ? message.message : message)
      .replaceAll(this.key || '\u0000', '[redacted]')
      .slice(0, 500);
  }
  async catalog(): Promise<{ models: Model[]; accounts: Account[] }> {
    const res = await fetch(`${this.url}/v1/models`, {
      // Magpie's peer catalog keeps provider-qualified IDs even in Bare IDs Only mode.
      // The peer user agent also keeps routing-group metadata on remote gateway reads.
      headers: this.headers({ 'X-Magpie-Drawers': '1', 'User-Agent': 'magpie' }),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Magpie model catalog returned HTTP ${res.status}.`);
    }
    const data = JSON.parse(await boundedText(res, 4 * 1024 * 1024)) as {
      data?: Record<string, any>[];
    };
    const raw = Array.isArray(data.data) ? data.data : [];
    const seen = new Set<string>();
    const models: Model[] = [];
    for (const m of raw) {
      const id = m?.id;
      if (typeof id !== 'string' || id.startsWith('group/') || seen.has(id)) continue;
      const separator = id.indexOf('/');
      if (separator < 1 || separator === id.length - 1) continue;
      // Magpie only sends member cards for groups. Older peers can omit them.
      if (Array.isArray(m.magpie_cards)) continue;
      // Remote gateways prefix group IDs with their own paths. A provider can be named "auto".
      if (
        m.magpie_by === 'routing group' &&
        ((id.startsWith('auto/') && m.owned_by !== 'auto') ||
          id.includes('/group/') ||
          id.includes('/auto/'))
      )
        continue;
      if (m.kind === 'image') continue;
      if (/^(embedding|image|audio)(_|$)/.test(m.type || '')) continue;
      if (
        Array.isArray(m.modalities?.output) &&
        m.modalities.output.length > 0 &&
        !m.modalities.output.includes('text')
      )
        continue;
      const native = Array.isArray(m.native_endpoints) ? m.native_endpoints : [];
      if (
        native.length &&
        native.every(
          (endpoint: unknown) =>
            typeof endpoint === 'string' && /\/(images|embeddings|audio)\b/.test(endpoint),
        )
      )
        continue;
      seen.add(id);
      models.push({
        id,
        name: String(m.display_name || m.name || id),
        provider: id.slice(0, separator),
        efforts: (Array.isArray(m.reasoning_levels)
          ? m.reasoning_levels
          : Array.isArray(m.supported_reasoning_levels)
            ? m.supported_reasoning_levels.map((v) => (typeof v === 'string' ? v : v?.effort))
            : []
        ).filter((v: unknown) => typeof v === 'string'),
        nativeEndpoints: native.filter((v: unknown) => typeof v === 'string'),
      });
    }
    // kept=1 reads Magpie's cached report; opening this page must never probe
    // upstream accounts just to populate a selector.
    const accounts: Account[] = [];
    try {
      const quotas = await fetch(`${this.url}/v1/magpie/quotas?kept=1`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
      });
      if (quotas.ok) {
        const report = JSON.parse(await boundedText(quotas, 1024 * 1024));
        for (const item of report.data || [])
          if (
            typeof item.provider === 'string' &&
            typeof item.user === 'string' &&
            item.user &&
            (!item.kind || item.kind === 'subscription')
          ) {
            if (!accounts.some((a) => a.provider === item.provider && a.id === item.user))
              // name is the provider's (WorkBuddy); alias is the account's own
              accounts.push({
                id: item.user,
                name: String(item.alias || item.user),
                provider: item.provider,
              });
          }
      } else {
        await quotas.body?.cancel();
      }
    } catch {
      /* Account enumeration is optional and may be denied by a scoped key. */
    }
    return { models, accounts };
  }
  async route(provenance: Provenance) {
    try {
      const res = await fetch(
        `${this.url}/v1/magpie/route?session=${encodeURIComponent(provenance.session)}`,
        { headers: this.headers(), signal: AbortSignal.timeout(2500), redirect: 'error' },
      );
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Route metadata HTTP ${res.status}`);
      }
      provenance.route = JSON.parse(await boundedText(res, 256 * 1024));
      const route = (provenance.route as any)?.route ?? (provenance.route as any);
      if (route?.model && typeof route.model === 'string') {
        provenance.model ??= route.model;
        if (route.model !== provenance.requestedModel) provenance.mismatch = true;
      }
    } catch (e) {
      provenance.routeError = this.redact(e);
    }
  }
}
