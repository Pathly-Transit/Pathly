import type { transit_realtime } from 'gtfs-realtime-bindings';

import { agencyConfig, type AgencyId } from './gtfsAgencies';
import { alertLabel, getLineAlerts, type LineAlert } from './gtfsAlerts';
import { fetchRealtimeFeed } from './gtfsRealtime';
import { getRouteStatus } from './gtfsStatus';
import { getStoredDetours, gpsDetourMode } from './liveDetourTracker';
import type { LiveDetour } from './liveDetours';
import type { LegAlert, LegConnection, LegLive, TransitStep, WalkStep } from './tripPlanning';
import { observeSelectedRun } from './tripLiveSelection';
import type { TripLegObservation } from './tripLiveTypes';
import { resolveSelectedRun } from './tripRunSchedule';

/**
 * Checks a planned trip (tripPlanner.ts, from the published timetables) against the agencies'
 * live feeds: a leg whose trip is cancelled or won't stop where the rider boards or gets off,
 * live departure and arrival times, and connections the rider will likely miss once those live
 * times are in. Any leg not answered within the budget simply goes without.
 */

/**
 * Where a planned leg's trip is found in its agency's live feed: by `tripId`, else by line, stops,
 * and the live time nearest the planned departure.
 */
export type LiveTripRef = { agencyId: AgencyId; routeId: string; tripId?: string; boardStopId: string; alightStopId: string; directionId?: number; stopIdsBetween?: string[] };

/** Each planned leg's live-feed reference, kept off the step itself so it never reaches the app. */
export const liveTripRefs = new WeakMap<TransitStep, LiveTripRef>();

/** Feeds carry trips about to run (and running): a leg further out has nothing to check yet. */
const LOOKAHEAD_MS = 90 * 60 * 1000;
const LOOKBACK_MS = 30 * 60 * 1000;
/** Without a scheduled trip id, the live trip leaving the boarding stop nearest Google's time, within this. */
const LIVE_MATCH_WINDOW_MS = 6 * 60 * 1000;
/** Less spare time than this between legs, after the walk, is a tight connection. */
export const TIGHT_CONNECTION_SECONDS = 120;

/** GTFS-RT schedule relationships: a trip CANCELED, a stop SKIPPED. */
const TRIP_CANCELED = 3;
const STOP_SKIPPED = 1;

/**
 * True when a live trip_id names the timetable's: the same, or (NYC subway) its id's tail, which
 * the live feed often sends without the routing at its end ("096400_L..S" for "..._096400_L..S16R").
 */
export function isSameTrip(staticTripId: string, liveTripId: string): boolean {
  if (liveTripId === '') return false;
  if (staticTripId === liveTripId || staticTripId.endsWith(`_${liveTripId}`)) return true;
  return /\.\.[NS]$/.test(liveTripId) && staticTripId.includes(`_${liveTripId}`);
}

type StopEvent = transit_realtime.StopTimeEvent | null | undefined;

/** An event's time: its absolute time, else the scheduled time moved by its delay. */
function eventTime(event: StopEvent, scheduledIso: string): string | undefined {
  if (!event) return undefined;
  const time = event.time != null ? Number(event.time) : 0;
  if (time > 0) return new Date(time * 1000).toISOString();
  // protobufjs reads an absent delay as 0, so only a delay the feed actually sent counts.
  if (Object.prototype.hasOwnProperty.call(event, 'delay') && event.delay != null) {
    const scheduled = Date.parse(scheduledIso);
    if (!Number.isNaN(scheduled)) return new Date(scheduled + event.delay * 1000).toISOString();
  }
  return undefined;
}

type FeedLookups = {
  /** A stop's station, so a live update at another platform of the same station still counts. */
  stationOf?: (stopId: string) => string;
  /** A live trip's route when its update leaves route_id out (from the timetable's trips). */
  routeOf?: (tripId: string) => string | undefined;
};

/**
 * The leg's trip in the feed: by its scheduled trip id when known; else, among the line's live
 * trips calling at the boarding stop and then the alighting one, the one leaving nearest Google's
 * departure (within LIVE_MATCH_WINDOW_MS). Google times many legs from this same live data.
 */
function findLiveTrip(
  entities: readonly transit_realtime.FeedEntity[],
  ref: LiveTripRef,
  step: Pick<TransitStep, 'from' | 'to'>,
  stationOf: (stopId: string) => string,
  routeOf: (tripId: string) => string | undefined,
): transit_realtime.TripUpdate | undefined {
  const updates = entities.flatMap((entity) => (entity.tripUpdate ? [entity.tripUpdate] : []));
  const { tripId } = ref;
  const sameTrip = tripId ? updates.find((update) => isSameTrip(tripId, update.trip.tripId ?? '')) : undefined;
  if (sameTrip) return sameTrip;
  // Losing the selected run's update means unknown, not permission to substitute the next bus.
  if (tripId) return undefined;
  const planned = Date.parse(step.from.time);
  let best: { update: transit_realtime.TripUpdate; offset: number } | undefined;
  for (const update of updates) {
    const liveTripId = update.trip.tripId ?? '';
    if ((update.trip.routeId || routeOf(liveTripId)) !== ref.routeId) continue;
    const stops = update.stopTimeUpdate ?? [];
    const boardIndex = stops.findIndex((stop) => stop.stopId && stationOf(stop.stopId) === stationOf(ref.boardStopId));
    if (boardIndex < 0 || !stops.slice(boardIndex + 1).some((stop) => stop.stopId && stationOf(stop.stopId) === stationOf(ref.alightStopId))) continue;
    const departs = eventTime(stops[boardIndex]?.departure ?? stops[boardIndex]?.arrival, step.from.time);
    if (!departs) continue;
    const offset = Math.abs(Date.parse(departs) - planned);
    if (offset <= LIVE_MATCH_WINDOW_MS && (!best || offset < best.offset)) best = { update, offset };
  }
  return best?.update;
}

/** What the feed's entities say about a leg, or undefined when they don't carry its trip (or carry it without either of its stops). */
export function legLiveFrom(
  entities: readonly transit_realtime.FeedEntity[],
  ref: LiveTripRef,
  step: Pick<TransitStep, 'from' | 'to'>,
  { stationOf = (stopId) => stopId, routeOf = () => undefined }: FeedLookups = {},
): LegLive | undefined {
  const update = findLiveTrip(entities, ref, step, stationOf, routeOf);
  if (!update) return undefined;
  if (update.trip.scheduleRelationship === TRIP_CANCELED) return { status: 'cancelled' };

  const updateAt = (stopId: string) => (update.stopTimeUpdate ?? []).find((stop) => stop.stopId && stationOf(stop.stopId) === stationOf(stopId));
  const board = updateAt(ref.boardStopId);
  const alight = updateAt(ref.alightStopId);
  if (board?.scheduleRelationship === STOP_SKIPPED || alight?.scheduleRelationship === STOP_SKIPPED) return { status: 'skips-stop' };

  const departs = board?.scheduleRelationship === 2 ? undefined : eventTime(board?.departure ?? board?.arrival, step.from.time);
  const arrives = alight?.scheduleRelationship === 2 ? undefined : eventTime(alight?.arrival ?? alight?.departure, step.to.time);
  if (!departs && !arrives) return undefined;
  const planned = departs ? Date.parse(step.from.time) : Date.parse(step.to.time);
  const delaySeconds = Math.round((Date.parse((departs ?? arrives) as string) - planned) / 1000);
  return {
    status: 'tracked',
    ...(departs ? { departs } : {}),
    ...(arrives ? { arrives } : {}),
    ...(Number.isFinite(delaySeconds) ? { delaySeconds } : {}),
  };
}

/** Older display shape only receives current facts about a validated selected run. */
export function plannedLegLive(observation: TripLegObservation): LegLive | undefined {
  if (observation.state !== 'fresh') return undefined;
  if (observation.status === 'cancelled' || observation.status === 'skips-stop') return { status: observation.status };
  if (observation.status !== 'predicted' || (!observation.departs && !observation.arrives)) return undefined;
  if (observation.departureInferred || observation.arrivalInferred) return undefined;
  const delaySeconds = observation.departureDelaySeconds ?? observation.arrivalDelaySeconds;
  return {
    status: 'tracked',
    ...(observation.departs ? { departs: observation.departs } : {}),
    ...(observation.arrives ? { arrives: observation.arrives } : {}),
    ...(delaySeconds !== undefined ? { delaySeconds } : {}),
  };
}

/** A leg's live status, with the tracks it was found to use. */
export type LegLiveWithTracks = LegLive & { boardTrack?: string; alightTrack?: string };

/** A leg's exact dated live status, sharing source envelopes with selected/route polling. */
export async function liveTripStatus(ref: LiveTripRef, step: TransitStep): Promise<LegLiveWithTracks | undefined> {
  if (!step.runRef) return undefined;
  const run = await resolveSelectedRun(step.runRef);
  if (!run) return undefined;
  const config = agencyConfig(run.runRef.agencyId);
  if (config.liveFeedSecret !== undefined && !process.env[config.liveFeedSecret]) return undefined;
  const requests = config.feedRequestsForRoute(run.runRef.routeId);
  const feeds = await Promise.all(requests.map((request) => fetchRealtimeFeed(request.url, request.headers)));
  const observation = observeSelectedRun(feeds, run, 'preview');
  const live = plannedLegLive(observation);
  return live && { ...live, ...(observation.boardTrack ? { boardTrack: observation.boardTrack } : {}), ...(observation.alightTrack ? { alightTrack: observation.alightTrack } : {}) };
}

/**
 * How each connection holds up: the spare time between arriving on one leg and the next leg
 * leaving, after the walk between them, using live times where known. Set on the later leg when
 * it's tight or already missed; a cancelled leg's connections aren't judged (the leg is the problem).
 */
export function addConnections(steps: readonly { kind: string }[]): void {
  let previous: TransitStep | undefined;
  let walkSeconds = 0;
  for (const step of steps) {
    if (step.kind === 'walk') {
      walkSeconds += (step as WalkStep).durationSeconds;
      continue;
    }
    if (step.kind !== 'transit') continue;
    const next = step as TransitStep;
    delete next.connection;
    const judged = previous && ![previous.live?.status, next.live?.status].some((status) => status === 'cancelled' || status === 'skips-stop');
    if (previous && judged) {
      const arrives = Date.parse(previous.live?.arrives ?? previous.to.time);
      const departs = Date.parse(next.live?.departs ?? next.from.time);
      const buffer = typeof next.minimumTransferSeconds === 'number' && Number.isFinite(next.minimumTransferSeconds)
        && next.minimumTransferSeconds > 0 ? next.minimumTransferSeconds : 0;
      const spareSeconds = Math.round((departs - arrives) / 1000 - walkSeconds - buffer);
      const connection: LegConnection | undefined = spareSeconds < 0
        ? { status: 'missed', spareSeconds }
        : spareSeconds < TIGHT_CONNECTION_SECONDS ? { status: 'tight', spareSeconds } : undefined;
      if (connection && Number.isFinite(spareSeconds)) next.connection = connection;
    }
    previous = next;
    walkSeconds = 0;
  }
}

/** A subway stop's platforms ("A27N", "A27S") are the station ("A27") to an alert. */
const stationOf = (stopId: string) => stopId.replace(/^([A-Z0-9]{3})[NS]$/, '$1');

/**
 * Whether a line alert touches this ride: it disrupts service (not a notice or extra service), is
 * in effect while the ride runs (an upcoming change for another day isn't this trip's), and names
 * one of the ride's stops when it names stops at all (a boarding change at a stop the ride skips
 * isn't either).
 */
export function alertAffectsLeg(alert: LineAlert, step: TransitStep, ref: LiveTripRef): boolean {
  if (alert.kind === 'notice' || alert.kind === 'extra') return false;
  const startSeconds = Date.parse(step.from.time) / 1000;
  const endSeconds = Date.parse(step.to.time) / 1000;
  if (Number.isNaN(startSeconds) || Number.isNaN(endSeconds)) return false;
  const during = alert.periods.length === 0
    || alert.periods.some((period) => period.start <= endSeconds && (period.end === 0 || period.end >= startSeconds));
  if (!during) return false;
  if (alert.stopIds.length === 0) return true;
  const rideStops = new Set([ref.boardStopId, ...(ref.stopIdsBetween ?? []), ref.alightStopId].map(stationOf));
  return alert.stopIds.some((stopId) => rideStops.has(stationOf(stopId)));
}

/** How badly a line's alerts hit a leg: 'out' isn't running there, 'delayed' is running badly. */
export type LegDisruption = 'out' | 'delayed';
const alertDisruptions = new WeakMap<TransitStep, LegDisruption>();
/** An unplanned problem says nothing about a ride later than this: those alerts rarely give an end. */
const UNPLANNED_LOOKAHEAD_MS = 2 * 3600_000;

/** "Part suspended" that doesn't say which stops may be somewhere else on the line: not known to be out. */
export function alertDisruption(alert: Pick<LineAlert, 'kind' | 'mtaType' | 'stopIds'>): LegDisruption | null {
  const type = (alert.mtaType ?? '').toLowerCase();
  if (alert.kind === 'suspended' || type.includes('substitute buses') || type.includes('no scheduled service')) {
    return /part|substitute/.test(type) && alert.stopIds.length === 0 ? 'delayed' : 'out';
  }
  return alert.kind === 'delays' ? 'delayed' : null;
}

/** What addLiveStatus found wrong with a leg: its own trip cancelled (or skipping a stop), or its line's alerts. */
export function legDisruption(step: TransitStep): LegDisruption | null {
  if (step.live?.status === 'cancelled' || step.live?.status === 'skips-stop') return 'out';
  return alertDisruptions.get(step) ?? null;
}

const transitLegs = (itinerary: { steps: { kind: string }[] }) => itinerary.steps.filter((step): step is TransitStep => step.kind === 'transit');

function tripDisruption(itinerary: { steps: { kind: string }[] }): LegDisruption | null {
  const found = transitLegs(itinerary).map(legDisruption);
  return found.includes('out') ? 'out' : found.includes('delayed') ? 'delayed' : null;
}

/** The lines (as "agency:route") whose alerts hit a trip: planning around them may find better ones. */
export function disruptedLines(itineraries: readonly { steps: { kind: string }[] }[]): Set<string> {
  return new Set(itineraries.flatMap((itinerary) => transitLegs(itinerary)
    .filter((step) => alertDisruptions.has(step) && step.liveRoute)
    .map((step) => `${step.liveRoute!.agencyId}:${step.liveRoute!.routeId}`)));
}

/** A trip around a delayed line must still arrive within this of the delayed one to come before it. */
const AROUND_DELAYS_MS = 45 * 60_000;

/**
 * Trips on lines running normally first, then delayed ones, then ones whose own train is cancelled
 * (the line's next one may do); ones on a suspended line only when there's nothing else.
 */
export function orderByDisruption<T extends { id: string; arrivalTime: string; steps: { kind: string }[] }>(itineraries: readonly T[], max: number, anyLength = false): T[] {
  const unique = [...new Map(itineraries.map((itinerary) => [itinerary.id, itinerary])).values()];
  const kinds = new Map(unique.map((itinerary) => [itinerary, tripDisruption(itinerary)]));
  const suspended = (itinerary: T) => transitLegs(itinerary).some((step) => alertDisruptions.get(step) === 'out');
  const usable = unique.filter((itinerary) => !suspended(itinerary));
  if (usable.length === 0) return unique.slice(0, max);
  const cancelled = usable.filter((itinerary) => kinds.get(itinerary) === 'out');
  const delayed = usable.filter((itinerary) => kinds.get(itinerary) === 'delayed');
  // Asked for the cheapest trips, slow ones are wanted too.
  const latest = delayed.length > 0 && !anyLength ? Math.min(...delayed.map((itinerary) => Date.parse(itinerary.arrivalTime))) + AROUND_DELAYS_MS : Infinity;
  const clean = usable.filter((itinerary) => kinds.get(itinerary) === null);
  const near = clean.filter((itinerary) => Date.parse(itinerary.arrivalTime) <= latest);
  return [...near, ...delayed, ...clean.filter((itinerary) => !near.includes(itinerary)), ...cancelled].slice(0, max);
}

/** A line's live detours: the subway's from its feed (liveDetours.ts), others' from the GPS tracker (liveDetourTracker.ts). */
async function routeDetours(ref: LiveTripRef): Promise<readonly LiveDetour[]> {
  if (agencyConfig(ref.agencyId).positionsFromStops) return (await getRouteStatus(ref.agencyId, ref.routeId)).detours ?? [];
  return (await getStoredDetours(ref.agencyId)).get(ref.routeId) ?? [];
}

const stopSpan = (stops: readonly { name: string }[]) => (stops.length > 1 ? `${stops[0]!.name} to ${stops.at(-1)!.name}` : stops[0]?.name ?? '');
/** A subway platform says its direction: "A27N" north (0), "A27S" south (1). */
const platformDirection = (stopId: string) => (/^[A-Z0-9]{3}S$/.test(stopId) ? 1 : /^[A-Z0-9]{3}N$/.test(stopId) ? 0 : null);

/**
 * Which of this ride's stops live vehicles are skipping, by the detours of its line in its direction:
 * where it boards and gets off, and the stops between (`stopCount` of them, matched to the ride's
 * stop ids when there are as many). Null when it skips none.
 */
export function legSkips(detours: readonly LiveDetour[], ref: LiveTripRef, stopCount: number): NonNullable<TransitStep['skipped']> | null {
  const direction = ref.directionId ?? platformDirection(ref.boardStopId);
  const skipped = new Set(detours.filter((detour) => direction === null || detour.directionId === direction)
    .flatMap((detour) => detour.skipped.map((stop) => stationOf(stop.stopId))));
  if (skipped.size === 0) return null;
  const between = ref.stopIdsBetween && ref.stopIdsBetween.length === stopCount
    ? ref.stopIdsBetween.flatMap((stopId, index) => (skipped.has(stationOf(stopId)) ? [index] : []))
    : [];
  const marks = {
    ...(between.length > 0 ? { stops: between } : {}),
    ...(skipped.has(stationOf(ref.boardStopId)) ? { from: true as const } : {}),
    ...(skipped.has(stationOf(ref.alightStopId)) ? { to: true as const } : {}),
  };
  return Object.keys(marks).length > 0 ? marks : null;
}

/**
 * The detour that leaves out where this ride gets on or off, as the alert the trip shows. A ride
 * only passing a skipped stretch still gets there (the vehicles come back to the line), so that's
 * not one. Null when no detour does.
 */
export function detourAffectingLeg(detours: readonly LiveDetour[], ref: LiveTripRef): LegAlert | null {
  const direction = ref.directionId ?? platformDirection(ref.boardStopId);
  const ends = [ref.boardStopId, ref.alightStopId].map(stationOf);
  const vehicles = gpsDetourMode(ref.agencyId) === 'bus' ? 'buses' : 'trains';
  const Vehicles = vehicles === 'buses' ? 'Buses' : 'Trains';
  for (const detour of detours) {
    if (direction !== null && detour.directionId !== direction) continue;
    const hit = detour.skipped.filter((stop) => ends.includes(stationOf(stop.stopId)));
    if (hit.length === 0) continue;
    const via = detour.stops.filter((stop) => stop.stopId !== detour.from && stop.stopId !== detour.to);
    const header = via.length > 0 ? `${Vehicles} are running via ${stopSpan(via)}`
      : detour.kind === 'skipped' ? `${Vehicles} aren't stopping at ${stopSpan(detour.skipped)}`
        : `${Vehicles} are detouring around ${stopSpan(detour.skipped)}`;
    return {
      id: `detour-${ref.agencyId}-${ref.routeId}-${detour.directionId}`,
      header,
      description: `Live ${vehicles} aren't stopping at ${hit.map((stop) => stop.name).join(' or ')} right now, so this ride won't go as planned.`,
      label: 'Detour',
      warning: true,
      upcoming: false,
    };
  }
  return null;
}

/**
 * Adds live status to every checkable leg and the line alerts that touch each matched leg (one
 * lookup per line), then judges each itinerary's connections.
 */
export async function addLiveStatus<T extends { steps: { kind: string }[] }>(
  itineraries: T[],
  budgetMs: number,
  nowMs = Date.now(),
  lookup: (ref: LiveTripRef, step: TransitStep) => Promise<LegLiveWithTracks | undefined> = liveTripStatus,
  refFor: (step: TransitStep) => LiveTripRef | undefined = (step) => liveTripRefs.get(step),
  alertsFor: (ref: LiveTripRef) => Promise<LineAlert[]> = (ref) => getLineAlerts(ref.agencyId, ref.routeId, nowMs),
  detoursFor: (ref: LiveTripRef) => Promise<readonly LiveDetour[]> = routeDetours,
): Promise<T[]> {
  const checks = itineraries.flatMap((itinerary) => itinerary.steps
    .filter((step): step is TransitStep => step.kind === 'transit')
    .flatMap((step) => [step, ...(step.alternatives ?? [])])
    .flatMap((step) => {
      const ref = refFor(step);
      const departs = Date.parse(step.from.time);
      return ref && departs >= nowMs - LOOKBACK_MS && departs <= nowMs + LOOKAHEAD_MS ? [{ ref, step }] : [];
    }));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), budgetMs);
  });
  const detourAlerts = new Map<TransitStep, LegAlert>();
  // Alerts are fetched per line, then each matched leg (however far out) keeps those touching it.
  const lines = new Map<string, { ref: LiveTripRef; steps: TransitStep[] }>();
  for (const itinerary of itineraries) {
    for (const step of itinerary.steps.flatMap((each) => (each.kind === 'transit' ? [each, ...((each as TransitStep).alternatives ?? [])] : []))) {
      const ref = refFor(step as TransitStep);
      if (!ref) continue;
      const key = `${ref.agencyId}:${ref.routeId}`;
      const line = lines.get(key) ?? { ref, steps: [] };
      line.steps.push(step as TransitStep);
      lines.set(key, line);
    }
  }
  await Promise.all([
    ...checks.map(async ({ ref, step }) => {
      const live = await Promise.race([lookup(ref, step).catch(() => undefined), deadline]);
      if (!live || live === 'timeout') return;
      const { boardTrack, alightTrack, ...status } = live;
      step.live = status;
      if (boardTrack) step.boardTrack = boardTrack;
      if (alightTrack) step.alightTrack = alightTrack;
    }),
    // Live detours say only what trains do now, so only rides leaving soon are judged by them; the
    // timetable (the subway's supplemented feed) already has planned work for later ones.
    ...[...lines.values()].map(async ({ ref, steps }) => {
      const soonSteps = steps.filter((step) => Date.parse(step.from.time) <= nowMs + UNPLANNED_LOOKAHEAD_MS);
      if (soonSteps.length === 0) return;
      const detours = await Promise.race([detoursFor(ref).catch(() => []), deadline]);
      if (detours === 'timeout' || detours.length === 0) return;
      for (const step of soonSteps) {
        const stepRef = refFor(step) ?? ref;
        const marks = legSkips(detours, stepRef, step.stops?.length ?? 0);
        if (marks) step.skipped = marks;
        const alert = detourAffectingLeg(detours, stepRef);
        if (alert) {
          alertDisruptions.set(step, 'out');
          detourAlerts.set(step, alert);
        } else if (marks?.stops) {
          // Only passing them: the ride still gets there, but the rider sees which stops are missed.
          const names = marks.stops.map((index) => step.stops?.[index]?.name).filter((name): name is string => !!name);
          const vehicles = gpsDetourMode(stepRef.agencyId) === 'bus' ? 'Buses' : 'Trains';
          detourAlerts.set(step, {
            id: `skips-${stepRef.agencyId}-${stepRef.routeId}`,
            header: `${vehicles} aren't stopping at ${names.join(', ')} right now`,
            description: "This ride still gets you where you're going.",
            label: 'Skipping stops',
            warning: false,
            upcoming: false,
          });
        }
      }
    }),
    ...[...lines.values()].map(async ({ ref, steps }) => {
      const alerts = await Promise.race([alertsFor(ref).catch(() => []), deadline]);
      if (alerts === 'timeout' || alerts.length === 0) return;
      for (const step of steps) {
        const stepRef = refFor(step) ?? ref;
        const affecting = alerts.filter((alert) => alertAffectsLeg(alert, step, stepRef));
        const soon = Date.parse(step.from.time) <= nowMs + UNPLANNED_LOOKAHEAD_MS;
        const disruptions = affecting.filter((alert) => soon || /^planned/i.test(alert.mtaType ?? '')).map(alertDisruption);
        if (disruptions.includes('out')) alertDisruptions.set(step, 'out');
        // A detour found it out already: delays don't make it any less so.
        else if (disruptions.includes('delayed') && alertDisruptions.get(step) !== 'out') alertDisruptions.set(step, 'delayed');
        // Labeled as in effect: by the ride's time it is, even if it starts later today.
        const legAlerts: LegAlert[] = affecting
          .map(({ id, header, description, kind, mtaType }) => ({ id, header, description, ...alertLabel(kind, false, mtaType), upcoming: false }));
        if (legAlerts.length > 0) step.alerts = legAlerts;
      }
    }),
  ]);
  // The detour first: it's what's happening on the ride right now.
  for (const [step, alert] of detourAlerts) step.alerts = [alert, ...(step.alerts ?? [])];
  if (timer) clearTimeout(timer);
  for (const itinerary of itineraries) addConnections(itinerary.steps);
  return itineraries;
}
