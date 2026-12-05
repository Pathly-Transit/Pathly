/**
 * NJ Transit's developer API. Unlike every other feed here it isn't a plain GET: each call is a POST
 * with a form, and the form carries a token that's first traded for the developer account's username
 * and password. Rail and bus are two separate APIs with the same endpoints:
 *
 *   POST {base}/getToken             username, password -> { UserToken }  (bus: authenticateUser)
 *   POST {base}/getGTFS              token -> the static GTFS ZIP
 *   POST {base}/getTripUpdates       token -> GTFS-RT trip updates
 *   POST {base}/getVehiclePositions  token -> GTFS-RT vehicle positions
 *   POST {base}/getAlerts            token -> GTFS-RT service alerts
 *
 * The rest of the backend names these calls with `njt://<system>/<endpoint>` URLs (in gtfsAgencies.ts)
 * and fetches them through `fetchUpstream`, so its caching and error handling stay the same as for a
 * plain feed. Set once with:
 *   firebase functions:secrets:set NJ_TRANSIT_USERNAME
 *   firebase functions:secrets:set NJ_TRANSIT_PASSWORD
 * (the same developer account for rail and bus unless NJ_TRANSIT_BUS_USERNAME/PASSWORD are set too).
 */

export type NjtSystem = 'rail' | 'bus';
export type NjtEndpoint = 'getGTFS' | 'getTripUpdates' | 'getVehiclePositions' | 'getAlerts';

const API_BASE: Record<NjtSystem, string> = {
  rail: 'https://raildata.njtransit.com/api/GTFSRT',
  bus: 'https://pcsdata.njtransit.com/api/GTFSG2',
};

/** Where each API trades the login for a token: the bus API names it differently (its swagger, /swagger/GTFSG2). */
const TOKEN_ENDPOINT: Record<NjtSystem, string> = { rail: 'getToken', bus: 'authenticateUser' };

/** NJ Transit limits how many tokens an account may get a day, so one is kept for most of a day. */
const TOKEN_TTL_MS = 20 * 60 * 60_000;
const TOKEN_TIMEOUT_MS = 10_000;

export function njtUrl(system: NjtSystem, endpoint: NjtEndpoint): string {
  return `njt://${system}/${endpoint}`;
}

export function parseNjtUrl(url: string): { system: NjtSystem; endpoint: NjtEndpoint } | null {
  const match = /^njt:\/\/(rail|bus)\/(getGTFS|getTripUpdates|getVehiclePositions|getAlerts)$/.exec(url);
  return match ? { system: match[1] as NjtSystem, endpoint: match[2] as NjtEndpoint } : null;
}

function credentials(system: NjtSystem): { username: string; password: string } | null {
  const username = (system === 'bus' ? process.env.NJ_TRANSIT_BUS_USERNAME : undefined) || process.env.NJ_TRANSIT_USERNAME;
  const password = (system === 'bus' ? process.env.NJ_TRANSIT_BUS_PASSWORD : undefined) || process.env.NJ_TRANSIT_PASSWORD;
  return username && password ? { username, password } : null;
}

/** Whether this instance has the developer account NJ Transit's API needs. */
export function njtConfigured(system: NjtSystem = 'rail'): boolean {
  return credentials(system) !== null;
}

const tokens = new Map<NjtSystem, { token: string; expiresAt: number }>();
const pendingTokens = new Map<NjtSystem, Promise<string>>();

/** Test isolation only. */
export function resetNjtTokensForTests(): void {
  tokens.clear();
  pendingTokens.clear();
}

function form(fields: Record<string, string>): FormData {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  return body;
}

async function njtToken(system: NjtSystem, fetchImpl: typeof fetch): Promise<string> {
  const saved = tokens.get(system);
  if (saved && saved.expiresAt > Date.now()) return saved.token;
  const pending = pendingTokens.get(system);
  if (pending) return pending;
  const login = credentials(system);
  if (!login) throw new Error(`NJ Transit ${system} API is not configured`);
  const promise = (async () => {
    const response = await fetchImpl(`${API_BASE[system]}/${TOKEN_ENDPOINT[system]}`, { method: 'POST', body: form(login), signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`NJ Transit ${system} token request failed: ${response.status}`);
    const answer = await response.json() as { Authenticated?: string; UserToken?: string; errorMessage?: string };
    if (!answer.UserToken || String(answer.Authenticated).toLowerCase() === 'false') {
      throw new Error(`NJ Transit ${system} refused the developer account${answer.errorMessage ? `: ${answer.errorMessage}` : ''}`);
    }
    tokens.set(system, { token: answer.UserToken, expiresAt: Date.now() + TOKEN_TTL_MS });
    return answer.UserToken;
  })();
  pendingTokens.set(system, promise);
  try {
    return await promise;
  } finally {
    pendingTokens.delete(system);
  }
}

/**
 * `fetch`, except that an `njt://` URL becomes NJ Transit's token-authenticated POST. A token the
 * API no longer accepts (401/403) is traded for a fresh one once.
 */
export async function fetchUpstream(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const njt = parseNjtUrl(url);
  if (!njt) return fetchImpl(url, init);
  const call = async () => fetchImpl(`${API_BASE[njt.system]}/${njt.endpoint}`, {
    method: 'POST',
    body: form({ token: await njtToken(njt.system, fetchImpl) }),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  const response = await call();
  if (response.status !== 401 && response.status !== 403) return response;
  tokens.delete(njt.system);
  return call();
}
