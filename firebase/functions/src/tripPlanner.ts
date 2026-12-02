import { createHash } from 'crypto';
import { logger } from 'firebase-functions';

import { haversineMeters } from './geo';
import { AGENCY_CONFIGS, type AgencyId } from './gtfsAgencies';
import { gtfsServiceDaysFor } from './gtfsServiceTime';
import { agencySnapshotVersion, isAgencyAvailable, prepareAgencyStaticData, readRoutingTimetableFile } from './gtfsStaticData';
import { packedAgency, releasePackedAgency, type PackedAgency } from './plannerPack';
import {
  TRANSFER_DETOUR,
  TransitNetwork,
  WALK_METERS_PER_SECOND,
  type ServiceDay,
  type TransitMode,
} from './transitNetwork';
import { TransitRouter, type Journey, type RideLeg, type SearchOptions, type StopTime, type WalkLeg } from './transitRouter';
import {
  itineraryFare,
  simplifiedPath,
  type FareEstimator,
  type Itinerary,
  type LatLng,
  type PlanTripRequest,
  type TransitStep,
  type TripDeparture,
  type TripStep,
  type TripStop,
  type WalkStep,
} from './tripPlanning';
import { chooseCheapest, lirrZoneCuts, PREMIUM_SYSTEMS, premiumRoutes } from './cheapestTrips';
import { similarRides } from './similarRides';
import { legEntrances, type StationEntrance } from './stationEntrances';
import { stepFreeStops, type StepFreeLookup } from './accessibleStops';
import { liveTripRefs, type LiveTripRef } from './tripLive';
import type { TripRunRef } from './tripLiveTypes';
import { decodeRunTimetable, gtfsClock, rememberRunSchedule, resolveSelectedRun, scheduledRun, scheduleVersionForTimetable } from './tripRunSchedule';
import { recoveryNetwork, type RecoveryCoverage, type RecoveryNetwork } from './tripRecoveryNetwork';
import { hasWalkingData, walkingMeters, walkingPath } from './walkingGraph';
import { createWalkingTransfers, type TransferResolver, type TransferWalk } from './walkingTransfers';

/**
 * Pathly's own transit trip planner: itineraries between two points from the agencies' published
 * timetables (transitRouter.ts over transitNetwork.ts) and walks along OpenStreetMap's streets and paths
 * (walkingGraph.ts), in the same itinerary format the app has always read. No outside service is
 * asked anything, so planning costs nothing per request.
 */

/** Up to five changes; trips needing more are never what a rider wants. */
const MAX_ROUNDS = 6;
/**
 * How far ahead (or back, arriving by a time) a trip may end, from the requested time: long
 * enough for the next train on a line that runs a few times a day (the LIRR to Montauk).
 */
const HORIZON_SECONDS = 18 * 3600;
/** Walking to the first stop or from the last: first this far, then farther where few lines are near. */
const ACCESS_METERS = [1300, 2600] as const;
const LESS_WALKING_ACCESS_METERS = [700, 1300] as const;
/** Fewer different lines than this within the first radius means looking farther (the suburbs). */
const MIN_NEARBY_LINES = 4;
const MAX_ACCESS_STOPS = 450;
/** Itineraries offered at most, and how much later than the fastest one may arrive. */
const MAX_ITINERARIES = 7;
const MIN_SLACK_SECONDS = 20 * 60;
const SLACK_SHARE = 0.5;
/** Each extra ride must save at least this much over a trip with fewer, or it isn't offered. */
const SECONDS_PER_EXTRA_RIDE = 5 * 60;
/** ...unless it saves this much walking. */
const WALK_SAVED_FOR_EXTRA_RIDE_SECONDS = 5 * 60;
/** ...without taking this much longer. */
const MAX_SLOWER_FOR_WALK_SECONDS = 15 * 60;
/**
 * Alternatives: searches leaving out the best trip's main line, then that and the next best's,
 * and so on (other lines between the same places), and ones leaving out each of the fastest
 * trip's other lines in turn.
 */
const CUMULATIVE_BAN_SEARCHES = 4;
const SINGLE_BAN_SEARCHES = 4;
/** The same main line with other lines for the rest of the trip: how many times to look for another. */
const CONNECTION_SEARCHES = 4;
/** With fewer sets of lines than this to offer, look further, up to this many times... */
const ENOUGH_JOURNEYS = 6;
const MORE_SEARCHES = 2;
/** ...and fill in with trips on other lines that take an extra ride without saving time by it. */
const FILL_EXTRA_RIDES = 1;
/**
 * A trip on other lines is offered though a similar one beats it, when it's within this of it (a
 * share of a long trip, up to the most)...
 */
const ALTERNATIVE_SECONDS = 10 * 60;
const ALTERNATIVE_SHARE = 0.2;
const MAX_ALTERNATIVE_SECONDS = 25 * 60;
/** ...and walks no more than this much farther. */
const ALTERNATIVE_WALK_SECONDS = 8 * 60;
/** Riding this much of a line another trip rides, an extra line added to it is no different trip. */
const SAME_RIDE_SHARE = 0.6;
/** Departures offered of the very same lines, when other lines leave room. */
const MAX_SAME_LINES = 2;
/**
 * Looking for the lowest fare or the fewest transfers, a trip may take this much longer than the
 * fastest: two and a half times its length, at least and at most these.
 */
const WIDE_SHARE = 2.5;
const MIN_WIDE_SECONDS = 90 * 60;
const MAX_WIDE_SECONDS = 4 * 3600;
/** Passes and walk checks for those trips, on top of the fastest ones'. */
const WIDE_PASSES = 4;
const WIDE_WALK_CHECKS = 64;
/** Trips with fewer transfers than the fastest ones, for each number of them. */
const MAX_FEWER_TRANSFERS = 2;
/** Walking this much farther than the fastest trips saves nobody a transfer. */
const MAX_WALK_FOR_FEWER_SECONDS = 20 * 60;
/** Bound routing work, returning only journeys whose transfer walks have been validated. */
const MAX_WALK_CHECK_PASSES = 12;
const MAX_TRANSFER_WALK_CHECKS = 128;
/** Of them, how many to spend at once on likely journeys beyond the ones chosen so far. */
const AHEAD_WALK_CHECKS = 32;
/** Departures offered for a ride: a little before it to a few hours after. */
const OPTIONS_BEFORE_SECONDS = 20 * 60;
const OPTIONS_AFTER_SECONDS = 3 * 3600;
const MAX_OPTIONS = 12;
/** A line that goes the same way is offered when it leaves this near the ride's own departure. */
const ALTERNATIVE_BEFORE_SECONDS = 10 * 60;
const ALTERNATIVE_AFTER_SECONDS = 30 * 60;
const DEPARTURE_MATCH_SECONDS = 120;
/** Under this distance a walk between two stops isn't a step of its own (a change of platforms). */
const MIN_WALK_STEP_METERS = 30;

// ---------------------------------------------------------------------------------------------
// The network, built once per instance and again when any agency's timetable changes.

type LoadedNetwork = { key: string; retryAt?: number; network: TransitNetwork; router: TransitRouter; walks: Map<string, TransferWalk> };
const NETWORK_RETRY_MS = 5_000;
let loaded: LoadedNetwork | null = null;
let loading: Promise<LoadedNetwork | null> | null = null;

/** Unit-test dependency injection only: plan over these timetables instead of the agencies'. */
let networkOverride: TransitNetwork | null = null;
export function setTransitNetworkForTests(network: TransitNetwork | null): void {
  networkOverride = network;
  loaded = null;
}

async function buildNetwork(): Promise<LoadedNetwork | null> {
  const agencyIds = Object.keys(AGENCY_CONFIGS) as AgencyId[];
  const packed = new Map<AgencyId, PackedAgency>();
  const startedPreparing = Date.now();
  await Promise.all(agencyIds.map(async (agencyId) => {
    const entry = await packedAgency(agencyId).catch(() => null);
    if (entry) {
      packed.set(agencyId, entry);
      return;
    }
    await prepareAgencyStaticData(agencyId).catch(() => undefined);
    releasePackedAgency(agencyId);
  }));
  const available = agencyIds.filter((agencyId) => packed.has(agencyId) || isAgencyAvailable(agencyId));
  const key = available.map((agencyId) => `${agencyId}@${packed.get(agencyId)?.version ?? agencySnapshotVersion(agencyId) ?? 'bundled'}`).join(',');
  if (loaded?.key === key && (loaded.retryAt === undefined || Date.now() < loaded.retryAt)) return loaded;
  const started = Date.now();
  const previous = new Map(loaded?.network.parts.map((part) => [part.agencyId, part]) ?? []);
  const failed: AgencyId[] = [];
  const timetables = await Promise.all(available.map(async (agencyId) => {
    const entry = packed.get(agencyId);
    const version = entry?.version ?? agencySnapshotVersion(agencyId) ?? 'bundled';
    const lastGood = previous.get(agencyId);
    if (lastGood?.version === version) return { agencyId, version, timetable: lastGood.timetable };
    if (entry) {
      rememberRunSchedule(agencyId, entry.timetable, version);
      return { agencyId, version, timetable: entry.timetable };
    }
    try {
      const file = await readRoutingTimetableFile(agencyId);
      if (file) {
        const timetable = decodeRunTimetable(file);
        rememberRunSchedule(agencyId, timetable, version === 'bundled' ? null : version);
        return { agencyId, version, timetable };
      }
    } catch (error) {
      logger.warn('Could not read an agency routing timetable', {
        agencyId,
        event: 'trip_planner_timetable_failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    failed.push(agencyId);
    // A transient failure preparing a newer timetable must not erase a working agency. Its
    // retained version remains attached to the network; the requested version is retried soon.
    return lastGood ? { agencyId, version: lastGood.version, timetable: lastGood.timetable } : null;
  }));
  const usable = timetables.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (usable.length === 0) return null;
  const network = new TransitNetwork(usable);
  logger.info('Built the trip planning network', {
    event: 'trip_planner_network_built',
    agencies: usable.map((entry) => entry.agencyId),
    stops: network.stopCount,
    patterns: network.patternCount,
    trips: network.tripCount,
    complete: failed.length === 0,
    missingAgencies: failed,
    packed: packed.size,
    prepareMs: started - startedPreparing,
    ms: Date.now() - started,
  });
  return { key, ...(failed.length > 0 ? { retryAt: Date.now() + NETWORK_RETRY_MS } : {}), network, router: new TransitRouter(network, MAX_ROUNDS), walks: new Map() };
}

async function currentNetwork(): Promise<LoadedNetwork | null> {
  if (networkOverride) {
    if (loaded?.network !== networkOverride) loaded = { key: 'test', network: networkOverride, router: new TransitRouter(networkOverride, MAX_ROUNDS), walks: new Map() };
    return loaded;
  }
  loading ??= buildNetwork().finally(() => {
    loading = null;
  });
  const result = await loading;
  if (result) loaded = result;
  return result;
}

/** Loads every timetable and builds the network, so this instance's first plan doesn't wait for it. */
export async function warmTripPlanner({ origin, rehearse = false }: { origin?: LatLng; rehearse?: boolean } = {}, nowMs = Date.now()): Promise<void> {
  const current = await currentNetwork();
  if (!current) return;
  if (rehearse && !rehearsed) {
    rehearsed = true;
    for (const [from, to] of REHEARSALS) {
      const request: PlanTripRequest = { origin: { label: 'a', ...from }, destination: { label: 'b', ...to }, time: { mode: 'now' }, preference: 'fastest', modes: ['subway', 'bus', 'rail'] };
      await planTransitTrip({ request, origin: from, destination: to, nowMs }).catch(() => undefined);
    }
  }
  // The streets and stops around the rider, where the trip they're about to ask for starts.
  if (origin) walkableStops(current.network, origin, false);
}
/**
 * Trips planned for nobody as a server starts: the first plans on one run several times slower,
 * until its code is compiled and the city's streets are read.
 */
const REHEARSALS: readonly (readonly [LatLng, LatLng])[] = [
  [{ lat: 40.7003, lng: -73.8077 }, { lat: 40.7506, lng: -73.9935 }],
  [{ lat: 40.8116, lng: -73.9465 }, { lat: 40.6843, lng: -73.9777 }],
];
let rehearsed = false;

// ---------------------------------------------------------------------------------------------
// Service days: the planner's clock is seconds after the base day's GTFS midnight in New York.

/** Yesterday (its trips running past midnight), the day of `ms`, and tomorrow, around `ms`'s day. */
export function serviceDaysAround(ms: number): { baseStartMs: number; days: ServiceDay[] } {
  const dates = gtfsServiceDaysFor(ms, [-1, 0, 1]);
  const baseStartMs = dates[1]!.startMs;
  return {
    baseStartMs,
    days: dates.map((day) => ({ date: Number(day.dateKey), dayOfWeek: day.dayOfWeek, offset: Math.round((day.startMs - baseStartMs) / 1000) })),
  };
}

// ---------------------------------------------------------------------------------------------
// Planning

type PlanContext = {
  network: TransitNetwork;
  router: TransitRouter;
  walks: LoadedNetwork['walks'];
  transfers: TransferResolver;
  days: ServiceDay[];
  active: Uint8Array[];
  baseStartMs: number;
  origin: LatLng;
  destination: LatLng;
  modes: Set<TransitMode>;
  access: (StopTime & { meters: number })[];
  egress: (StopTime & { meters: number })[];
  arriveBy: boolean;
  /** Seconds after the base day's midnight: leaving at, or arriving by. */
  time: number;
  bannedRuns?: ReadonlySet<string>;
  /** Vehicles ridden at most (one more than the rider's limit on transfers). */
  maxRounds: number;
  /** Lines to plan around (suspended or delayed, or express buses turned off). */
  avoidedRoutes?: ReadonlySet<number>;
  /** Stops not boarded or left a vehicle at: without step-free access, when that's what was asked for. */
  avoidedStops?: ReadonlySet<number>;
  firstRoutes?: ReadonlySet<number>;
  incomingRide?: SearchOptions['incomingRide'];
  incomingDate?: number;
  baseline?: PlanContext;
  recovery?: RecoveryNetwork;
  /** How late (arriving by a time, how early) a stop is still useful, for trips up to `limit`. */
  bounds?: { network: TransitNetwork; limit: number; stops: Int32Array };
  /** Searches already made, by what was asked (see remembered). */
  searches: Map<string, Journey[]>;
  /** How planning went, for its log. */
  work: { searches: number; reused: number; searchMs: number };
};

const walkSecondsFor = (network: TransitNetwork, stop: number, meters: number) => (
  Math.round(meters / WALK_METERS_PER_SECOND) + network.accessSeconds(stop)
);

/** The stops a rider can walk to from a point within `maxMeters` along the streets, and how long each walk takes. */
function stopsWithinWalk(network: TransitNetwork, point: LatLng, maxMeters: number): (StopTime & { meters: number })[] {
  const candidates = network.stopsNear(point.lat, point.lng, maxMeters).slice(0, MAX_ACCESS_STOPS);
  const graph = hasWalkingData();
  const found: (StopTime & { meters: number })[] = [];
  for (const { stop, meters: straight } of candidates) {
    const meters = graph ? walkingMeters(point.lat, point.lng, network.stopLat[stop]!, network.stopLon[stop]!, maxMeters) : straight * TRANSFER_DETOUR;
    if (meters === null || meters > maxMeters) continue;
    found.push({ stop, seconds: walkSecondsFor(network, stop, meters), meters });
  }
  // A point the street graph can't reach (off its edge) still walks to the stops beside it.
  if (graph && found.length === 0) {
    for (const { stop, meters: straight } of candidates) {
      const meters = straight * TRANSFER_DETOUR;
      if (meters <= maxMeters) found.push({ stop, seconds: walkSecondsFor(network, stop, meters), meters });
    }
  }
  return found;
}

function linesAt(network: TransitNetwork, stops: readonly StopTime[]): number {
  const routes = new Set<number>();
  for (const { stop } of stops) {
    for (let slot = network.stopPatternStart[stop]!; slot < network.stopPatternStart[stop + 1]!; slot += 1) {
      routes.add(network.patternRoute[network.stopPatternPattern[slot]!]!);
    }
  }
  return routes.size;
}

function walkableStops(network: TransitNetwork, point: LatLng, lessWalking: boolean, everywhere = false): (StopTime & { meters: number })[] {
  const [near, far] = lessWalking ? LESS_WALKING_ACCESS_METERS : ACCESS_METERS;
  if (everywhere) return stopsWithinWalk(network, point, far);
  const nearby = stopsWithinWalk(network, point, near);
  return linesAt(network, nearby) >= MIN_NEARBY_LINES ? nearby : stopsWithinWalk(network, point, far);
}

/** An incoming ride starts at its alighting stop, so initial access is a transfer walk too. */
function incomingAccess(network: TransitNetwork, transfers: TransferResolver, stop: number): PlanContext['access'] {
  return transfers.resolve(stop, 'forward').map((edge) => ({
    ...edge,
    meters: haversineMeters(network.stopLat[stop]!, network.stopLon[stop]!, network.stopLat[edge.stop]!, network.stopLon[edge.stop]!),
  }));
}

function searchOptions(context: PlanContext, extra: Partial<SearchOptions> = {}): SearchOptions {
  return { days: context.days, maxRounds: context.maxRounds, modes: context.modes, horizonSeconds: HORIZON_SECONDS, transfers: context.transfers.resolve, ...(context.bannedRuns ? { bannedRuns: context.bannedRuns } : {}), ...(context.firstRoutes ? { firstRoutes: context.firstRoutes } : {}), ...(context.incomingRide ? { incomingRide: context.incomingRide } : {}), ...extra,
    ...(context.avoidedRoutes ? { bannedRoutes: new Set([...context.avoidedRoutes, ...(extra.bannedRoutes ?? [])]) } : {}),
    ...(context.avoidedStops ? { bannedStops: extra.bannedStops ? new Set([...context.avoidedStops, ...extra.bannedStops]) : context.avoidedStops } : {}) };
}

function search(context: PlanContext, time: number, extra: Partial<SearchOptions> = {}): Journey[] {
  if (context.incomingRide) context.access = incomingAccess(context.network, context.transfers, context.incomingRide.stop);
  const options = searchOptions(context, extra);
  const journeys = remembered(context, context.arriveBy ? 'backward' : 'forward', time, options);
  return journeys.map((journey) => boardWhereClosest(context, journey));
}

/**
 * A search's journeys. Walks between stops are estimated at their shortest, then measured, and
 * everything is searched again; a search whose journeys use no walk that came out longer would only
 * find them again, so its last answer is used.
 */
function remembered(context: PlanContext, direction: 'forward' | 'backward', time: number, options: SearchOptions): Journey[] {
  const run = () => {
    const started = performance.now();
    const journeys = context.router[direction](time, context.access, context.egress, options, context.active);
    context.work.searches += 1;
    context.work.searchMs += performance.now() - started;
    return journeys;
  };
  if (context.incomingRide || context.firstRoutes) return run();
  const key = [direction, time, options.everyLine ?? false, options.bounds ? context.bounds!.limit : '', options.maxRounds, options.horizonSeconds,
    [...(options.bannedRoutes ?? [])].sort((a, b) => a - b), [...(options.bannedStops ?? [])].join()].join('|');
  const known = context.searches.get(key);
  if (known?.every((journey) => context.transfers.stillHolds(journey))) {
    context.work.reused += 1;
    return known;
  }
  const journeys = run();
  context.searches.set(key, journeys);
  return journeys;
}

const rides = (journey: Journey) => journey.legs.filter((leg): leg is RideLeg => leg.kind === 'ride');

function bestOf(journeys: readonly Journey[], arriveBy: boolean): Journey | undefined {
  if (journeys.length === 0) return undefined;
  return arriveBy
    ? journeys.reduce((a, b) => (b.departs > a.departs || (b.departs === a.departs && b.rides < a.rides) ? b : a))
    : journeys.reduce((a, b) => (b.arrives < a.arrives || (b.arrives === a.arrives && b.rides < a.rides) ? b : a));
}

/** The line a journey spends longest on. */
function mainRoute(network: TransitNetwork, journey: Journey): number {
  const longest = rides(journey).reduce((a, b) => (b.arrives - b.departs > a.arrives - a.departs ? b : a));
  return network.patternRoute[longest.pattern]!;
}

/**
 * The latest arrival worth offering (arriving by a time, the earliest departure), given the best one:
 * a trip's length longer than it, at least MIN_SLACK_SECONDS.
 */
function slackLimit(best: number, time: number, arriveBy: boolean): number {
  const slack = Math.max(MIN_SLACK_SECONDS, SLACK_SHARE * Math.abs(best - time));
  return Math.round(arriveBy ? best - slack : best + slack);
}

const alternativeWindow = (trip: Journey) => Math.round(Math.min(MAX_ALTERNATIVE_SECONDS, Math.max(ALTERNATIVE_SECONDS, ALTERNATIVE_SHARE * (trip.arrives - trip.departs))));

/**
 * The fastest search; then, among trips up to the latest arrival worth offering, every line worth
 * ending on; the next departure (or, arriving by a time, the one before); the other lines between
 * the same places (leaving out the best trip's main line, then the next best's too, and so on);
 * trips around each of the fastest trip's other lines; and the same main line with other lines
 * before and after it.
 */
function runSearches(context: PlanContext): Journey[] {
  const { network, arriveBy } = context;
  const found = search(context, context.time);
  const best = bestOf(found, arriveBy);
  if (!best) return found;
  const all = [...found];

  // A search the other way first says which stops can be on the way at all, so each of the rest
  // looks at those few alone.
  const limit = slackLimit(arriveBy ? best.departs : best.arrives, context.time, arriveBy);
  if (!context.bounds || context.bounds.network !== network || (arriveBy ? limit < context.bounds.limit : limit > context.bounds.limit)) {
    const options = searchOptions(context);
    context.bounds = { network, limit, stops: arriveBy
      ? context.router.earliestAt(limit, context.time, context.access, context.egress, options, context.active)
      : context.router.latestAt(context.time, limit, context.access, context.egress, options, context.active) };
  }
  const bounds = context.bounds.stops;
  const maxRounds = Math.min(context.maxRounds, Math.max(...found.map((journey) => journey.rides)) + 1);
  const explore = (time: number, banned?: ReadonlySet<number>): Journey[] => {
    const horizonSeconds = Math.abs(limit - time);
    if (arriveBy ? time <= limit : time >= limit) return [];
    const journeys = search(context, time, { everyLine: true, bounds, maxRounds, horizonSeconds, ...(banned ? { bannedRoutes: banned } : {}) });
    all.push(...journeys);
    return journeys;
  };
  explore(context.time);
  explore(arriveBy ? best.arrives - 60 : best.departs + 60);

  const banned = new Set<number>();
  let latest: Journey | undefined = best;
  for (let index = 0; index < CUMULATIVE_BAN_SEARCHES && latest; index += 1) {
    banned.add(mainRoute(network, latest));
    latest = bestOf(explore(context.time, new Set(banned)), arriveBy);
  }

  let singles = 0;
  for (const ride of rides(best)) {
    const route = network.patternRoute[ride.pattern]!;
    if (banned.has(route) || singles >= SINGLE_BAN_SEARCHES) continue;
    singles += 1;
    explore(context.time, new Set([route]));
  }

  const main = mainRoute(network, best);
  const connecting = new Set<number>();
  let varied: Journey | undefined = best;
  for (let index = 0; index < CONNECTION_SEARCHES && varied; index += 1) {
    const others: RideLeg[] = rides(varied).filter((ride) => network.patternRoute[ride.pattern] !== main);
    if (others.length === 0) break;
    const longest = others.reduce((a, b) => (b.arrives - b.departs > a.arrives - a.departs ? b : a));
    connecting.add(network.patternRoute[longest.pattern]!);
    varied = bestOf(explore(context.time, new Set(connecting)).filter((journey) => mainRoute(network, journey) === main), arriveBy);
  }

  // Few are worth offering (a quick trip with an extra ride can hide the simple ones): look a little
  // later, and around the lines offered.
  const linesOf = lineKeyOf(network);
  const enough = (offered: readonly Journey[]) => offered.length === 0 || new Set(offered.map(linesOf)).size >= ENOUGH_JOURNEYS;
  // Every line worth starting on: a search from the other end.
  if (!context.incomingRide && !context.firstRoutes && !enough(chooseJourneys(all, arriveBy, context.time, linesOf))) {
    const window = alternativeWindow(best);
    const from = arriveBy ? best.departs - window : best.arrives + window;
    const options = searchOptions(context, { everyLine: true, maxRounds, horizonSeconds: Math.abs(from - context.time) });
    const journeys = remembered(context, arriveBy ? 'forward' : 'backward', from, options);
    all.push(...journeys.filter((journey) => (arriveBy ? journey.arrives <= context.time : journey.departs >= context.time))
      .map((journey) => boardWhereClosest(context, journey)));
  }
  for (let index = 0; index < MORE_SEARCHES; index += 1) {
    const offered = chooseJourneys(all, arriveBy, context.time, linesOf);
    if (enough(offered)) break;
    explore(arriveBy ? Math.min(...offered.map((journey) => journey.arrives)) - 60 : Math.max(...offered.map((journey) => journey.departs)) + 60);
    explore(context.time, new Set(offered.map((journey) => mainRoute(network, journey))));
  }
  return all;
}

/**
 * Boards the first vehicle where the rider can leave latest for it. The search boards a trip at
 * the first stop on its way that the rider can reach in time, which can be a long walk upstream
 * of a stop the same vehicle calls at a minute later, a short walk away.
 */
function boardWhereClosest(context: PlanContext, journey: Journey): Journey {
  const { network } = context;
  const first = journey.legs.findIndex((leg) => leg.kind === 'ride');
  const ride = journey.legs[first] as RideLeg;
  const walk = journey.legs[first - 1];
  if (!walk || walk.kind !== 'walk' || walk.from !== null) return journey;
  const accessSeconds = new Map<number, number>();
  for (const { stop, seconds } of context.access) accessSeconds.set(stop, Math.min(seconds, accessSeconds.get(stop) ?? Infinity));
  const offset = context.days[ride.day]!.offset;
  const base = network.patternStopStart[ride.pattern]!;
  let best = { position: ride.boardPosition, leaves: ride.departs - walk.seconds, walk: walk.seconds };
  for (let position = ride.boardPosition + 1; position < ride.alightPosition; position += 1) {
    const stop = network.patternStops[base + position]!;
    const seconds = accessSeconds.get(stop);
    if (seconds === undefined || context.avoidedStops?.has(stop) || !network.canBoard(ride.pattern, position)) continue;
    const leaves = network.departure(ride.trip, position) + offset - seconds;
    if (!context.arriveBy && leaves < context.time) continue;
    if (leaves > best.leaves || (leaves === best.leaves && seconds < best.walk)) best = { position, leaves, walk: seconds };
  }
  if (best.position === ride.boardPosition) return journey;
  const stop = network.patternStops[base + best.position]!;
  const legs = [...journey.legs];
  legs[first] = { ...ride, boardPosition: best.position, boardStop: stop, departs: network.departure(ride.trip, best.position) + offset };
  legs[first - 1] = { ...walk, to: stop, seconds: best.walk };
  return { ...journey, legs, departs: best.leaves };
}

const walkKey = (from: number, to: number) => `${from}>${to}`;

/** The initial recovery walk is encoded as access, but has the same transfer policy. */
function transferJourney(context: PlanContext, journey: Journey): Journey {
  const first = journey.legs[0];
  if (!context.incomingRide || first?.kind !== 'walk' || first.from !== null || first.to === null
    || first.to === context.incomingRide.stop) return journey;
  return { ...journey, legs: [{ ...first, from: context.incomingRide.stop }, ...journey.legs.slice(1)] };
}

const walkingSecondsOf = (journey: Journey) => journey.legs.reduce((sum, leg) => sum + (leg.kind === 'walk' ? leg.seconds : 0), 0);
const journeyKey = (journey: Journey) => rides(journey).map((ride) => `${ride.trip}:${ride.day}:${ride.boardStop}:${ride.alightStop}`).join('>');

/** Whether `a` is `b`'s lines with more added: it rides most of each, so it's no different choice. */
function extendsTrip(a: Journey, b: Journey, linesOf: (journey: Journey) => string): boolean {
  const [lines, ridden] = [linesOf(a).split('>'), rides(a)];
  if (new Set(lines).size < lines.length) return true;
  const other = rides(b);
  let from = 0;
  return linesOf(b).split('>').every((line, index) => {
    const at = lines.indexOf(line, from);
    if (at < 0) return false;
    from = at + 1;
    return ridden[at]!.arrives - ridden[at]!.departs >= SAME_RIDE_SHARE * (other[index]!.arrives - other[index]!.departs);
  });
}

/**
 * Distinct journeys worth offering: none clearly worse than another, none far slower than the best,
 * in arrival order. With `linesOf`, one on other lines is kept though a similar one is a little
 * better, so the rider can choose between lines, and different lines come before other departures
 * of the same ones.
 */
export function chooseJourneys(journeys: readonly Journey[], arriveBy: boolean, time: number, linesOf?: (journey: Journey) => string): Journey[] {
  const unique = new Map<string, Journey>();
  const walked = new Map<Journey, number>();
  for (const journey of journeys) {
    const key = journeyKey(journey);
    const known = unique.get(key);
    walked.set(journey, walkingSecondsOf(journey));
    if (!known || walked.get(journey)! < walked.get(known)!) unique.set(key, journey);
  }
  const list = [...unique.values()];
  if (list.length === 0) return [];
  const walk = (journey: Journey) => walked.get(journey)!;
  const lines = new Map(linesOf ? list.map((journey) => [journey, linesOf(journey)]) : []);
  const differentLines = (a: Journey, b: Journey) => lines.get(a) !== lines.get(b);
  const near = (a: Journey, b: Journey) => {
    const window = alternativeWindow(b);
    return a.arrives - b.arrives <= window && b.departs - a.departs <= window && walk(a) - walk(b) <= ALTERNATIVE_WALK_SECONDS;
  };
  const alternative = (a: Journey, b: Journey) => differentLines(a, b) && a.rides <= b.rides && near(a, b);
  const beats = (b: Journey, a: Journey) => b.arrives <= a.arrives && b.departs >= a.departs && b.rides <= a.rides && walk(b) <= walk(a)
    && (b.arrives < a.arrives || b.departs > a.departs || b.rides < a.rides || walk(b) < walk(a));
  const dominated = (a: Journey, b: Journey) => beats(b, a) && !alternative(a, b);
  // An extra ride is worth offering only for real time (or walking) saved.
  const pointless = (a: Journey, b: Journey) => {
    if (b.rides >= a.rides) return false;
    const allowance = (a.rides - b.rides) * SECONDS_PER_EXTRA_RIDE;
    const timeSaved = arriveBy ? a.departs - b.departs : b.arrives - a.arrives;
    return timeSaved < allowance && (walk(a) > walk(b) - WALK_SAVED_FOR_EXTRA_RIDE_SECONDS || timeSaved < -MAX_SLOWER_FOR_WALK_SECONDS);
  };
  const order = (a: Journey, b: Journey) => (arriveBy ? b.departs - a.departs || a.arrives - b.arrives : a.arrives - b.arrives || b.departs - a.departs);
  let kept = list.filter((journey) => !list.some((other) => other !== journey && (dominated(journey, other) || pointless(journey, other))));
  const best = arriveBy ? Math.max(...kept.map((journey) => journey.departs)) : Math.min(...kept.map((journey) => journey.arrives));
  const limit = slackLimit(best, time, arriveBy);
  const inTime = (journey: Journey) => (arriveBy ? journey.departs >= limit : journey.arrives <= limit);
  kept = kept.filter(inTime).sort(order);
  if (!linesOf) return kept.slice(0, MAX_ITINERARIES);

  // The best departure of each set of lines, then other departures of them while there's room.
  const firstOf = new Map<string, Journey>();
  const later: Journey[] = [];
  const shown = new Map<string, number>();
  for (const journey of kept) {
    const key = lines.get(journey)!;
    shown.set(key, (shown.get(key) ?? 0) + 1);
    if (!firstOf.has(key)) firstOf.set(key, journey);
    else if (shown.get(key)! <= MAX_SAME_LINES) later.push(journey);
  }
  const chosen = [...firstOf.values()].slice(0, MAX_ITINERARIES);
  if (chosen.length < ENOUGH_JOURNEYS) {
    const fewest = Math.min(...chosen.map((journey) => journey.rides));
    const extra = list.filter((journey) => !firstOf.has(lines.get(journey)!) && inTime(journey) && journey.rides <= fewest + FILL_EXTRA_RIDES
      && near(journey, chosen[0]!) && !list.some((other) => other !== journey && beats(other, journey) && !differentLines(journey, other))).sort(order);
    for (const journey of extra) {
      if (chosen.length >= ENOUGH_JOURNEYS) break;
      if (chosen.some((other) => lines.get(other) === lines.get(journey) || extendsTrip(journey, other, linesOf))) continue;
      chosen.push(journey);
    }
  }
  for (const journey of later) if (chosen.length < ENOUGH_JOURNEYS) chosen.push(journey);
  return chosen.sort(order);
}

/** A journey's lines, where ones that go the same way (similarRides) count as one: they're offered together. */
const lineKeyOf = (network: TransitNetwork) => (journey: Journey) => rides(journey).map((ride) => [...new Set([
  network.patternRoute[ride.pattern]!,
  ...similarRides(network, ride.pattern, ride.boardPosition, ride.alightPosition).map((similar) => similar.route),
])].sort((a, b) => a - b).join('/')).join('>');

// ---------------------------------------------------------------------------------------------
// The lowest fare and the fewest transfers, looked for rather than sorted to the top

let stepFreeLookup: StepFreeLookup = stepFreeStops;
/** Unit-test dependency injection only: which stops are step-free. */
export function setStepFreeLookupForTests(lookup: StepFreeLookup | null): void {
  stepFreeLookup = lookup ?? stepFreeStops;
}

/** The network's stops without step-free access, as far as their agencies say. */
async function notStepFree(network: TransitNetwork): Promise<ReadonlySet<number>> {
  const avoided = new Set<number>();
  await Promise.all(network.parts.map(async (part) => {
    const stepFree = await stepFreeLookup(part.agencyId);
    if (!stepFree) return;
    part.timetable.stopIds.forEach((stopId, index) => {
      if (!stepFree.has(stopId)) avoided.add(part.stopOffset + index);
    });
  }));
  return avoided;
}

/** Stops walked to in at most this many minutes; all of them when none are that near. */
function withinMinutes(stops: PlanContext['access'], minutes: number | undefined): PlanContext['access'] {
  if (minutes === undefined) return stops;
  const near = stops.filter((stop) => stop.seconds <= minutes * 60);
  return near.length > 0 ? near : stops;
}

/** The latest arrival (arriving by a time, the earliest departure) worth looking at for a trip that isn't chosen by time. */
function wideLimit(context: PlanContext, fastest: readonly Journey[]): number {
  const best = bestOf(fastest, context.arriveBy)!;
  const edge = context.arriveBy ? best.departs : best.arrives;
  const longer = Math.round(Math.min(MAX_WIDE_SECONDS, Math.max(MIN_WIDE_SECONDS, WIDE_SHARE * Math.abs(edge - context.time))));
  return context.arriveBy ? edge - longer : edge + longer;
}

/** Journeys `choose` picks from what `look` finds and the ones already found, once their walks are measured. */
function settledJourneys(context: PlanContext, known: readonly Journey[], look: () => Journey[], choose: (journeys: readonly Journey[]) => Journey[]): Journey[] {
  const settled: Journey[] = [...known];
  let checks = 0;
  for (let pass = 0; pass < WIDE_PASSES; pass += 1) {
    const chosen = choose([...known, ...look()]);
    const validation = context.transfers.validate(chosen, WIDE_WALK_CHECKS - checks);
    checks += validation.checks;
    settled.push(...chosen.filter((journey) => context.transfers.isValidated(journey)));
    if (!validation.changed) break;
  }
  return choose(settled);
}

/** A journey's fare in cents from its rides alone; null when the published fares don't cover it. */
function journeyCents(context: PlanContext, journey: Journey, estimateFare: FareEstimator): number | null {
  const { network } = context;
  const iso = (seconds: number) => new Date(context.baseStartMs + seconds * 1000).toISOString();
  const steps = rides(journey).map((ride): TransitStep => {
    const route = network.routes[network.patternRoute[ride.pattern]!]!;
    return {
      kind: 'transit',
      mode: route.mode,
      agency: { name: route.agencyName },
      line: { name: route.longName || route.shortName || route.routeId, ...(route.shortName ? { shortName: route.shortName } : {}) },
      from: { name: network.stopName(ride.boardStop), location: stopPoint(network, ride.boardStop), time: iso(ride.departs) },
      to: { name: network.stopName(ride.alightStop), location: stopPoint(network, ride.alightStop), time: iso(ride.arrives) },
      stopCount: ride.alightPosition - ride.boardPosition,
      durationSeconds: ride.arrives - ride.departs,
      path: [],
    };
  });
  return estimateFare(steps, iso(journey.departs))?.cents ?? null;
}

/**
 * Trips by fare, cheapest first (cheapestTrips.ts): the fastest ones, and others found without the
 * systems that charge their own fare, with only one of them, and over fewer LIRR zones, though
 * they take longer.
 */
function cheapestJourneys(context: PlanContext, fastest: readonly Journey[], estimateFare: FareEstimator, alone = false): Journey[] {
  const { network, arriveBy } = context;
  const limit = wideLimit(context, fastest);
  const horizonSeconds = Math.abs(limit - context.time);
  const premium = premiumRoutes(network);
  const without = (kept?: keyof typeof premium) => new Set(PREMIUM_SYSTEMS.flatMap((system) => (system === kept ? [] : premium[system])));
  const look = (): Journey[] => {
    const find = (extra: Partial<SearchOptions>) => search(context, context.time, { horizonSeconds, ...extra });
    const found = find({ bannedRoutes: without(), everyLine: true });
    for (const system of PREMIUM_SYSTEMS) {
      if (premium[system].length > 0) found.push(...find({ bannedRoutes: without(system) }));
    }
    const ridesLirr = [...fastest, ...found].some((journey) => rides(journey).some((ride) => network.agencyOfStop(ride.boardStop) === 'lirr'));
    if (ridesLirr) for (const bannedStops of lirrZoneCuts(network)) found.push(...find({ bannedRoutes: without('lirr'), bannedStops }));
    return found;
  };
  const cents = new Map<string, number | null>();
  const centsOf = (journey: Journey) => {
    const key = journeyKey(journey);
    if (!cents.has(key)) cents.set(key, journeyCents(context, journey, estimateFare));
    return cents.get(key)!;
  };
  const linesOf = lineKeyOf(network);
  const cheapest = settledJourneys(context, fastest, look, (journeys) => (
    chooseCheapest(journeys, arriveBy, centsOf, (sameFare) => chooseJourneys(sameFare, arriveBy, context.time, linesOf), MAX_ITINERARIES)));
  if (alone) return cheapest;
  // Room left goes to the rest of the fastest trips, for what the extra fare buys.
  const keys = new Set(cheapest.map(journeyKey));
  return [...cheapest, ...fastest.filter((journey) => !keys.has(journeyKey(journey)))].slice(0, MAX_ITINERARIES);
}

/*
 * Best: each trip scored in minutes, its time plus what its transfers, walking and fare are worth.
 * The app ranks with the same weights (mobile/src/data/tripPlanning.ts bestScore), adding the
 * rider's own (modes preferred or avoided, tight connections, late at night).
 */
export const BEST_WEIGHTS = {
  /** Each transfer, and more for each past the second: five changes is never the best way. */
  transferMinutes: 7,
  extraTransferMinutes: 8,
  walkWeight: 0.5,
  /** A dollar saved is worth about three minutes (LIRR to the subway at Jamaica over a pricier ticket into the city). */
  minutesPerDollar: 3,
} as const;

export function bestMinutes(minutes: number, transfers: number, walkingMinutes: number, cents: number | null): number {
  const w = BEST_WEIGHTS;
  return minutes + transfers * w.transferMinutes + Math.max(0, transfers - 2) * w.extraTransferMinutes + walkingMinutes * w.walkWeight + ((cents ?? 0) / 100) * w.minutesPerDollar;
}

/** Trips for Best: the fastest, those with fewer transfers and the cheapest, together, best first. */
function bestJourneys(context: PlanContext, fastest: readonly Journey[], estimateFare: FareEstimator): Journey[] {
  const pool = new Map<string, Journey>();
  for (const journey of [...fastest, ...fewestTransferJourneys(context, fastest), ...cheapestJourneys(context, fastest, estimateFare, true)]) pool.set(journeyKey(journey), journey);
  const score = new Map([...pool.values()].map((journey) => [journey, bestMinutes(
    Math.abs(journey.arrives - journey.departs) / 60, journey.rides - 1, walkingSecondsOf(journey) / 60, journeyCents(context, journey, estimateFare),
  )]));
  const ranked = [...pool.values()].sort((a, b) => score.get(a)! - score.get(b)!);
  // Not ones far worse than the best: a three-hour bus ride that saves a few dollars only fills the list.
  const best = score.get(ranked[0]!) ?? 0;
  return ranked.filter((journey) => score.get(journey)! <= best + BEST_SLACK_MINUTES).slice(0, MAX_BEST_ITINERARIES);
}

/** How much worse (in Best's minutes) than the best trip one can be and still be offered. */
const BEST_SLACK_MINUTES = 60;

/** Best keeps a few more, so the app's own weights (modes preferred or avoided) still have a choice. */
const MAX_BEST_ITINERARIES = 8;

/** The fastest trips, led by ones with fewer transfers than any of them, though they take longer or walk farther. */
function fewestTransferJourneys(context: PlanContext, fastest: readonly Journey[]): Journey[] {
  const { network, arriveBy } = context;
  const fewest = Math.min(...fastest.map((journey) => journey.rides));
  if (fewest <= 1) return [...fastest];
  const walked = Math.min(...fastest.map(walkingSecondsOf));
  const horizonSeconds = Math.abs(wideLimit(context, fastest) - context.time);
  const linesOf = lineKeyOf(network);
  const fewer = settledJourneys(
    context,
    [],
    () => search(context, context.time, { horizonSeconds, maxRounds: fewest - 1, everyLine: true }),
    (journeys) => Array.from({ length: fewest - 1 }, (_, index) => index + 1).flatMap((count) => (
      chooseJourneys(journeys.filter((journey) => journey.rides === count && walkingSecondsOf(journey) <= walked + MAX_WALK_FOR_FEWER_SECONDS), arriveBy, context.time, linesOf).slice(0, MAX_FEWER_TRANSFERS))),
  );
  return [...fewer, ...fastest].slice(0, MAX_ITINERARIES);
}

// ---------------------------------------------------------------------------------------------
// Itineraries

function stopPoint(network: TransitNetwork, stop: number): LatLng {
  return { lat: network.stopLat[stop]!, lng: network.stopLon[stop]! };
}

function walkStep(context: PlanContext, leg: WalkLeg, toName: string): WalkStep | null {
  const { network } = context;
  const from = leg.from === null ? context.origin : stopPoint(network, leg.from);
  const to = leg.to === null ? context.destination : stopPoint(network, leg.to);
  let meters: number | null = null;
  let path: LatLng[] | null = null;
  const fromStop = leg.from ?? (context.incomingRide && leg.to !== null ? context.incomingRide.stop : null);
  if (fromStop !== null && leg.to !== null) {
    const known = context.walks.get(walkKey(fromStop, leg.to));
    if (known?.kind === 'measured') ({ meters, path } = known);
  }
  if (path === null && hasWalkingData()) {
    const walk = walkingPath(from.lat, from.lng, to.lat, to.lng, Math.max(3000, haversineMeters(from.lat, from.lng, to.lat, to.lng) * 4));
    if (walk) {
      meters = walk.meters;
      path = walk.path.map((point) => ({ lat: point.lat, lng: point.lon }));
    }
  }
  if (path === null || meters === null) {
    meters = haversineMeters(from.lat, from.lng, to.lat, to.lng) * TRANSFER_DETOUR;
    path = [from, to];
  }
  // A change of platforms in one station isn't a walk of its own.
  if (leg.from !== null && leg.to !== null && meters < MIN_WALK_STEP_METERS) return null;
  return { kind: 'walk', durationSeconds: Math.round(leg.seconds), distanceMeters: Math.round(meters), toName, path: simplifiedPath(path) };
}

/** Every pattern of each route, for a ride's other departures. */
const routePatternsCache = new WeakMap<TransitNetwork, number[][]>();
function patternsOfRoute(network: TransitNetwork, route: number): number[] {
  let index = routePatternsCache.get(network);
  if (!index) {
    index = network.routes.map(() => []);
    for (let pattern = 0; pattern < network.patternCount; pattern += 1) index[network.patternRoute[pattern]!]!.push(pattern);
    routePatternsCache.set(network, index);
  }
  return index[route]!;
}

function runReference(context: PlanContext, trip: number, pattern: number, day: number, board: number, alight: number): TripRunRef {
  const { network } = context;
  const base = network.patternStopStart[pattern]!;
  const boardStop = network.patternStops[base + board]!;
  const alightStop = network.patternStops[base + alight]!;
  const part = network.parts[network.stopPart[boardStop]!]!;
  const occurrence = (stop: number, position: number) => {
    let count = 0;
    for (let index = 0; index < position; index += 1) if (network.patternStops[base + index] === stop) count += 1;
    return count;
  };
  const direction = network.patternDirection[pattern]!;
  const localTrip = trip - part.tripOffset;
  const sequenceStart = part.timetable.tripSequenceStart?.[localTrip];
  const boardSequence = sequenceStart === undefined ? undefined : part.timetable.tripStopSequence?.[sequenceStart + board];
  const alightSequence = sequenceStart === undefined ? undefined : part.timetable.tripStopSequence?.[sequenceStart + alight];
  return {
    version: 1, agencyId: part.agencyId, routeId: network.routes[network.patternRoute[pattern]!]!.routeId,
    tripId: network.tripId(trip), serviceDate: String(context.days[day]!.date), scheduleVersion: scheduleVersionForTimetable(part.timetable),
    startTime: gtfsClock(network.departure(trip, 0)), boardStopId: network.stopId(boardStop), alightStopId: network.stopId(alightStop),
    boardOccurrence: occurrence(boardStop, board), alightOccurrence: occurrence(alightStop, alight),
    ...(boardSequence !== undefined && boardSequence >= 0 ? { boardStopSequence: boardSequence } : {}),
    ...(alightSequence !== undefined && alightSequence >= 0 ? { alightStopSequence: alightSequence } : {}),
    ...(direction >= 0 ? { directionId: direction } : {}),
  };
}

/** The same line's departures, in the same direction, from this ride's stop to its alighting stop, around this one. */
function rideDepartures(context: PlanContext, ride: RideLeg, iso: (seconds: number) => string): TripDeparture[] {
  const { network, days, active } = context;
  const route = network.patternRoute[ride.pattern]!;
  const direction = network.patternDirection[ride.pattern]!;
  const between = (pattern: number, from: number, to: number) => {
    const base = network.patternStopStart[pattern]!;
    return Array.from(network.patternStops.subarray(base + from + 1, base + to)).join(',');
  };
  const rideBetween = between(ride.pattern, ride.boardPosition, ride.alightPosition);
  const options = new Map<string, TripDeparture & { at: number }>();
  for (const pattern of patternsOfRoute(network, route)) {
    if (network.patternDirection[pattern] !== direction) continue;
    const base = network.patternStopStart[pattern]!;
    const count = network.patternStopCount(pattern);
    let board = -1;
    let alight = -1;
    for (let position = 0; position < count; position += 1) {
      const stop = network.patternStops[base + position]!;
      if (board < 0 && stop === ride.boardStop && network.canBoard(pattern, position)) board = position;
      else if (board >= 0 && stop === ride.alightStop && network.canAlight(pattern, position)) {
        alight = position;
        break;
      }
    }
    if (board < 0 || alight < 0) continue;
    const sameStops = between(pattern, board, alight) === rideBetween;
    for (let trip = network.patternTripStart[pattern]!; trip < network.patternTripStart[pattern + 1]!; trip += 1) {
      for (let day = 0; day < days.length; day += 1) {
        const offset = days[day]!.offset;
        const departs = network.departure(trip, board) + offset;
        if (departs < ride.departs - OPTIONS_BEFORE_SECONDS || departs > ride.departs + OPTIONS_AFTER_SECONDS) continue;
        if (active[day]![network.tripService[trip]!] !== 1) continue;
        const stopTimes: string[] = [];
        if (sameStops) for (let position = board + 1; position < alight; position += 1) stopTimes.push(iso(network.departure(trip, position) + offset));
        options.set(`${trip}@${day}`, {
          at: departs,
          departs: iso(departs),
          arrives: iso(network.arrival(trip, alight) + offset),
          runRef: runReference(context, trip, pattern, day, board, alight),
          ...(sameStops ? { stopTimes } : {}),
        });
      }
    }
  }
  const sorted = [...options.values()].sort((a, b) => a.at - b.at);
  const matched = sorted.findIndex((option) => Math.abs(option.at - ride.departs) <= DEPARTURE_MATCH_SECONDS);
  const start = Math.max(0, Math.min(matched < 0 ? 0 : matched - 2, sorted.length - MAX_OPTIONS));
  return sorted.slice(start, start + MAX_OPTIONS).map(({ at: _at, ...option }) => option);
}

const MAX_ALTERNATIVES = 3;

/**
 * The next departure of each other line that goes this ride's way, as the ride it would be. Only
 * lines running around then: the N makes the R's stops downtown, but only late at night.
 */
function alternativeSteps(context: PlanContext, ride: RideLeg, iso: (seconds: number) => string): NonNullable<TransitStep['alternatives']> {
  const { network, days, active, avoidedRoutes, avoidedStops } = context;
  const next = new Map<number, { ride: RideLeg; walkSeconds: number }>();
  for (const similar of similarRides(network, ride.pattern, ride.boardPosition, ride.alightPosition)) {
    if (avoidedRoutes?.has(similar.route)) continue;
    const base = network.patternStopStart[similar.pattern]!;
    if (avoidedStops?.has(network.patternStops[base + similar.boardPosition]!) || avoidedStops?.has(network.patternStops[base + similar.alightPosition]!)) continue;
    for (let trip = network.patternTripStart[similar.pattern]!; trip < network.patternTripStart[similar.pattern + 1]!; trip += 1) {
      for (let day = 0; day < days.length; day += 1) {
        if (active[day]![network.tripService[trip]!] !== 1) continue;
        const offset = days[day]!.offset;
        const departs = network.departure(trip, similar.boardPosition) + offset;
        if (departs < ride.departs - ALTERNATIVE_BEFORE_SECONDS || departs > ride.departs + ALTERNATIVE_AFTER_SECONDS) continue;
        const known = next.get(similar.route);
        // The soonest one not before this ride's (or else the last before it).
        const wait = (at: number) => (at >= ride.departs ? at - ride.departs : ALTERNATIVE_AFTER_SECONDS + ride.departs - at);
        if (known && wait(known.ride.departs) <= wait(departs)) continue;
        next.set(similar.route, { walkSeconds: similar.walkSeconds, ride: {
          kind: 'ride', pattern: similar.pattern, trip, day, boardPosition: similar.boardPosition, alightPosition: similar.alightPosition,
          boardStop: network.patternStops[base + similar.boardPosition]!, alightStop: network.patternStops[base + similar.alightPosition]!,
          departs, arrives: network.arrival(trip, similar.alightPosition) + offset,
        } });
      }
    }
  }
  return [...next.values()].sort((a, b) => a.ride.departs - b.ride.departs).slice(0, MAX_ALTERNATIVES)
    .map((other) => Object.assign(rideStep(context, other.ride, iso), other.walkSeconds > 0 ? { boardWalkSeconds: other.walkSeconds } : {}));
}

/** Ways in without stairs or an escalator. */
const STEP_FREE_ENTRANCES = new Set<StationEntrance['kind']>(['elevator', 'ramp']);

/** A leg's entrances, only the step-free ones when that's what was asked for, at a station with any known. */
function stepFreeEntrances(context: PlanContext, entrances: ReturnType<typeof legEntrances>): ReturnType<typeof legEntrances> {
  if (!context.avoidedStops) return entrances;
  const only = (list: StationEntrance[] | undefined) => {
    const stepFree = list?.filter((entrance) => STEP_FREE_ENTRANCES.has(entrance.kind));
    return stepFree?.length ? stepFree : list;
  };
  const board = only(entrances.boardEntrances);
  const alight = only(entrances.alightEntrances);
  return { ...(board ? { boardEntrances: board } : {}), ...(alight ? { alightEntrances: alight } : {}) };
}

function transitStep(context: PlanContext, ride: RideLeg, iso: (seconds: number) => string): TransitStep {
  const step = rideStep(context, ride, iso);
  // A trip replanned under way keeps to the runs it was asked about.
  if (context.recovery || context.baseline || context.incomingRide) return step;
  const alternatives = alternativeSteps(context, ride, iso);
  if (alternatives.length > 0) step.alternatives = alternatives;
  return step;
}

function rideStep(context: PlanContext, ride: RideLeg, iso: (seconds: number) => string): TransitStep {
  if (context.baseline && context.recovery) {
    const originalTrip = context.recovery.baselineTrips.get(ride.trip)!;
    const original = context.baseline.network;
    const pattern = original.tripPattern[originalTrip]!;
    const offset = context.days[ride.day]!.offset;
    const baseRide = { ...ride, trip: originalTrip, pattern, departs: original.departure(originalTrip, ride.boardPosition) + offset, arrives: original.arrival(originalTrip, ride.alightPosition) + offset };
    const step = rideStep(context.baseline, baseRide, iso);
    const observations = context.recovery.liveStops.get(ride.trip);
    const departure = observations?.[ride.boardPosition]?.departs;
    const arrival = observations?.[ride.alightPosition]?.arrives;
    if (departure || arrival) step.live = { status: 'tracked', ...(departure ? { departs: departure, delaySeconds: Math.round((Date.parse(departure) - Date.parse(step.from.time)) / 1000) } : {}), ...(arrival ? { arrives: arrival } : {}) };
    return step;
  }
  const { network } = context;
  const route = network.routes[network.patternRoute[ride.pattern]!]!;
  const offset = context.days[ride.day]!.offset;
  const intermediate: TripStop[] = [];
  const base = network.patternStopStart[ride.pattern]!;
  for (let position = ride.boardPosition + 1; position < ride.alightPosition; position += 1) {
    const stop = network.patternStops[base + position]!;
    intermediate.push({ name: network.stopName(stop), location: stopPoint(network, stop), time: iso(network.departure(ride.trip, position) + offset) });
  }
  const direction = network.patternDirection[ride.pattern]!;
  const agencyId = network.agencyOfStop(ride.boardStop);
  const step: TransitStep = {
    kind: 'transit',
    mode: route.mode,
    agency: { name: route.agencyName, ...(route.agencyUrl ? { url: route.agencyUrl } : {}) },
    line: {
      name: route.longName || route.shortName || route.routeId,
      ...(route.shortName ? { shortName: route.shortName } : {}),
      color: route.color,
      ...(route.textColor ? { textColor: route.textColor } : {}),
      vehicleName: route.vehicleName,
    },
    ...(network.tripHeadsignText(ride.trip) ? { headsign: network.tripHeadsignText(ride.trip) } : {}),
    from: { name: network.stopName(ride.boardStop), location: stopPoint(network, ride.boardStop), time: iso(ride.departs) },
    to: { name: network.stopName(ride.alightStop), location: stopPoint(network, ride.alightStop), time: iso(ride.arrives) },
    stopCount: ride.alightPosition - ride.boardPosition,
    durationSeconds: ride.arrives - ride.departs,
    path: simplifiedPath(network.pathBetween(ride.pattern, ride.boardPosition, ride.alightPosition)),
    ...(intermediate.length > 0 ? { stops: intermediate } : {}),
    tripId: network.tripId(ride.trip),
    runRef: runReference(context, ride.trip, ride.pattern, ride.day, ride.boardPosition, ride.alightPosition),
    liveRoute: {
      agencyId,
      routeId: route.routeId,
      boardStopId: network.stopId(ride.boardStop),
      alightStopId: network.stopId(ride.alightStop),
      ...(direction >= 0 ? { directionId: direction } : {}),
    },
    // Where to go in at the boarding station and out at the alighting one.
    ...stepFreeEntrances(context, legEntrances(agencyId, network.stopId(ride.boardStop), network.stopId(ride.alightStop))),
  };
  const departures = rideDepartures(context, ride, iso);
  if (departures.length > 1) step.departures = departures;
  const ref: LiveTripRef = {
    agencyId,
    routeId: route.routeId,
    tripId: step.tripId!,
    boardStopId: network.stopId(ride.boardStop),
    alightStopId: network.stopId(ride.alightStop),
    ...(direction >= 0 ? { directionId: direction } : {}),
    stopIdsBetween: Array.from(network.patternStops.subarray(base + ride.boardPosition + 1, base + ride.alightPosition)).map((stop) => network.stopId(stop)),
  };
  liveTripRefs.set(step, ref);
  return step;
}

/** Two rides' stops closer than this (or joined by a walk this short) are one station: the rider changes inside (the app's stationEntrances.ts). */
const SAME_STATION_METERS = 150;
/** A walk vertex this close to an entrance is where the walk comes through it (the app's tripMap.ts). */
const THROUGH_ENTRANCE_METERS = 40;

/** The way in or out nearest `toward`, as the app picks it (its stationEntrances.ts nearestEntrance). */
function nearestEntranceTo(entrances: readonly StationEntrance[] | undefined, toward: LatLng, use: 'enter' | 'exit'): StationEntrance | undefined {
  let best: StationEntrance | undefined;
  let bestMeters = Infinity;
  for (const entrance of entrances ?? []) {
    if (entrance.access !== 'both' && entrance.access !== (use === 'enter' ? 'entry' : 'exit')) continue;
    const meters = haversineMeters(entrance.lat, entrance.lon, toward.lat, toward.lng);
    if (meters < bestMeters) {
      best = entrance;
      bestMeters = meters;
    }
  }
  return best;
}

/**
 * A walk out of (or into) a station goes through the exit (or entrance) the app shows: one nearest
 * where the walk goes (or comes from). The street walk is found from the station's middle, which
 * can lead out another side, so one that misses that way out is walked again from it.
 */
function walkThroughEntrances(steps: TripStep[]): void {
  if (!hasWalkingData()) return;
  steps.forEach((step, index) => {
    if (step.kind !== 'walk' || step.distanceMeters <= SAME_STATION_METERS || step.path.length < 2) return;
    const before = steps[index - 1];
    const after = steps[index + 1];
    const passes = (path: readonly LatLng[], entrance: StationEntrance) => path.some((point) => haversineMeters(point.lat, point.lng, entrance.lat, entrance.lon) <= THROUGH_ENTRANCE_METERS);
    const street = (from: LatLng, to: LatLng) => walkingPath(from.lat, from.lng, to.lat, to.lng, Math.max(1500, haversineMeters(from.lat, from.lng, to.lat, to.lng) * 4))?.path.map((point) => ({ lat: point.lat, lng: point.lon })) ?? null;
    let path = step.path;
    if (before?.kind === 'transit') {
      const exit = nearestEntranceTo(before.alightEntrances, path.at(-1)!, 'exit');
      if (exit && !passes(path, exit)) {
        const walk = street({ lat: exit.lat, lng: exit.lon }, path.at(-1)!);
        if (walk) path = [path[0]!, { lat: exit.lat, lng: exit.lon }, ...walk];
      }
    }
    if (after?.kind === 'transit') {
      const enter = nearestEntranceTo(after.boardEntrances, path[0]!, 'enter');
      if (enter && !passes(path, enter)) {
        const walk = street(path[0]!, { lat: enter.lat, lng: enter.lon });
        if (walk) path = [...walk, { lat: enter.lat, lng: enter.lon }, path.at(-1)!];
      }
    }
    if (path !== step.path) step.path = simplifiedPath(path);
  });
}

function itineraryFor(context: PlanContext, journey: Journey, destinationLabel: string, estimateFare?: FareEstimator): Itinerary {
  const iso = (seconds: number) => new Date(context.baseStartMs + seconds * 1000).toISOString();
  const steps: TripStep[] = [];
  let previousRide: RideLeg | undefined;
  let transferWalk = false;
  let omittedWalkSeconds = 0;
  journey.legs.forEach((leg, index) => {
    if (leg.kind === 'ride') {
      const step = transitStep(context, leg, iso);
      const transferNetwork = context.baseline?.network ?? context.network;
      const previousTrip = previousRide && (context.recovery?.baselineTrips.get(previousRide.trip) ?? previousRide.trip);
      const nextTrip = context.recovery?.baselineTrips.get(leg.trip) ?? leg.trip;
      const held = previousTrip !== undefined && transferNetwork.timedTransfers.get(previousTrip)?.some(([trip, stop]) => trip === nextTrip && stop === leg.boardStop);
      const incomingMargin = context.incomingRide?.stop === leg.boardStop
        ? context.incomingRide.heldTrips.includes(leg.trip) ? 0 : Math.max(0, context.network.stopChangeSeconds[leg.boardStop]!) : 0;
      step.minimumTransferSeconds = !previousRide ? incomingMargin : transferWalk ? omittedWalkSeconds : held ? 0 : Math.max(0, context.network.stopChangeSeconds[leg.boardStop]!);
      steps.push(step);
      previousRide = leg;
      transferWalk = false;
      omittedWalkSeconds = 0;
      return;
    }
    const next = journey.legs[index + 1];
    const toName = next?.kind === 'ride' ? context.network.stopName(next.boardStop) : destinationLabel;
    const step = walkStep(context, leg, toName);
    if (previousRide) {
      transferWalk = true;
      if (!step) omittedWalkSeconds += leg.seconds;
    }
    if (step) steps.push(step);
  });
  walkThroughEntrances(steps);
  const transits = steps.filter((step): step is TransitStep => step.kind === 'transit');
  let departureTime = iso(journey.departs);
  let arrivalTime = iso(journey.arrives);
  if (context.baseline && transits.length) {
    const first = steps.findIndex((step) => step.kind === 'transit');
    const last = steps.length - 1 - [...steps].reverse().findIndex((step) => step.kind === 'transit');
    departureTime = new Date(Date.parse(transits[0]!.from.time) - steps.slice(0, first).reduce((sum, step) => sum + step.durationSeconds, 0) * 1000).toISOString();
    arrivalTime = new Date(Date.parse(transits.at(-1)!.to.time) + steps.slice(last + 1).reduce((sum, step) => sum + step.durationSeconds, 0) * 1000).toISOString();
  }
  const key = transits.map((step) => `${step.line.name}|${step.from.name}|${step.from.time}`).join('>');
  const fare = itineraryFare(transits, departureTime, estimateFare);
  return {
    id: createHash('sha256').update(key).digest('hex').slice(0, 12),
    departureTime,
    arrivalTime,
    durationSeconds: Math.max(0, (Date.parse(arrivalTime) - Date.parse(departureTime)) / 1000),
    transfers: Math.max(0, transits.length - 1),
    ...(fare ? { fare } : {}),
    steps,
  };
}

export type PlanTransitInput = {
  request: PlanTripRequest;
  origin: LatLng;
  destination: LatLng;
  nowMs: number;
  estimateFare?: FareEstimator;
  /** Deterministic recovery tests; production uses the shared provider cache. */
  recoveryFeedLookup?: Parameters<typeof recoveryNetwork>[6];
  /** Lines to plan around, as "agency:route" (suspended or delayed, see tripLive.ts). */
  avoidRoutes?: ReadonlySet<string>;
};

const recoveryCoverages = new WeakMap<Itinerary[], RecoveryCoverage>();
export const recoveryCoverageFor = (itineraries: Itinerary[]) => recoveryCoverages.get(itineraries);

/** Live-rescued connections may overlap in the timetable, but the public baseline must still have a valid global interval. */
function hasBaselineInterval(context: PlanContext, journey: Journey): boolean {
  if (!context.baseline || !context.recovery) return true;
  const first = journey.legs.findIndex((leg) => leg.kind === 'ride');
  const last = journey.legs.length - 1 - [...journey.legs].reverse().findIndex((leg) => leg.kind === 'ride');
  if (first < 0 || last < 0) return false;
  const board = journey.legs[first] as RideLeg;
  const alight = journey.legs[last] as RideLeg;
  const network = context.baseline.network;
  const from = network.departure(context.recovery.baselineTrips.get(board.trip)!, board.boardPosition) + context.days[board.day]!.offset;
  const to = network.arrival(context.recovery.baselineTrips.get(alight.trip)!, alight.alightPosition) + context.days[alight.day]!.offset;
  const walkingSeconds = (legs: readonly (RideLeg | WalkLeg)[]) => legs.reduce((sum, leg) => sum + (leg.kind === 'walk' ? leg.seconds : 0), 0);
  return to + walkingSeconds(journey.legs.slice(last + 1)) >= from - walkingSeconds(journey.legs.slice(0, first));
}

/** The modes a request rides: the app's three filters, ferries unless turned off, and anything else (trams). */
function modesFor(request: PlanTripRequest): Set<TransitMode> {
  const modes = new Set<TransitMode>(request.modes);
  modes.add('other');
  if (request.ferry !== false) modes.add('ferry');
  return modes;
}

/**
 * Transit itineraries between two points, fastest first (or, arriving by a time, latest leaving
 * first). Empty when no trip within reach gets there.
 */
export async function planTransitTrip({ request, origin, destination, nowMs, estimateFare, recoveryFeedLookup, avoidRoutes }: PlanTransitInput): Promise<Itinerary[]> {
  const current = await currentNetwork();
  if (!current) return [];
  const { network, router, walks } = current;
  const arriveBy = request.time.mode === 'arrive';
  const atMs = request.time.mode === 'now' ? nowMs : Date.parse(request.time.at);
  const { baseStartMs, days } = serviceDaysAround(atMs);
  const active = network.activeServices(days);
  const lessWalking = request.lessWalking === true;
  const transfers = createWalkingTransfers(network, walks, lessWalking);
  let incomingRide: SearchOptions['incomingRide'];
  let incomingDate: number | undefined;
  const incoming = request.recovery?.incomingRun;
  if (incoming) {
    const part = network.parts.find((entry) => entry.agencyId === incoming.agencyId);
    let resolved = part ? scheduledRun(part.timetable, incoming) : null;
    if (resolved && resolved.stops.some((stop) => stop.stopSequence === undefined)) resolved = await resolveSelectedRun(incoming).catch(() => null);
    const localTrip = part?.timetable.tripIds.indexOf(incoming.tripId) ?? -1;
    const localStop = part?.timetable.stopIds.indexOf(incoming.alightStopId) ?? -1;
    const date = Number(incoming.serviceDate);
    const day = days.findIndex((entry) => entry.date === date);
    if (!part || !resolved || localTrip < 0 || localStop < 0 || day < 0 || atMs < Date.parse(resolved.arrives)) return [];
    const stop = part.stopOffset + localStop;
    if (haversineMeters(origin.lat, origin.lng, network.stopLat[stop]!, network.stopLon[stop]!) > 50) return [];
    const trip = part.tripOffset + localTrip;
    incomingDate = date;
    incomingRide = { trip, stop, heldTrips: (network.timedTransfers.get(trip) ?? []).filter(([target, atStop]) => atStop === stop && active[day]![network.tripService[target]!] === 1).map(([target]) => target) };
  }
  const walkingStarted = performance.now();
  // Few transfers, or step-free stations only, can mean walking farther to the one line that goes there.
  const everywhere = (request.maxTransfers !== undefined || request.stepFree === true) && !lessWalking;
  const within = (stops: PlanContext['access']) => withinMinutes(stops, request.maxWalkMinutes);
  const access = incomingRide ? incomingAccess(network, transfers, incomingRide.stop) : within(walkableStops(network, origin, lessWalking, everywhere));
  const egress = within(walkableStops(network, destination, lessWalking, everywhere));
  const accessMs = performance.now() - walkingStarted;
  if ((access.length === 0 && !incomingRide) || egress.length === 0) return [];
  let context: PlanContext = {
    network,
    router,
    walks,
    transfers,
    days,
    active,
    baseStartMs,
    origin,
    destination,
    modes: modesFor(request),
    access,
    egress,
    ...(request.stepFree ? { avoidedStops: await notStepFree(network) } : {}),
    arriveBy,
    time: Math.round((atMs - baseStartMs) / 1000),
    maxRounds: Math.min(MAX_ROUNDS, (request.maxTransfers ?? MAX_ROUNDS) + 1),
    searches: new Map(),
    work: { searches: 0, reused: 0, searchMs: 0 },
    ...(incomingRide ? { incomingRide, incomingDate } : {}),
  };

  if (request.recovery) {
    const seed = runSearches(context);
    const routes = [
      ...(request.recovery.preferredRoute ? [request.recovery.preferredRoute] : []),
      ...request.recovery.excludedRuns.map((ref) => ({ agencyId: ref.agencyId, routeId: ref.routeId })),
      ...seed.flatMap((journey) => rides(journey).map((ride) => { const route = network.routes[network.patternRoute[ride.pattern]!]!; return { agencyId: route.agencyId, routeId: route.routeId }; })),
    ];
    const recovery = await recoveryNetwork(network, days, baseStartMs, routes, request.recovery, nowMs, recoveryFeedLookup);
    const baseline = context;
    const preferred = request.recovery.preferredRoute;
    const preferredRoutes = preferred ? new Set(recovery.network.routes.flatMap((route, index) => route.agencyId === preferred.agencyId && route.routeId === preferred.routeId ? [index] : [])) : undefined;
    context = { ...context, network: recovery.network, router: new TransitRouter(recovery.network, MAX_ROUNDS), transfers: createWalkingTransfers(recovery.network, walks, lessWalking), active: recovery.network.activeServices(days), bannedRuns: recovery.bannedRuns, ...(request.stepFree ? { avoidedStops: await notStepFree(recovery.network) } : {}), baseline, recovery, bounds: undefined, searches: new Map(), ...(preferredRoutes?.size ? { firstRoutes: preferredRoutes } : {}) };
    if (incomingRide && incomingDate !== undefined) {
      const fromPart = network.parts.find((part) => incomingRide.trip >= part.tripOffset && incomingRide.trip < part.tripOffset + part.timetable.tripIds.length)!;
      const intoPart = recovery.network.parts.find((part) => part.agencyId === fromPart.agencyId)!;
      const day = days.findIndex((entry) => entry.date === incomingDate);
      const heldTrips = incomingRide.heldTrips.flatMap((target) => [intoPart.tripOffset + target - fromPart.tripOffset,
        ...[...recovery.liveStops.keys()].filter((trip) => recovery.baselineTrips.get(trip) === target && context.active[day]![recovery.network.tripService[trip]!] === 1)]);
      context.incomingRide = { ...incomingRide, trip: intoPart.tripOffset + incomingRide.trip - fromPart.tripOffset, heldTrips };
    }
    if (context.firstRoutes && runSearches(context).length === 0) context.firstRoutes = undefined;
  }

  if (avoidRoutes?.size || request.expressBus === false) {
    context.avoidedRoutes = new Set([
      ...context.network.routes.flatMap((route, index) => (avoidRoutes?.has(`${route.agencyId}:${route.routeId}`) ? [index] : [])),
      ...(request.expressBus === false ? premiumRoutes(context.network).express : []),
    ]);
  }

  let journeys: Journey[] = [];
  const settled: Journey[] = [];
  let checkedWalks = 0;
  let passes = 0;
  let walksMs = 0;
  let rejectedBaseline = false;
  const reachableJourneys = () => runSearches(context).filter((journey) => {
    const valid = hasBaselineInterval(context, journey);
    if (!valid) rejectedBaseline = true;
    return valid;
  });
  for (let pass = 0; pass < MAX_WALK_CHECK_PASSES; pass += 1) {
    passes += 1;
    let reachable = reachableJourneys();
    // Measured walking can invalidate the previously feasible preferred line. Try other lines
    // again after that correction, including when only incompatible baseline candidates remain.
    if (reachable.length === 0 && context.firstRoutes) {
      context.firstRoutes = undefined;
      reachable = reachableJourneys();
    }
    journeys = chooseJourneys(reachable, arriveBy, context.time, lineKeyOf(context.network));
    const validating = performance.now();
    const validation = context.transfers.validate(journeys.map((journey) => transferJourney(context, journey)), MAX_TRANSFER_WALK_CHECKS - checkedWalks);
    checkedWalks += validation.checks;
    // Likely replacements at the same time, so fewer passes are needed.
    if (validation.changed) {
      const likely = [...reachable].sort((a, b) => (arriveBy ? b.departs - a.departs : a.arrives - b.arrives));
      checkedWalks += context.transfers.validate(likely.map((journey) => transferJourney(context, journey)), Math.min(AHEAD_WALK_CHECKS, MAX_TRANSFER_WALK_CHECKS - checkedWalks)).checks;
    }
    walksMs += performance.now() - validating;
    settled.push(...journeys.filter((journey) => context.transfers.isValidated(transferJourney(context, journey))));
    if (!validation.changed) break;
  }
  if (journeys.some((journey) => !context.transfers.isValidated(transferJourney(context, journey)))) {
    logger.info('Omitted unresolved transfer candidates after bounded walking validation', { event: 'trip_planner_walk_validation_limited', checkedWalks });
  }
  journeys = chooseJourneys(settled.filter((journey) => context.transfers.isValidated(transferJourney(context, journey))), arriveBy, context.time, lineKeyOf(context.network));
  if (journeys.length > 0 && !request.recovery && (request.preference === 'transfers' || ((request.preference === 'cheapest' || request.preference === 'best') && estimateFare))) {
    // With the walks the rider would make to save a fare or a transfer.
    const wide = lessWalking ? context : {
      ...context,
      access: within(walkableStops(network, origin, false, true)),
      egress: within(walkableStops(network, destination, false, true)),
      bounds: undefined,
      searches: new Map<string, Journey[]>(),
    };
    journeys = request.preference === 'cheapest' ? cheapestJourneys(wide, journeys, estimateFare!)
      : request.preference === 'best' ? bestJourneys(wide, journeys, estimateFare!)
        : fewestTransferJourneys(wide, journeys);
  }
  const itineraries = journeys.map((journey) => itineraryFor(context, journey, request.destination.label, estimateFare));
  logger.info('Searched for trips', {
    event: 'trip_planner_searched', passes, ...context.work, searchMs: Math.round(context.work.searchMs), accessMs: Math.round(accessMs),
    accessStops: access.length, egressStops: egress.length, checkedWalks, walksMs: Math.round(walksMs), ms: Math.round(performance.now() - walkingStarted),
  });
  if (context.recovery) recoveryCoverages.set(itineraries, rejectedBaseline
    ? { ...context.recovery.coverage, state: 'partial', reasons: [...context.recovery.coverage.reasons, 'baseline-timing-conflict'] }
    : context.recovery.coverage);
  return itineraries;
}

/** Unit-test isolation only. */
export function resetTripPlannerForTests(): void {
  loaded = null;
  loading = null;
  networkOverride = null;
  rehearsed = false;
}
