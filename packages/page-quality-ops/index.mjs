import { startService } from './src/http/service.mjs';
import { createPlugin } from './src/runtime/plugin.mjs';

export default createPlugin(options=>startService({...options,pageAccessFile:new URL('./page/.quality-ops/quality-page-access.js',import.meta.url)}));
