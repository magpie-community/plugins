/** Why the service itself ended a sample. The SDK reads samples over a loopback
 * connection and only sees that connection close. */
export class SampleFailure extends Error {
  constructor(
    message: string,
    readonly kind: 'over_limit' | 'deadline',
  ) {
    super(message);
  }
}

/** Reply text kept with a job, in characters. */
export const MAX_SAMPLE_TEXT = 100_000;
/** One SSE line or frame. A finished Responses event repeats the whole reply,
 * its encrypted reasoning included. */
export const MAX_SSE_FRAME = 4 * 1024 * 1024;
