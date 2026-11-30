
import { callable } from '../lib/firebase';

/** The Cloud Functions whose cold start the rider would otherwise wait on first. */
type WarmedFunction = 'findNearbyTransit' | 'getRouteGeometry' | 'getWalkingPath' | 'searchTransitStops' | 'planTrip' | 'describeTransitRoute';
const WARMED_FUNCTIONS: readonly WarmedFunction[] = ['findNearbyTransit', 'getRouteGeometry', 'getWalkingPath'];

/** How long a first real request waits for its warm-up before going out anyway. */
export const WARMUP_WAIT_CAP_MS = 8_000;

/** What a rider needs next once search is open: its own stops, then a trip to the place they pick, or the line they tap. */
const SEARCH_WARMED_FUNCTIONS: readonly WarmedFunction[] = ['searchTransitStops', 'planTrip', 'describeTransitRoute', 'getRouteGeometry'];
/** An idle server is shut down after a while, so opening search again this much later warms anew. */
export const SEARCH_REWARM_MS = 10 * 60_000;
/** The trip planner loads every timetable first; a plan sent sooner would start a second server doing the same. */
export const PLANNER_WARMUP_WAIT_CAP_MS = 25_000;

/** How long the planner's own warm-up call may run. */
const PLANNER_WARMUP_TIMEOUT_MS = 120_000;

let warmedUid: string | null = null;
// Warm-ups still in flight. An entry is removed once it settles or its wait cap passes, so later
// requests never wait.
const pending = new Map<WarmedFunction, Promise<void>>();

/**
 * Starts the backend's slowest cold starts while the app is still opening (finding the rider,
 * drawing the map), once per signed-in rider per app session. Nothing is shown for it, and a
 * failure is ignored: the real requests work either way, just slower.
 */
export function warmBackend(uid: string): void {
  if (warmedUid === uid) return;
  warmedUid = uid;
  WARMED_FUNCTIONS.forEach(warm);
}

let searchWarmedAt: number | null = null;

/** Starts stop search, the trip planner and what opens a line as the search page opens, while the rider is still typing. A failure is ignored. */
export function warmTripSearch(now = Date.now()): void {
  if (searchWarmedAt !== null && now - searchWarmedAt < SEARCH_REWARM_MS) return;
  searchWarmedAt = now;
  SEARCH_WARMED_FUNCTIONS.filter((name) => !pending.has(name)).forEach(warm);
}

function warm(name: WarmedFunction): void {
  // The planner's first load can outlast the client's usual wait.
  const call = name === 'planTrip' ? callable(name, undefined, PLANNER_WARMUP_TIMEOUT_MS) : callable(name);
  const warmup: Promise<void> = call({ warmup: true }).then(
    () => undefined,
    () => undefined,
  );
  pending.set(name, warmup);
  void warmup.then(() => {
    if (pending.get(name) === warmup) pending.delete(name);
  });
}

/**
 * Resolves once `name`'s warm-up has finished, or after `capMs`. Each function handles one
 * request at a time, so a real request sent while its warm-up is still running would start a
 * second cold instance instead of using the one being prepared.
 */
export function whenWarm(name: WarmedFunction, capMs = WARMUP_WAIT_CAP_MS): Promise<void> {
  const warmup = pending.get(name);
  if (!warmup) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      // A warm-up this slow isn't worth waiting for again.
      if (pending.get(name) === warmup) pending.delete(name);
      resolve();
    }, capMs);
  });
  return Promise.race([warmup, cap]).finally(() => clearTimeout(timer));
}

/** Test isolation only. */
export function resetBackendWarmupForTests(): void {
  warmedUid = null;
  searchWarmedAt = null;
  pending.clear();
}
