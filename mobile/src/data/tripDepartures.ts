import { distanceMeters } from './enrouteNavigation';
import type { AlternativeRide, Itinerary, TransitStep, TripDeparture, TripStep } from './tripPlanning';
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

/** A departure as the leg's box offers it, and the line it's on when several go the leg's way. */
export type LegDepartureOption = TripDeparture & { selected: boolean; reachable: boolean; lineKey: string };

/** The leg's line, then the others that go the same way. */
export const rideLines = (step: TransitStep): AlternativeRide[] => [step, ...(step.alternatives ?? [])];

const lineName = (ride: AlternativeRide) => ride.line.shortName || ride.line.name;

/** Lines shown together in name order (1, 2, 3; N, Q, R, W), not by which leaves first. */
export function byLineName<Ride extends AlternativeRide>(rides: readonly Ride[]): Ride[] {
  return [...rides].sort((a, b) => lineName(a).localeCompare(lineName(b), undefined, { numeric: true }));
}

export const rideLineKey = (step: TransitStep): string => (step.liveRoute ? `${step.liveRoute.agencyId}:${step.liveRoute.routeId}` : `${step.agency.name}:${step.line.shortName ?? step.line.name}`);

/** The leg on another of its lines; the one it was on becomes one of the others. */
function onLine(step: TransitStep, lineKey: string): TransitStep {
  const taken = step.alternatives?.find((line) => rideLineKey(line) === lineKey);
  if (!taken || rideLineKey(step) === lineKey) return step;
  const { boardWalkSeconds, alternatives: _none, minimumTransferSeconds: _own, ...ride } = taken;
  const { alternatives = [], connection: _connection, ...left } = step;
  return {
    ...ride,
    ...(step.minimumTransferSeconds !== undefined ? { minimumTransferSeconds: step.minimumTransferSeconds } : {}),
    alternatives: [{ ...left, ...(boardWalkSeconds ? { boardWalkSeconds } : {}) }, ...alternatives.filter((line) => line !== taken)],
  };
}

/** Walks end (and start again) at the stops of the line taken, which can be a few steps from the planned line's. */
function walksToLines(steps: readonly TripStep[], before: readonly TripStep[]): TripStep[] {
  const moved = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => a.lat !== b.lat || a.lng !== b.lng;
  return steps.map((step, index) => {
    if (step.kind !== 'walk' || step.path.length < 2) return step;
    const next = steps[index + 1];
    const last = steps[index - 1];
    const nextBefore = before[index + 1];
    const lastBefore = before[index - 1];
    let walk = step;
    if (next?.kind === 'transit' && nextBefore?.kind === 'transit' && moved(next.from.location, nextBefore.from.location)) {
      walk = { ...walk, toName: next.from.name, path: [...walk.path.slice(0, -1), next.from.location] };
    }
    if (last?.kind === 'transit' && lastBefore?.kind === 'transit' && moved(last.to.location, lastBefore.to.location)) {
      walk = { ...walk, path: [last.to.location, ...walk.path.slice(1)] };
    }
    return walk;
  });
}

/** Departures within this of each other are the same one. */
const SAME_DEPARTURE_MS = 60_000;
/** The least time to change vehicles at the same stop, when a moved connection is re-picked. */
const TRANSFER_BUFFER_MS = 60_000;

const ms = (iso: string) => Date.parse(iso);

function plannedDeparture(step: TransitStep): TripDeparture {
  return { departs: step.from.time, arrives: step.to.time, ...(step.stops ? { stopTimes: step.stops.map((stop) => stop.time) } : {}), ...(step.runRef ? { runRef: step.runRef } : {}), ...(step.runSeed ? { runSeed: step.runSeed } : {}) };
}

type LineDeparture = TripDeparture & { lineKey: string; walkMs: number };

/** Every departure the leg could take on any of its lines, the planned ones included, in time order. */
function departuresOf(step: TransitStep): LineDeparture[] {
  const lines = rideLines(step);
  if (lines.length === 1) return lineDepartures(step).map((option) => ({ ...option, lineKey: rideLineKey(step), walkMs: 0 }));
  return lines.flatMap((line) => lineDepartures(line).map((option) => ({ ...option, lineKey: rideLineKey(line), walkMs: (line.boardWalkSeconds ?? 0) * 1000 })))
    .sort((a, b) => ms(a.departs) - ms(b.departs));
}

/** One line's departures, the planned one included, in time order. */
function lineDepartures(step: TransitStep): TripDeparture[] {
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
    ...(option.stops ? { stops: option.stops, stopCount: option.stops.length + 1 } : step.stops ? {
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
  const rides = itinerary.steps.map((step): TripStep => {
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
    const canTake = (option: LineDeparture, from: number) => ms(option.departs) >= from + option.walkMs;
    const picked = chosen === undefined ? undefined
      : options.find((option) => departureChoiceKey(option) === chosen && canTake(option, canMake)) ?? options.find((option) => option.departs === chosen && canTake(option, canMake));
    const ownDeparture: LineDeparture = { ...plannedDeparture(step), lineKey: rideLineKey(step), walkMs: 0 };
    let option = picked;
    if (!option && underWay && !shifted) option = ownDeparture;
    if (!option) {
      const planned = ownDeparture;
      // The first leg keeps its planned time unless the rider picks another, or can no longer walk
      // there in time: then it moves to the first departure they can still make, so the times and
      // "Leave within" follow the clock. A later leg after a moved one takes the first departure it
      // can make (with time to change when there's no walk), earlier or later than planned; after
      // unmoved legs, the plan's connection stands.
      // Of several lines, whichever's next departure gets there first.
      const firstMakeable = (from: number) => {
        const next = new Map<string, LineDeparture>();
        for (const candidate of options) if (!next.has(candidate.lineKey) && canTake(candidate, from)) next.set(candidate.lineKey, candidate);
        return [...next.values()].reduce<LineDeparture | undefined>((best, candidate) => (!best || ms(candidate.arrives) < ms(best.arrives) ? candidate : best), undefined);
      };
      option = previousArrival === null
        ? ms(planned.departs) >= canMake ? planned : firstMakeable(canMake) ?? planned
        : shifted
          ? firstMakeable(canMake + (walkMs > 0 ? 0 : TRANSFER_BUFFER_MS)) ?? firstMakeable(canMake) ?? planned
          : ms(planned.departs) >= canMake ? planned : firstMakeable(canMake) ?? planned;
    }
    const ride = onLine(step, option.lineKey);
    const kept = ride === step && option.departs === step.from.time && option.arrives === step.to.time
      && (!option.runRef || sameTripRunRef(option.runRef, step.runRef))
      && (!option.runSeed || (step.runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(step.runSeed)));
    // After a moved leg, the planned connection into this one no longer holds either way.
    const retimed = !kept ? retimeStep(ride, option) : shifted && step.connection ? withoutConnection(step) : step;
    if (!kept) shifted = true;
    previousArrival = ms(retimed.to.time);
    return retimed;
  });

  const steps = walksToLines(rides, itinerary.steps);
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
    if (underWay && index < underWay.lockedLegs) return [];
    const options = departuresOf(step);
    if (options.length < 2) return [];
    const selected = updated[index]!;
    const taken = ms(selected.from.time);
    const takenLine = rideLineKey(selected);
    return options.map(({ walkMs, ...option }) => ({
      ...option,
      selected: option.lineKey === takenLine && (selected.runSeed ? Boolean(option.runSeed && rideRunSeedKey(option.runSeed) === rideRunSeedKey(selected.runSeed))
        : selected.runRef ? sameTripRunRef(option.runRef, selected.runRef) : Math.abs(ms(option.departs) - taken) < SAME_DEPARTURE_MS),
      reachable: ms(option.departs) >= (earliest[index] ?? 0) + walkMs,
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
  // The one that gets there first (when a slower one leaves before it) and the taken one are always
  // among them, even when they're later than the first few.
  const first = options.some((option) => option.lineKey !== options[0]!.lineKey) ? firstToArrive(options) : undefined;
  const kept = [first, selected].filter((option): option is LegDepartureOption => option !== undefined);
  for (const option of kept) {
    if (shown.includes(option)) continue;
    const spare = shown.length < count ? -1 : shown.findLastIndex((other) => !kept.includes(other));
    shown.splice(spare < 0 ? shown.length : spare, spare < 0 ? 0 : 1, option);
  }
  return shown.sort((a, b) => options.indexOf(a) - options.indexOf(b));
}

/** Of the departures that can be made, the one that gets there first, when it isn't simply the next to leave. */
export function firstToArrive(options: readonly LegDepartureOption[]): LegDepartureOption | undefined {
  const makeable = options.filter((option) => option.reachable);
  const next = makeable[0];
  if (!next) return undefined;
  const first = makeable.reduce((best, option) => (ms(option.arrives) < ms(best.arrives) ? option : best));
  return first === next ? undefined : first;
}

const SAME_STOP_METERS = 100;
const samePlace = (a: { name: string; location: { lat: number; lng: number } }, b: { name: string; location: { lat: number; lng: number } }) => a.name === b.name || distanceMeters(a.location, b.location) <= SAME_STOP_METERS;

/** The stops in between that `line` makes and at least one of `others` doesn't, and the ones only it makes. */
export function stopsApart(line: TransitStep, others: readonly TransitStep[]): { name: string; index: number; only: boolean }[] {
  return (line.stops ?? []).flatMap((stop, index) => {
    const makers = others.filter((other) => [other.from, ...(other.stops ?? []), other.to].some((place) => samePlace(place, stop)));
    return makers.length === others.length ? [] : [{ name: stop.name, index, only: makers.length === 0 }];
  });
}
