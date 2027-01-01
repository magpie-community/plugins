import type { Job } from './types';

export const HISTORY_LIMIT = 200;
export const exportJob = (job: Job) => ({ schema: 'magpie-fingerprint/v1', ...job });
