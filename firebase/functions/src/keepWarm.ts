import { logger } from 'firebase-functions';
import { OAuth2Client } from 'google-auth-library';

/**
 * Keeps one server of each function a rider waits on running, free of charge: Cloud Run shuts an
 * idle server down after about a quarter of an hour, doesn't bill one while it idles, and a short
 * call now and then starts that over. (An always-on server, minInstances, is billed all day.) The
 * scheduled keepServersWarm makes the calls; each carries its service account's own identity
 * token, so nobody else can ask for this work without signing in.
 */

const AUDIENCE = 'pathly-keep-warm';
const PING_TIMEOUT_MS = 120_000;
/** A server that's already warm checks for newer timetables this often; in between, a ping only keeps it up. */
const REWARM_MS = 30 * 60_000;

type KeepWarmVerifier = (token: string) => Promise<string | null>;

const client = new OAuth2Client();
/** The service account a Google identity token for keeping warm belongs to; throws when it isn't one. */
async function tokenAccount(token: string): Promise<string | null> {
  const payload = (await client.verifyIdToken({ idToken: token, audience: AUDIENCE })).getPayload();
  return payload?.email_verified ? payload.email ?? null : null;
}

let verifier: KeepWarmVerifier = tokenAccount;
/** Unit-test dependency injection only. */
export function setKeepWarmVerifierForTests(value: KeepWarmVerifier | undefined): void {
  verifier = value ?? tokenAccount;
  warmedAt = null;
}

/** Whether a call is the scheduled keep-warm (made by `account`); any other call is checked as usual. */
export async function isKeepWarmCall(data: unknown, account: string): Promise<boolean> {
  const token = (data as { keepWarm?: unknown } | null | undefined)?.keepWarm;
  if (typeof token !== 'string' || token.length > 4096) return false;
  try {
    return (await verifier(token)) === account;
  } catch {
    return false;
  }
}

let warmedAt: number | null = null;
/** Runs `warm` on a server just started, or not warmed for a while. (Each function has servers of its own.) */
export async function keepWarm(warm: () => Promise<unknown>, nowMs = Date.now()): Promise<{ warmed: true }> {
  if (warmedAt === null || nowMs - warmedAt >= REWARM_MS) {
    await warm();
    warmedAt = nowMs;
  }
  return { warmed: true };
}

/** This function's own identity token, from the server it runs on. */
async function identityToken(): Promise<string> {
  const url = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${AUDIENCE}&format=full`;
  const response = await fetch(url, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`identity token: HTTP ${response.status}`);
  return response.text();
}

/** Calls each function once; one that fails doesn't stop the others. */
export async function pingFunctions(names: readonly string[], baseUrl: string): Promise<void> {
  const token = await identityToken();
  await Promise.all(names.map(async (name) => {
    try {
      const response = await fetch(`${baseUrl}/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { keepWarm: token } }),
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      logger.warn('Could not keep a function warm', { event: 'keep_warm_failed', name, reason: error instanceof Error ? error.message : String(error) });
    }
  }));
}
