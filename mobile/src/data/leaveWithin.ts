import type { NavigationCursor } from './enrouteNavigation';
import { departureChoiceKey, legDepartureOptions, retimeItinerary } from './tripDepartures';
import type { Itinerary, TransitStep } from './tripPlanning';

/** This much of the first walk done, the rider has set off: they no longer need telling when to. */
const SET_OFF_SECONDS = 60;
/** Later than this, the departure is missed: the trip moves to the next one. */
const MISSED_GRACE_MS = 60_000;

/** The walk to the first ride while the rider is still on it, with what's left of it; null once they're at the stop. */
function firstWalk(itinerary: Itinerary, cursor: NavigationCursor, remainingSeconds: number | undefined) {
  const rideIndex = itinerary.steps.findIndex((step) => step.kind === 'transit');
  if (rideIndex < 1 || cursor.phase !== 'walking' || cursor.stepIndex >= rideIndex) return null;
  const walkSeconds = itinerary.steps.slice(0, rideIndex).reduce((sum, step) => sum + step.durationSeconds, 0);
  return { ride: itinerary.steps[rideIndex] as TransitStep, walkSeconds, remainingSeconds };
}

/**
 * When the rider of a trip under way has to set off to catch its first ride (ISO). Null once they've
 * set off. `itinerary` has the times as now expected.
 */
export function leaveBy(itinerary: Itinerary, cursor: NavigationCursor, remainingSeconds: number | undefined): string | null {
  const [first] = itinerary.steps;
  // With no walk known to the first stop, its departure is all there is to go by.
  if (first?.kind === 'transit') return cursor.stepIndex === 0 && cursor.phase === 'waiting-to-board' ? first.from.time : null;
  const walk = firstWalk(itinerary, cursor, remainingSeconds);
  if (!walk) return null;
  const setOff = remainingSeconds === undefined ? cursor.checkpointOrdinal > 0 : remainingSeconds < walk.walkSeconds - SET_OFF_SECONDS;
  return setOff ? null : new Date(Date.parse(walk.ride.from.time) - (remainingSeconds ?? walk.walkSeconds) * 1000).toISOString();
}

/**
 * The trip moved to its first ride's next departure that can be made, once the one it has can't be
 * any more (the rider never left in time); null while it can, or with none to move to. `expected` is
 * the trip with its times as now expected: a late vehicle can still be caught.
 */
export function nextIfMissed(itinerary: Itinerary, expected: Itinerary, cursor: NavigationCursor, remainingSeconds: number | undefined, nowMs: number): Itinerary | null {
  const walk = firstWalk(expected, cursor, remainingSeconds);
  if (!walk) return null;
  // Partway there with no fix to say how far, how long is left isn't known.
  if (remainingSeconds === undefined && cursor.checkpointOrdinal > 0) return null;
  const left = remainingSeconds ?? walk.walkSeconds;
  if (nowMs + left * 1000 <= Date.parse(walk.ride.from.time) + MISSED_GRACE_MS) return null;
  const underWay = { lockedLegs: 0, walkSeconds: left };
  const planned = itinerary.steps.find((step): step is TransitStep => step.kind === 'transit')!;
  const options = (legDepartureOptions(itinerary, new Map(), nowMs, underWay)[0] ?? [])
    .filter((option) => option.reachable && !option.selected && Date.parse(option.departs) > Date.parse(planned.from.time));
  if (options.length === 0) return null;
  const next = options.reduce((best, option) => (Date.parse(option.arrives) < Date.parse(best.arrives) ? option : best));
  const moved = retimeItinerary(itinerary, new Map([[0, departureChoiceKey(next)]]), nowMs, underWay);
  return moved === itinerary ? null : moved;
}
