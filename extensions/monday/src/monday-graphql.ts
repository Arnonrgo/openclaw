/**
 * Tiny GraphQL client for monday.com used by channel-internal infra
 * (webhook registration, signature checks). Agent-driven reads/writes go
 * through mcli — this client is *only* for channel-lifecycle calls.
 *
 * Pure fetch, no third-party SDK, so the channel has no extra runtime deps.
 */

const MONDAY_API_URL = "https://api.monday.com/v2";
const DEFAULT_TIMEOUT_MS = 30_000;

export type MondayFetch = typeof fetch;

export type MondayGraphQLParams = {
  apiToken: string;
  query: string;
  variables?: Record<string, unknown>;
  /** Override for tests / non-default monday regions. */
  endpoint?: string;
  /** Default 30s. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam — defaults to globalThis.fetch. */
  fetchFn?: MondayFetch;
};

export class MondayApiError extends Error {
  readonly status: number;
  readonly errors: ReadonlyArray<{ message: string; extensions?: unknown }>;
  readonly raw: unknown;
  constructor(
    message: string,
    params: {
      status: number;
      errors?: ReadonlyArray<{ message: string; extensions?: unknown }>;
      raw?: unknown;
    },
  ) {
    super(message);
    this.name = "MondayApiError";
    this.status = params.status;
    this.errors = params.errors ?? [];
    this.raw = params.raw;
  }
}

export async function mondayGraphQL<T = unknown>(
  params: MondayGraphQLParams,
): Promise<T> {
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  if (!fetchFn) {
    throw new Error("fetch is not available — pass fetchFn explicitly");
  }
  const endpoint = params.endpoint ?? MONDAY_API_URL;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const ac = new AbortController();
  const onParentAbort = () => ac.abort();
  if (params.signal) {
    if (params.signal.aborted) ac.abort();
    else params.signal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timeoutHandle = timeoutMs > 0 ? setTimeout(() => ac.abort(), timeoutMs) : undefined;

  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: params.apiToken,
        "API-Version": "2024-10",
      },
      body: JSON.stringify({
        query: params.query,
        variables: params.variables ?? {},
      }),
      signal: ac.signal,
    });
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (params.signal) params.signal.removeEventListener("abort", onParentAbort);
  }

  let body: { data?: T; errors?: Array<{ message: string; extensions?: unknown }> };
  try {
    body = (await res.json()) as typeof body;
  } catch (err) {
    throw new MondayApiError(
      `monday graphql: invalid JSON response (status ${res.status}): ${err instanceof Error ? err.message : String(err)}`,
      { status: res.status },
    );
  }

  if (!res.ok) {
    throw new MondayApiError(
      `monday graphql: HTTP ${res.status}${body?.errors?.[0]?.message ? `: ${body.errors[0].message}` : ""}`,
      { status: res.status, errors: body?.errors, raw: body },
    );
  }
  if (body.errors && body.errors.length > 0) {
    throw new MondayApiError(`monday graphql: ${body.errors[0].message}`, {
      status: res.status,
      errors: body.errors,
      raw: body,
    });
  }
  if (body.data === undefined) {
    throw new MondayApiError("monday graphql: missing data field in response", {
      status: res.status,
      raw: body,
    });
  }
  return body.data;
}
