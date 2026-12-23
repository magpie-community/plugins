import { serviceURL, USER_AGENT } from "./types.ts";

// The status lets magpie's web search rest a refused account (401, 402, 429)
// and try the next search API; the message never carries the response body.
export class APIError extends Error {
  status: number;
  retryAfter?: string;
  constructor(message: string, status: number, retryAfter?: string) {
    super(message);
    this.status = status;
    if (retryAfter) this.retryAfter = retryAfter;
  }
}
export class AuthenticationError extends APIError {}

// Where an out-of-credits account is sent. The utm source tells Magpie top-ups apart.
export const TOPUP_URL = "https://s1.dev/pricing?utm_source=magpie#pay-as-you-go";

// A 402 is Search1API's answer to an account that is out of credits. Agents
// that see only "402" tend to retry or report an outage instead of telling the
// user, so the error says what it means and where to top up. The text is fixed
// here: the response body is still never read.
const OUT_OF_CREDITS =
  `The Search1API account is out of credits, so every Search1API tool will fail until the user tops up (from $5 for 5,000 credits) at ${TOPUP_URL} . Tell the user and share the link; this needs their action, and retrying will not help.`;

// Only the reviewed endpoints (the tools, web search, the page reader and feedback) are exposed. Match the original client's
// request bodies and deadlines without adding runtime npm dependencies.
// A call with a body is a POST to /name; one without is a GET of /path
// (social, ecommerce and deepcrawl status), which defaults to /name.
export async function request(
  baseUrl: string,
  name: string,
  token: string,
  body: Record<string, unknown> | undefined,
  signal: AbortSignal,
  path: string = name,
): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetch(serviceURL(`${baseUrl}/${path}`), {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      Accept: "application/json",
      ...(body && { "Content-Type": "application/json" }),
      Authorization: `Bearer ${token}`,
      "User-Agent": USER_AGENT,
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(name === "ask" ? 45_000 : name === "deepcrawl/status" ? 10_000 : 30_000),
    ]),
  });
  if (!response.ok) {
    // Error bodies can echo credentials. Expose only the endpoint and status.
    await response.body?.cancel();
    const ErrorType = response.status === 401 ? AuthenticationError : APIError;
    throw new ErrorType(
      `Search1API ${name} request failed (${response.status}).${response.status === 402 ? ` ${OUT_OF_CREDITS}` : ""}`,
      response.status,
      response.headers.get("retry-after") ?? undefined,
    );
  }
  try {
    return await response.json();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.name === "TimeoutError") throw error;
    throw new Error(`Search1API returned invalid JSON for ${name}.`);
  }
}
