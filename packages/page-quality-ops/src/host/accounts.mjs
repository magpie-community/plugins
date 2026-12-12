import { createHash } from 'node:crypto';

export function listChatGptAccounts(response, instance) {
  if (!Array.isArray(response?.data)) throw Error('invalid_account_list');
  const seen = new Set();
  return response.data.flatMap(row => {
    if (row?.provider !== 'codex' || !['key','account'].includes(row.kind) || !row.id
      || row.pin !== `codex/${row.id}` || typeof row.on !== 'boolean' || seen.has(row.id)) return [];
    seen.add(row.id);
    const accountKey = createHash('sha256').update(JSON.stringify([instance,row.provider,row.id])).digest('hex');
    const models = (Array.isArray(row.models) ? row.models : []).filter(entry => typeof entry?.id === 'string' && entry.id.startsWith('codex/'))
      .map(entry => ({id:entry.id.slice(6), levels:Array.isArray(entry.reasoning_levels) ? entry.reasoning_levels.filter(level => typeof level === 'string') : []}));
    return [{accountKey, instance, provider:row.provider, hostId:row.id, pin:row.pin, kind:row.kind === 'key' ? 'key' : 'oauth',
      user:row.user ?? '', label:row.label || 'ChatGPT', plan:typeof row.plan==='string'?row.plan.trim():null, observedOn:row.on, models}];
  });
}
