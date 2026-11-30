import type { Itinerary, TransitStep, TripDeparture, TripStep } from './tripPlanning';
import { rideRunSeedKey, sameTripRunRef, tripRunRefKey } from './tripRunRef';

/**
 * Picking another departure for a leg of a planned trip (the departure box on each leg). The
 * backend lists each matched leg's scheduled departures between the same two stops; choosing one
 * re-times that leg, and every later leg moves to the first departure it can then make: later when
 * the connection is missed, earlier when an earlier pick frees one up.
 */

/** A rider's picks: transit leg index (0-based, transit legs only) -> the chosen `departs`. */
export type DepartureChoices = ReadonlyMap<number, string>;

/** Native options distinguish two runs even when their departure clocks are identical. */
export const departureChoiceKey = (option: TripDeparture): string => option.runSeed ? rideRunSeedKey(option.runSeed) : option.runRef ? tripRunRefKey(option.runRef) : option.departs;

/** A departure as the leg's box offers it. */
export type LegDepartureOption = TripDeparture & { selected: boolean; reachable: boolean };

/** Departures within this of each other are the same one. */
const SAME_DEPARTURE_MS = 60_000;
/** The least time to change vehicles at the same stop, when a moved connection is re-picked. */
const TRANSFER_BUFFER_MS = 60_000;

const ms = (iso: string) => Date.parse(iso);

function plannedDeparture(step: TransitStep): TripDeparture {
  return { departs: step.from.time, arrives: step.to.time, ...(step.stops ? { stopTimes: step.stops.map((stop) => stop.time) } : {}), ...(step.runRef ? { runRef: step.runRef } : {}), ...(step.runSeed ? { runSeed: step.runSeed } : {}) };
}

/** Every departure the leg could take, the planned one included, in time order. */
function departuresOf(step: TransitStep): TripDeparture[] {
  const listed = step.departures ?? [];
  const planned = plannedDeparture(step);
  const all = listed.some((option) => step.runSeed ? option.runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(step.runSeed)
    : step.runRef ? sameTripRunRef(option.runRef, step.runRef) : Math.abs(ms(option.departs) - ms(planned.departs)) < SAME_DEPARTURE_MS) ? listed : [...listed, planned];
  return [...all].sort((a, b) => ms(a.departs) - ms(b.departs));
}

function retimeStep(step: TransitStep, option: TripDeparture): TransitStep {
  const shift = ms(option.departs) - ms(step.from.time);
  // Another departure has no known run ID: keeping the original would identify the wrong
  // vehicle and reject an exact fresh match. Equivalent timezone spellings keep that ID.
  const { live: _live, connection: _connection, boardTrack: _boardTrack, alightTrack: _alightTrack, tripId, runRef, runSeed, ...rest } = step;
  const sameSeed = !option.runSeed || Boolean(runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(runSeed));
  return {
    ...rest,
    ...(option.runRef ? { tripId: option.runRef.tripId, runRef: option.runRef }
      : shift === 0 && sameSeed ? { ...(tripId !== undefined ? { tripId } : {}), ...(runRef ? { runRef } : {}) } : {}),
    ...(option.runSeed ? { runSeed: option.runSeed } : shift === 0 && runSeed ? { runSeed } : {}),
    from: { ...step.from, time: option.departs },
    to: { ...step.to, time: option.arrives },
    durationSeconds: Math.max(0, (ms(option.arrives) - ms(option.departs)) / 1000),
    ...(step.stops ? {
      stops: step.stops.map((stop, index) => ({
        ...stop,
        // The same stops in between have their own times; otherwise they move with the departure.
        time: option.stopTimes?.[index] ?? new Date(ms(stop.time) + shift).toISOString(),
      })),
    } : {}),
  };
}

/** Seconds walking right before each transit leg, by transit leg index. */
function walksBefore(steps: readonly TripStep[]): number[] {
  const walks: number[] = [];
  let pending = 0;
  for (const step of steps) {
    if (step.kind === 'walk') pending += step.durationSeconds;
    else {
      walks.push(pending);
      pending = 0;
    }
  }
  return walks;
}

function withoutConnection(step: TransitStep): TransitStep {
  const { connection: _connection, ...rest } = step;
  return rest;
}

/** A trip under way: what's already done or boarded stays, and nothing moves that the rider didn't pick. */
export type DeparturesUnderWay = {
  /** Transit legs finished or boarded, from the start. */
  lockedLegs: number;
  /** When the last of those is expected to arrive, when it's not its planned time. */
  lockedArrival?: string;
  /** What's left of the walk to the next ride; the whole planned walk when unknown. */
  walkSeconds?: number;
};

type Retimed = { itinerary: Itinerary; earliest: number[] };

function retime(itinerary: Itinerary, choices: DepartureChoices, nowMs: number, underWay?: DeparturesUnderWay): Retimed {
  const walks = walksBefore(itinerary.steps);
  const earliest: number[] = [];
  let legIndex = 0;
  let previousArrival: number | null = null;
  // Whether an earlier leg runs at other times than planned; until one does, the plan's own
  // connections stand.
  let shifted = false;
  const steps = itinerary.steps.map((step): TripStep => {
    if (step.kind !== 'transit') return step;
    const index = legIndex;
    legIndex += 1;
    if (underWay && index < underWay.lockedLegs) {
      earliest.push(Infinity);
      previousArrival = index === underWay.lockedLegs - 1 && underWay.lockedArrival ? ms(underWay.lockedArrival) : ms(step.to.time);
      return step;
    }
    const nextRide = underWay !== undefined && index === underWay.lockedLegs;
    // Off the last vehicle already: what's left of the walk counts from now.
    const walkMs = (nextRide ? underWay.walkSeconds ?? walks[index] ?? 0 : walks[index] ?? 0) * 1000;
    if (nextRide && previousArrival !== null) previousArrival = Math.max(previousArrival, underWay.walkSeconds === undefined ? 0 : nowMs);
    // The first leg can be caught after walking from now; later ones after the previous arrival.
    const canMake = previousArrival === null ? nowMs + walkMs : previousArrival + walkMs;
    earliest.push(canMake);
    const options = departuresOf(step);
    const chosen = choices.get(index);
    const picked = chosen !== undefined ? options.find((option) => (departureChoiceKey(option) === chosen || option.departs === chosen) && ms(option.departs) >= canMake) : undefined;
    let option = picked;
    if (!option && underWay && !shifted) option = plannedDeparture(step);
    if (!option) {
      const planned = plannedDeparture(step);
      // The first leg keeps its planned time unless the rider picks another, or can no longer walk
      // there in time: then it moves to the first departure they can still make, so the times and
      // "Leave within" follow the clock. A later leg after a moved one takes the first departure it
      // can make (with time to change when there's no walk), earlier or later than planned; after
      // unmoved legs, the plan's connection stands.
      const firstMakeable = (from: number) => options.find((candidate) => ms(candidate.departs) >= from);
      option = previousArrival === null
        ? ms(planned.departs) >= canMake ? planned : firstMakeable(canMake) ?? planned
        : shifted
          ? firstMakeable(canMake + (walkMs > 0 ? 0 : TRANSFER_BUFFER_MS)) ?? firstMakeable(canMake) ?? planned
          : ms(planned.departs) >= canMake ? planned : firstMakeable(canMake) ?? planned;
    }
    const kept = option.departs === step.from.time && option.arrives === step.to.time
      && (!option.runRef || sameTripRunRef(option.runRef, step.runRef))
      && (!option.runSeed || (step.runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(step.runSeed)));
    // After a moved leg, the planned connection into this one no longer holds either way.
    const retimed = !kept ? retimeStep(step, option) : shifted && step.connection ? withoutConnection(step) : step;
    if (!kept) shifted = true;
    previousArrival = ms(retimed.to.time);
    return retimed;
  });

  const original = itinerary.steps.filter((step): step is TransitStep => step.kind === 'transit');
  const updated = steps.filter((step): step is TransitStep => step.kind === 'transit');
  const first = original[0];
  const last = original.at(-1);
  if (!first || !last) return { itinerary, earliest };
  const departureTime = new Date(ms(itinerary.departureTime) + ms(updated[0]!.from.time) - ms(first.from.time)).toISOString();
  const arrivalTime = new Date(ms(itinerary.arrivalTime) + ms(updated.at(-1)!.to.time) - ms(last.to.time)).toISOString();
  return {
    itinerary: { ...itinerary, steps, departureTime, arrivalTime, durationSeconds: Math.max(0, (ms(arrivalTime) - ms(departureTime)) / 1000) },
    earliest,
  };
}

/** The trip with the rider's picked departures, later legs moved to connections they can make. */
export function retimeItinerary(itinerary: Itinerary, choices: DepartureChoices, nowMs: number, underWay?: DeparturesUnderWay): Itinerary {
  const retimed = retime(itinerary, choices, nowMs, underWay).itinerary;
  // Unchanged (nothing picked, the planned departure still makeable): the same trip, so memos hold.
  return retimed.steps.every((step, index) => step === itinerary.steps[index]) ? itinerary : retimed;
}

/**
 * Each transit leg's departures for its box (an empty list for a leg with no others to pick):
 * which one the trip takes, and whether it can still be made.
 */
export function legDepartureOptions(itinerary: Itinerary, choices: DepartureChoices, nowMs: number, underWay?: DeparturesUnderWay): LegDepartureOption[][] {
  const { itinerary: retimed, earliest } = retime(itinerary, choices, nowMs, underWay);
  const original = itinerary.steps.filter((step): step is TransitStep => step.kind === 'transit');
  const updated = retimed.steps.filter((step): step is TransitStep => step.kind === 'transit');
  return original.map((step, index) => {
    if (!step.departures || step.departures.length < 2 || (underWay && index < underWay.lockedLegs)) return [];
    const selected = updated[index]!;
    const taken = ms(selected.from.time);
    return departuresOf(step).map((option) => ({
      ...option,
      selected: selected.runSeed ? Boolean(option.runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(selected.runSeed))
        : selected.runRef ? sameTripRunRef(option.runRef, selected.runRef) : Math.abs(ms(option.departs) - taken) < SAME_DEPARTURE_MS,
      reachable: ms(option.departs) >= (earliest[index] ?? 0),
    }));
  });
}

/**
 * The few departures the box shows before "All departures": the one taken and the next ones the
 * rider can make, up to `count`.
 */
export function quickDepartureOptions(options: readonly LegDepartureOption[], count = 3): LegDepartureOption[] {
  const selectedIndex = options.findIndex((option) => option.selected);
  const firstReachable = options.findIndex((option) => option.reachable);
  const start = selectedIndex >= 0 && (firstReachable < 0 || selectedIndex < firstReachable) ? selectedIndex : Math.max(0, firstReachable);
  const shown = options.slice(start).filter((option) => option.reachable || option.selected).slice(0, count);
  const selected = options[selectedIndex];
  // The taken departure is always among them, even when it's later than the first few.
  if (selected && !shown.includes(selected)) shown.splice(count - 1, 1, selected);
  return shown;
}
