import type { Point } from './mapGeometry';

/** The fixed demo catalog's own ids, used by Recents/Favorites/the trip-planner's illustrative scenarios and kept as an exhaustive union so `routeById`/`routeColors` stay safely indexable. A dynamically-discovered nearby route (nearbyTransit.ts) is a different, wider id shape — see `RouteDetail.id`. */
export type RouteId = 'ronkonkoma' | 's1' | 'e' | '51' | '7' | 'n4';

export const routeColors: Record<RouteId, string> = {
  ronkonkoma: '#a625a9',
  // Buses use their agency's color, as the backend shows them (firebase/functions/src/routeColors.ts).
  s1: '#c63f49',
  e: '#0139a6',
  '51': '#c63f49',
  '7': '#a625a9',
  n4: '#257489',
};

export type TransitDirection = {
  direction: string;
  live: boolean;
  minutes: number;
  /** Fallback station for routes with no `liveSource` (always static), or before a `liveSource` route's first successful poll. Routes with a `liveSource` get this overwritten with whichever real stop is actually nearest the rider right now (applyRouteLive, via TransitLiveContext's nearest-stop lookup) — not fixed to this hand-picked station. */
  stopName: string;
  /** The real nearest stop's own id (matches a RouteGeometry stop's `stopId`) — set alongside `stopName` once a `liveSource` route's nearest-stop lookup resolves, so callers can match it against real route geometry by id rather than by display name. Absent for routes with no `liveSource`, or before the first successful lookup. */
  stopId?: string;
  /** Straight-line meters from the rider to `stopId`, when the backend reported it. */
  distanceMeters?: number;
  /** Where `stopId` is, when the backend reported it (set and cleared together with `stopId`), so its walk is drawn without a lookup. */
  stopLat?: number;
  stopLon?: number;
  /** Stops this direction still serves after `stopId` (0 at the end of the line), when known. */
  stopsAhead?: number;
  /** The way this direction runs end to end, in degrees clockwise from north, when the backend said. */
  heading?: number;
  /** True when this route has a `liveSource` but real data hasn't loaded (or failed to) — `minutes`/`live` are stale placeholders in that case and shouldn't be shown; UI should show a loading/unavailable state instead. Absent for routes with no `liveSource` (always-static, `minutes` is legitimate illustrative data). */
  unavailable?: boolean;
};

/**
 * Beyond this gap between the two directions' stops, the rider is clearly at one end of the line
 * (a Staten Island Ferry terminal, say), so the direction leaving from the near end comes first.
 * Smaller gaps are just the two sides of one street or station.
 */
const DIRECTION_STOPS_APART_METERS = 800;
/** A direction this close to its last stop is one the rider is unlikely to board. */
const NEAR_LINE_END_FRACTION = 0.25;
const NEAR_LINE_END_STOPS = 2;

/**
 * Which direction a card or route page should open on, or null to keep the usual order:
 * - the one leaving from the clearly nearer stop (ferry terminals), else
 * - the one with the line still ahead, when the other is at or near its last stop — at Whitehall
 *   St, the 1 heading uptown rather than the one stop left to South Ferry.
 */
export function preferredDirectionIndex(directions: readonly TransitDirection[]): 0 | 1 | null {
  const [first, second] = directions;
  if (!first || !second) return null;
  if (first.distanceMeters != null && second.distanceMeters != null && Math.abs(first.distanceMeters - second.distanceMeters) >= DIRECTION_STOPS_APART_METERS) {
    return first.distanceMeters < second.distanceMeters ? 0 : 1;
  }
  if (first.stopsAhead == null || second.stopsAhead == null) return null;
  const nearEnd = (ahead: number, other: number) => ahead < other && ahead <= Math.max(NEAR_LINE_END_STOPS, (ahead + other) * NEAR_LINE_END_FRACTION);
  if (nearEnd(first.stopsAhead, second.stopsAhead)) return 1;
  if (nearEnd(second.stopsAhead, first.stopsAhead)) return 0;
  return null;
}

type Compass = 'north' | 'south' | 'east' | 'west';
const compassOf = (direction: string): Compass | null => {
  const match = /\b(north|south|east|west)bound\b|^(uptown|downtown)\b/i.exec(direction);
  const word = (match?.[1] ?? match?.[2])?.toLowerCase();
  return word === 'uptown' ? 'north' : word === 'downtown' ? 'south' : (word as Compass | undefined) ?? null;
};

// Subway platforms end in N or S, which is how the MTA signs them: N is uptown. That side goes left
// everywhere it's also the north or west side of the map, which is nearly the whole system (the 1
// in Manhattan, the L, the 4 along Eastern Parkway). These few run the other way.
/** Lines whose N direction runs east their whole length: to Flushing, and to Jamaica. */
const EASTBOUND_NORTH_LINES = new Set(['7', '7X', 'J', 'Z']);
/** Queens Boulevard and Archer Av stations, where the E, F, M and R's N direction runs east to Jamaica or Forest Hills. */
const QUEENS_BOULEVARD_STOP = /^(?:G(?:0[5-9]|1\d|2[01])|F0[1-7]|B04)[NS]$/;
const QUEENS_BOULEVARD_LINES = new Set(['E', 'F', 'FX', 'M', 'R']);

/** Whether a subway line's directions at these platforms are right-to-left of the map; null when they aren't subway platforms. */
function isSubwayReversed(routeId: string, directions: readonly TransitDirection[]): boolean | null {
  const [first, second] = directions;
  const side = /[NS]$/.exec(first?.stopId ?? '')?.[0];
  const other = /[NS]$/.exec(second?.stopId ?? '')?.[0];
  if (!side && !other) return null;
  const firstIsNorth = side ? side === 'N' : other === 'S';
  const northRunsEast = EASTBOUND_NORTH_LINES.has(routeId)
    || (QUEENS_BOULEVARD_LINES.has(routeId) && QUEENS_BOULEVARD_STOP.test(first?.stopId ?? second?.stopId ?? ''));
  return firstIsNorth === northRunsEast;
}

/**
 * Turned this far, the compass puts Manhattan's avenues (29 degrees east of north) and the lines
 * beyond them (to New Haven) with north, and Long Island's lines with east.
 */
const GRID_DEGREES = 15;

/** Whether a heading is one that goes on the left: up the map, or to its west. */
function headsLeft(heading: number): boolean {
  const turned = ((heading - GRID_DEGREES + 45) % 360 + 360) % 360;
  // 0-90 north, 90-180 east, 180-270 south, 270-360 west.
  return turned < 90 || turned >= 270;
}

/**
 * Whether a two-way route's directions are in the wrong order: by their compass names, else by the
 * subway platforms they leave from, else by the way they run. Riders read west as
 * left and east as right, like a map; and north comes first, like reading a map top-down.
 */
function isCompassReversed(directions: readonly TransitDirection[], liveSource: LiveSource | undefined): boolean {
  const [first, second] = directions;
  if (!first || !second) return false;
  const [firstCompass, secondCompass] = [compassOf(first.direction), compassOf(second.direction)];
  if (!firstCompass || !secondCompass) {
    const subway = liveSource?.agencyId === 'subway' ? isSubwayReversed(liveSource.routeId, directions) : null;
    if (subway !== null) return subway;
    const heading = first.heading ?? (second.heading === undefined ? undefined : second.heading + 180);
    return heading !== undefined && !headsLeft(heading);
  }
  const pair = `${firstCompass}-${secondCompass}`;
  return pair === 'east-west' || pair === 'south-north';
}

/**
 * `route` with its westbound or uptown direction first (left) and its eastbound or downtown one
 * second (right), where that's known. Everything tied to a `directions`
 * index moves with it: which one is GTFS direction 1, which way `stops` is authored, and each
 * direction's predictions.
 */
export function compassOrdered<T extends RouteDetail>(route: T): T {
  if (!isCompassReversed(route.directions, route.liveSource)) return route;
  const [first, second] = route.directions as readonly [TransitDirection, TransitDirection];
  return {
    ...route,
    directions: [second, first],
    ...(route.liveSource ? { liveSource: { ...route.liveSource, direction1Index: route.liveSource.direction1Index === 0 ? 1 : 0 } } : {}),
    ...(route.stops ? { stopsDirectionIndex: (route.stopsDirectionIndex ?? 0) === 0 ? 1 : 0 } : {}),
    ...(route.reversePredictions ? { predictions: route.reversePredictions, reversePredictions: route.predictions } : {}),
  };
}

export type RoutePrediction = {
  live: boolean;
  minutes: number;
  /** This specific trip's real LIRR peak/off-peak classification, when live data provided one — absent for the static mock predictions and for agencies without fare tiers. */
  peakOffpeak?: boolean | null;
  /** Minutes a tracked trip is running behind its timetable (negative: ahead); null or absent when unknown or not tracked. */
  delayMinutes?: number | null;
  /** Where this trip ends, when known: some of a direction's trips stop short of its usual terminal. */
  headsign?: string | null;
  /** Exact producer/timetable identity retained for Route View GO; absent means schedule-only. */
  tripId?: string; serviceDate?: string; startTime?: string; stopId?: string; stopSequence?: number; directionId?: number;
  departureTime?: string;
  /** Minutes from this departure's stop to each one after it, by stop id; absent when not known. */
  stopMinutes?: Readonly<Record<string, number>>;
};

/**
 * Minutes from the first of `stops` to each, for one departure: its own times where known, else the
 * line's usual minutes apart (`offsetMinutes`), which are one sample trip's.
 */
export function rideMinutes(stops: readonly { stopId?: string; offsetMinutes: number }[], stopMinutes?: Readonly<Record<string, number>>): number[] {
  const minutes: number[] = [];
  stops.forEach((stop, index) => {
    if (index === 0) {
      minutes.push(0);
      return;
    }
    const own = stop.stopId === undefined ? undefined : stopMinutes?.[stop.stopId];
    const before = minutes[index - 1]!;
    minutes.push(own === undefined ? before + Math.max(0, stop.offsetMinutes - stops[index - 1]!.offsetMinutes) : Math.max(before, own));
  });
  return minutes;
}

/**
 * Which of `stops` (the first is where it leaves from) a departure calls at: an express passes some,
 * and a branch's train never reaches others. All of them when its stops aren't known.
 */
export function makesStops(stops: readonly { stopId?: string }[], stopMinutes?: Readonly<Record<string, number>>): boolean[] {
  const calls = stops.map((stop, index) => index === 0 || (stop.stopId !== undefined && stopMinutes?.[stop.stopId] !== undefined));
  const matched = calls.filter(Boolean).length - 1;
  // Few of its stops are in the list at all: the ids aren't the list's, so they say nothing.
  return stopMinutes && matched > 0 && matched >= Object.keys(stopMinutes).length / 2 ? calls : stops.map(() => true);
}

/**
 * A departure's own end stop, when it isn't the direction's usual one (an S76 ending at Clove Rd
 * rather than Oakwood): its time card says so. Null when it goes the usual way, or isn't known.
 */
export function differentEndStop(prediction: { headsign?: string | null }, usualDestination: string): string | null {
  const own = prediction.headsign?.trim();
  if (!own) return null;
  const simplify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const usual = simplify(usualDestination);
  const mine = simplify(own);
  // "Penn Station" and "New York Penn Station" are the same terminal.
  return !usual || mine === usual || mine.includes(usual) || usual.includes(mine) ? null : own;
}

/**
 * One service alert on a route (delays, detours, suspensions, planned work), in effect now or
 * starting soon. `label`, `warning` and `upcoming` are absent from functions deployed before them.
 */
export type ServiceAlert = {
  id: string;
  header: string;
  description: string | null;
  /** A short name for it: "Detour in effect", "Upcoming service change". */
  label?: string;
  /** Disrupts service now, so it's shown in warning yellow; otherwise neutral. */
  warning?: boolean;
  upcoming?: boolean;
  /** When the agency posted or last updated it (ms); null or absent when the feed doesn't say. */
  postedAt?: number | null;
};

export function minuteLabel(minutes: number): string {
  return minutes === 1 ? 'minute' : 'minutes';
}

/**
 * A direction named by its destination only: "Westbound to Penn Station" -> "Penn Station",
 * "Toward Patchogue" -> "Patchogue". Riders read the last stop; compass/relative words add noise.
 */
export function directionDestination(direction: string): string {
  return direction
    .replace(/^(?:(?:westbound|eastbound|northbound|southbound|uptown|downtown|inbound|outbound)\s+)?(?:to|toward|towards)\s+/i, '')
    .trim();
}

/** Departures at least this far away read as a clock time ("5:00 PM"), not a long countdown. */
export const CLOCK_TIME_THRESHOLD_MINUTES = 60;

export type DepartureDisplay = { value: string; unit: string; accessibility: string };

/**
 * How a departure's countdown is shown on tiles and cards: whole minutes from `0` (leaving now,
 * never a "Due" label), or the clock time once it's CLOCK_TIME_THRESHOLD_MINUTES or more away.
 */
export function departureDisplay(minutes: number, now: Date = new Date()): DepartureDisplay {
  const wait = Math.max(0, Math.round(minutes));
  if (wait >= CLOCK_TIME_THRESHOLD_MINUTES) {
    const [time = '', period = ''] = formatClockTime(now.getHours() * 60 + now.getMinutes() + wait).split(' ');
    return { value: time, unit: period, accessibility: `at ${time} ${period}` };
  }
  return { value: String(wait), unit: minuteLabel(wait), accessibility: `${wait} ${minuteLabel(wait)}` };
}

export type RouteStop = {
  name: string;
  /** Minutes after the route's first stop — real GTFS hop durations for the LIRR branch, approximate for the mock bus/subway routes. */
  offsetMinutes: number;
};

/**
 * Where a route's live data comes from, and which `directions` index corresponds to GTFS
 * direction_id 1 (the other index is implicitly direction_id 0) — a discriminated union
 * One shape for every agency — the backend's gtfsAgencies.ts is what actually knows that LIRR
 * has one stop_id per physical station while subway gives each direction its own
 * platform-level stop_id; the client doesn't need to care, it just always passes two stop ids
 * (the same one twice for agencies like LIRR where direction doesn't change the stop_id).
 * Routes with no live feed wired up omit this entirely.
 *
 * `direction1StopId`/`direction0StopId` here are only the *fallback* station — used for the
 * very first poll and if the nearest-stop lookup ever fails — not a fixed station. Every poll,
 * TransitLiveContext resolves whichever stop on this route is actually nearest the rider's
 * current location, independently for each direction (getNearestRouteStop), and fetches live
 * data for those instead, so the card follows the rider as they move rather than always
 * anchoring here.
 */
export type LiveSource = {
  /** Mirrors the backend's AgencyId (firebase/functions/src/gtfsAgencies.ts). */
  agencyId: 'lirr' | 'metronorth' | 'subway' | 'nice' | 'suffolk' | 'bx' | 'bk' | 'mn' | 'qn' | 'si' | 'busco' | 'nycferry' | 'siferry' | 'path' | 'njtrail' | 'njtbus';
  routeId: string;
  direction1StopId: string;
  direction0StopId: string;
  /** Which `directions` index is GTFS direction_id 1 (the other index is implicitly direction_id 0). */
  direction1Index: 0 | 1;
  /**
   * A fixed point to resolve the nearest stop from instead of the rider's location: set when a
   * line is opened from a stop in route view (a stop row or transfer badge), so it stays at that stop.
   */
  anchor?: { latitude: number; longitude: number };
};

export type RouteDetail = {
  agency: string;
  alert: string;
  color: string;
  destination: string;
  direction: string;
  directions: readonly [TransitDirection, TransitDirection];
  /** A demo-catalog `RouteId` for the entries below, or a dynamically-discovered route's synthesized `${agencyId}:${routeId}` (nearbyTransit.ts) — anywhere this flows into a pinned/favorited id list or a live-status lookup key, the wider `string` type is used instead of `RouteId` specifically so both kinds work the same way. */
  id: string;
  /** See routes.txt/stops.txt in firebase/functions/static_data/{lirr,subway} for valid IDs. */
  liveSource?: LiveSource;
  /** Set by applyRouteLive for routes with a `liveSource`: whether real data has loaded, is still loading, or failed. Absent for routes with no `liveSource` (always static, nothing to load). */
  liveStatus?: 'loading' | 'loaded' | 'error';
  /**
   * `mapLabels`/`mapPath`/`mapStops`/`stops`/`stopsDirectionIndex` are the hand-authored
   * illustrative map/timeline — only ever actually rendered for a route with no `liveSource`
   * (RouteDetailView falls through to the real backend-derived map/geometry otherwise). Set on
   * every entry in the demo catalog below (even ones with a `liveSource`, as leftover
   * placeholder data from before real geometry existed); omitted for dynamically-discovered
   * nearby routes (nearbyTransit.ts), which have no hand-authored illustrative data at all —
   * they always have a `liveSource`, so it's never actually needed.
   */
  mapLabels?: readonly string[];
  /** Route line in map world coordinates. */
  mapPath?: readonly Point[];
  /** Index into `mapPath` for each entry of `mapLabels`. */
  mapStops?: readonly number[];
  predictions: readonly RoutePrediction[];
  /** MTA service alerts in effect on this route, from its last live update; absent before one, or for agencies the alert feed doesn't cover. */
  serviceAlerts?: readonly ServiceAlert[];
  /** Real live predictions for the reverse direction (directions[1]). Routes with a `liveSource` always set this (possibly to an empty array — see applyRouteLive), so the illustrative synthetic estimate is only ever used for routes with no `liveSource` at all. */
  reversePredictions?: readonly RoutePrediction[];
  routeName: string;
  shortName: string;
  stops?: readonly RouteStop[];
  /** Which `directions` index `stops` is authored in chronological (departs-first) order for — the other direction's "Route stops" list is shown reversed, re-anchored from its own end. Defaults to 0. */
  stopsDirectionIndex?: 0 | 1;
};

const catalogRoutes: readonly RouteDetail[] = [
  {
    // Internal key only (used for pins/favorites/tests) — the real branch is Port
    // Jefferson, not Ronkonkoma; see firebase/functions/static_data/lirr/routes.txt.
    id: 'ronkonkoma',
    agency: 'LIRR',
    shortName: 'PJ',
    routeName: 'Port Jefferson Branch',
    color: routeColors.ronkonkoma,
    direction: 'Westbound',
    destination: 'Penn Station',
    // route_id "10", stop_id "14" (Stony Brook); direction_id 1 = toward Penn Station = directions[0].
    liveSource: { agencyId: 'lirr', routeId: '10', direction1StopId: '14', direction0StopId: '14', direction1Index: 0 },
    directions: [
      { direction: 'Westbound to Penn Station', stopName: 'Stony Brook Station', minutes: 18, live: true },
      { direction: 'Eastbound to Port Jefferson', stopName: 'Stony Brook Station', minutes: 26, live: false },
    ],
    predictions: [
      { minutes: 4, live: true },
      { minutes: 18, live: false },
      { minutes: 34, live: true },
    ],
    // Full real branch (Penn Station through Port Jefferson), not just the Stony
    // Brook-local segment — matches firebase/functions/static_data/lirr's actual station order, so
    // this reads correctly for a rider boarding anywhere on the branch. offsetMinutes are
    // real GTFS inter-station durations (firebase/functions/static_data/lirr/stop_times.txt) chained
    // end to end — not one single real trip_id (LIRR splits some trips at Huntington,
    // electric/diesel), but every hop length is real. scheduleStopsFromNow() below projects
    // these onto the actual current time so "Route stops" tracks real time instead of a
    // fixed baked-in schedule.
    mapLabels: ['Penn Station', 'Woodside', 'Forest Hills', 'Kew Gardens', 'Jamaica', 'Elmont-UBS Arena', 'New Hyde Park', 'Merillon Avenue', 'Mineola', 'Carle Place', 'Westbury', 'Hicksville', 'Syosset', 'Cold Spring Harbor', 'Huntington', 'Greenlawn', 'Northport', 'Kings Park', 'Smithtown', 'St. James', 'Stony Brook', 'Port Jefferson'],
    mapPath: Array.from({ length: 22 }, (_, i) => [980 - i * 46, 460 + (i % 2 === 0 ? 10 : -10)] as Point),
    mapStops: Array.from({ length: 22 }, (_, i) => i),
    stops: [
      { name: 'Penn Station', offsetMinutes: 0 },
      { name: 'Woodside', offsetMinutes: 10 },
      { name: 'Forest Hills', offsetMinutes: 15 },
      { name: 'Kew Gardens', offsetMinutes: 17 },
      { name: 'Jamaica', offsetMinutes: 22 },
      { name: 'Elmont-UBS Arena', offsetMinutes: 32 },
      { name: 'New Hyde Park', offsetMinutes: 35 },
      { name: 'Merillon Avenue', offsetMinutes: 38 },
      { name: 'Mineola', offsetMinutes: 40 },
      { name: 'Carle Place', offsetMinutes: 43 },
      { name: 'Westbury', offsetMinutes: 46 },
      { name: 'Hicksville', offsetMinutes: 51 },
      { name: 'Syosset', offsetMinutes: 58 },
      { name: 'Cold Spring Harbor', offsetMinutes: 64 },
      { name: 'Huntington', offsetMinutes: 70 },
      { name: 'Greenlawn', offsetMinutes: 75 },
      { name: 'Northport', offsetMinutes: 80 },
      { name: 'Kings Park', offsetMinutes: 90 },
      { name: 'Smithtown', offsetMinutes: 99 },
      { name: 'St. James', offsetMinutes: 105 },
      { name: 'Stony Brook', offsetMinutes: 111 },
      { name: 'Port Jefferson', offsetMinutes: 123 },
    ],
    // These stops are authored Penn Station -> Port Jefferson, matching real GTFS order and
    // the real map's dynamically-fetched geometry (see routeGeometry.ts) — that's
    // directions[1] (Eastbound to Port Jefferson), not directions[0] like every other route here.
    stopsDirectionIndex: 1,
    alert: 'No delays reported on this route.',
  },
  {
    id: 's1',
    agency: 'Suffolk County Transit',
    shortName: 'S1',
    routeName: 'S1',
    color: routeColors.s1,
    direction: 'Northbound',
    destination: 'Halesite',
    // route_id "6859" ("01 - Amityville RR to Halesite"); direction_id 1 = toward Halesite =
    // directions[0]. Stop pair is Huntington LIRR's two direction-specific stop_ids (this
    // agency has no parent_station linking a stop to its opposite-direction twin, so the
    // dynamic nearest-stop lookup always falls back to this fixed pair — see gtfsAgencies.ts).
    liveSource: { agencyId: 'suffolk', routeId: '6859', direction1StopId: '11420858', direction0StopId: '11259869', direction1Index: 0 },
    directions: [
      { direction: 'Northbound to Halesite', stopName: 'Huntington LIRR', minutes: 6, live: true },
      { direction: 'Southbound to Amityville', stopName: 'Huntington LIRR', minutes: 14, live: false },
    ],
    predictions: [
      { minutes: 6, live: true },
      { minutes: 14, live: false },
      { minutes: 28, live: true },
    ],
    mapLabels: ['Amityville', 'North Babylon', 'Deer Park', 'Dix Hills', 'Halesite'],
    mapPath: [[240, 1380], [250, 1200], [270, 980], [300, 760], [322, 560], [330, 395], [312, 290]],
    mapStops: [0, 1, 2, 4, 6],
    stops: [
      { name: 'Amityville Station', offsetMinutes: 0 },
      { name: 'North Babylon', offsetMinutes: 9 },
      { name: 'Deer Park Ave', offsetMinutes: 17 },
      { name: 'Dix Hills', offsetMinutes: 28 },
      { name: 'Halesite', offsetMinutes: 41 },
    ],
    alert: 'Minor traffic delays near Deer Park Avenue.',
  },
  {
    id: 'e',
    agency: 'MTA Subway',
    shortName: 'E',
    routeName: 'E Train',
    color: routeColors.e,
    direction: 'Downtown',
    destination: 'World Trade Center',
    // route_id "E"; G06S/G06N are Sutphin Blvd-Archer Av's two platform-level stop_ids
    // (direction is read from which platform a trip stops at, not GTFS direction_id — see
    // firebase/functions/src/subwaySchedule.ts).
    liveSource: { agencyId: 'subway', routeId: 'E', direction1StopId: 'G06S', direction0StopId: 'G06N', direction1Index: 0 },
    directions: [
      { direction: 'Downtown to World Trade Center', stopName: 'Sutphin Blvd–Archer Av', minutes: 4, live: true },
      { direction: 'Uptown to Jamaica Center', stopName: 'Sutphin Blvd–Archer Av', minutes: 11, live: false },
    ],
    predictions: [
      { minutes: 4, live: true },
      { minutes: 11, live: false },
      { minutes: 19, live: true },
    ],
    mapLabels: ['Jamaica Center', 'Sutphin Blvd', 'Queens Plaza', '42 St', 'World Trade Center'],
    mapPath: [[1000, 1060], [850, 1090], [700, 1120], [580, 1145], [460, 1170], [240, 1215], [40, 1232]],
    mapStops: [0, 1, 2, 4, 6],
    stops: [
      { name: 'Jamaica Center', offsetMinutes: 0 },
      { name: 'Sutphin Blvd–Archer Av', offsetMinutes: 4 },
      { name: 'Queens Plaza', offsetMinutes: 21 },
      { name: '42 St–Port Authority', offsetMinutes: 32 },
      { name: 'World Trade Center', offsetMinutes: 45 },
    ],
    alert: 'No delays reported on this route.',
  },
  {
    id: '51',
    agency: 'Suffolk County Transit',
    shortName: '51',
    routeName: 'Route 51',
    color: routeColors['51'],
    direction: 'Eastbound',
    destination: 'Patchogue',
    // route_id "6868" ("51 - Patchogue RR to Port Jefferson Station"); direction_id 1 = toward
    // Patchogue = directions[0]. Stop pair is Stony Brook LIRR's two direction-specific
    // stop_ids (see s1's liveSource comment above for why this is a fixed pair, not dynamic).
    liveSource: { agencyId: 'suffolk', routeId: '6868', direction1StopId: '11283786', direction0StopId: '11283946', direction1Index: 0 },
    directions: [
      { direction: 'Eastbound to Patchogue', stopName: 'Stony Brook LIRR', minutes: 9, live: true },
      { direction: 'Westbound to Port Jefferson', stopName: 'Stony Brook LIRR', minutes: 22, live: false },
    ],
    predictions: [
      { minutes: 9, live: true },
      { minutes: 22, live: false },
      { minutes: 38, live: true },
    ],
    mapLabels: ['Port Jefferson', 'Stony Brook', 'Centereach', 'Holbrook', 'Patchogue'],
    mapPath: [[980, 354], [880, 372], [760, 405], [612, 430], [590, 500], [545, 530], [450, 560], [435, 700], [475, 822], [600, 835], [640, 900], [652, 1080], [660, 1250], [666, 1380]],
    mapStops: [0, 7, 11, 12, 13],
    stops: [
      { name: 'Port Jefferson Station', offsetMinutes: 0 },
      { name: 'Stony Brook University', offsetMinutes: 13 },
      { name: 'Centereach Mall', offsetMinutes: 30 },
      { name: 'Holbrook', offsetMinutes: 43 },
      { name: 'Patchogue Station', offsetMinutes: 59 },
    ],
    alert: 'No delays reported on this route.',
  },
  {
    id: '7',
    agency: 'MTA Subway',
    shortName: '7',
    routeName: '7 Train',
    color: routeColors['7'],
    direction: 'Westbound',
    destination: '34 St–Hudson Yards',
    // route_id "7"; 701S/701N are Flushing-Main St's two platform-level stop_ids. 701N trips
    // are arrivals terminating at Flushing (there's no "departing toward Flushing" from
    // Flushing itself), so the eastbound tab's live predictions are really "next train
    // arriving" rather than "next train departing" — see firebase/functions/src/subwaySchedule.ts.
    liveSource: { agencyId: 'subway', routeId: '7', direction1StopId: '701S', direction0StopId: '701N', direction1Index: 0 },
    directions: [
      { direction: 'Westbound to Hudson Yards', stopName: 'Flushing–Main St', minutes: 3, live: true },
      // Was "Times Sq–42 St" — corrected to match the live feed, which is for Flushing-Main
      // St specifically (both directions share one representative stop, same as the e route).
      { direction: 'Eastbound to Flushing', stopName: 'Flushing–Main St', minutes: 8, live: false },
    ],
    predictions: [
      { minutes: 3, live: true },
      { minutes: 8, live: false },
      { minutes: 15, live: true },
    ],
    mapLabels: ['Flushing', 'Jackson Hts', 'Queensboro Plaza', 'Times Sq', 'Hudson Yards'],
    mapPath: [[1000, 990], [820, 1000], [652, 1020], [450, 1060], [270, 1080], [0, 1100]],
    mapStops: [0, 1, 3, 4, 5],
    stops: [
      { name: 'Flushing–Main St', offsetMinutes: 0 },
      { name: 'Jackson Hts–Roosevelt Av', offsetMinutes: 14 },
      { name: 'Queensboro Plaza', offsetMinutes: 24 },
      { name: 'Times Sq–42 St', offsetMinutes: 36 },
      { name: '34 St–Hudson Yards', offsetMinutes: 40 },
    ],
    alert: 'No delays reported on this route.',
  },
  {
    id: 'n4',
    agency: 'NICE Bus',
    shortName: 'N4',
    routeName: 'N4 Merrick Rd Local',
    color: routeColors.n4,
    direction: 'Eastbound',
    destination: 'Freeport',
    // route_id "n4" ("Merrick Rd Local"); direction_id 1 = toward Freeport = directions[0].
    // Stop pair is Central Av/Merrick's two direction-specific stop_ids (this agency has no
    // parent_station linking a stop to its opposite-direction twin, so the dynamic
    // nearest-stop lookup always falls back to this fixed pair — see gtfsAgencies.ts).
    liveSource: { agencyId: 'nice', routeId: 'n4', direction1StopId: '2004', direction0StopId: '4538', direction1Index: 0 },
    directions: [
      { direction: 'Eastbound to Freeport', stopName: 'Central Av / Merrick', minutes: 8, live: true },
      { direction: 'Westbound to Jamaica', stopName: 'Central Av / Merrick', minutes: 19, live: false },
    ],
    predictions: [
      { minutes: 8, live: true },
      { minutes: 19, live: false },
      { minutes: 34, live: true },
    ],
    // Real stops along the real route (gtfsDiscovery.ts's getRouteGeometry), not a separate
    // hand-picked illustrative list — offsetMinutes are the real GTFS-derived durations.
    mapLabels: ['158 St / Archer Bus Term', 'Springfield Bl / Merrick', 'Central Av / Merrick', 'Long Beach Rd / Merrick', 'Freeport Sta / North'],
    mapPath: [[980, 500], [820, 560], [660, 620], [480, 700], [300, 780]],
    mapStops: [0, 1, 2, 3, 4],
    stops: [
      { name: '158 St / Archer Bus Term', offsetMinutes: 0 },
      { name: 'Springfield Bl / Merrick', offsetMinutes: 16 },
      { name: 'Central Av / Merrick', offsetMinutes: 28 },
      { name: 'Long Beach Rd / Merrick', offsetMinutes: 43 },
      { name: 'Freeport Sta / North', offsetMinutes: 57 },
    ],
    alert: 'No delays reported on this route.',
  },
] as const;

/** The catalog, with compass-named directions in map order (west before east, north before south). */
export const routes: readonly RouteDetail[] = catalogRoutes.map(compassOrdered);

export const routeById = Object.fromEntries(
  routes.map((route) => [route.id, route]),
) as Record<RouteId, RouteDetail>;

export const allNearbyRoutes = [
  routeById.ronkonkoma,
  routeById.e,
  routeById.s1,
  routeById['7'],
  routeById['51'],
  routeById.n4,
] as const;

/** What Route Results looks for: Best weighs time, transfers, walking and fare together (bestScore). */
export type RoutePreference = 'best' | 'fastest' | 'transfers' | 'walking' | 'cheapest';
export type TripTimeChoice =
  | { mode: 'now' }
  /** `date`: the New York day ("2026-10-29") it's for; without one, the clock time's next occurrence. */
  | { mode: 'depart' | 'arrive'; minutes: number; date?: string };

const MINUTES_PER_DAY = 24 * 60;

function wrapMinutes(minutes: number) {
  return ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export function formatClockTime(minutes: number) {
  const wrapped = wrapMinutes(minutes);
  const hours = Math.floor(wrapped / 60);
  const period = hours >= 12 ? 'PM' : 'AM';
  return `${hours % 12 || 12}:${String(wrapped % 60).padStart(2, '0')} ${period}`;
}

export function formatTripTimeChoice(choice: TripTimeChoice) {
  if (choice.mode === 'now') return 'Leave now';
  return `${choice.mode === 'depart' ? 'Leave' : 'Arrive by'} ${formatClockTime(choice.minutes)}`;
}

export type ScheduledStop = { name: string; time: string };

/**
 * `route.stops` in the order a rider traveling in `directionIndex` actually passes them —
 * reversed and re-anchored from the route's own authored order (`stopsDirectionIndex`,
 * default 0) when showing the opposite direction. Without this, a route's "Route stops" list
 * would always read in one fixed physical order regardless of which direction is selected,
 * which is backwards for the other direction (e.g. showing the origin as the final stop).
 */
export function stopsForDirection(
  route: Pick<RouteDetail, 'stops' | 'stopsDirectionIndex'>,
  directionIndex: number,
): readonly RouteStop[] {
  const stops = route.stops ?? [];
  const naturalIndex = route.stopsDirectionIndex ?? 0;
  if (directionIndex === naturalIndex) return stops;
  const total = stops[stops.length - 1]?.offsetMinutes ?? 0;
  return [...stops].reverse().map((stop) => ({ name: stop.name, offsetMinutes: total - stop.offsetMinutes }));
}

/**
 * Projects a (direction-ordered) stop list's relative offsets onto actual wall-clock time,
 * anchored so `anchorStopName` (the rider's actual nearest station — not necessarily the
 * route's first stop) is reached `leadMinutes` from now, the same countdown already shown on
 * the card. Every other stop's time is derived from its own static offset relative to that
 * anchor. Anchoring at `stops[0]` instead (the old behavior) was wrong for any rider not at the
 * route's origin terminal — e.g. a rider near Huntington on the Port Jefferson Branch would see
 * the whole schedule shifted by Huntington's ~70-minute offset from Penn Station, since
 * `leadMinutes` (time to Huntington) was being applied as if it were time to Penn Station
 * instead. Falls back to `stops[0]` if `anchorStopName` doesn't match any stop (e.g. it hasn't
 * resolved yet, or this route has no dynamic stop at all) — functionally the old behavior.
 */
export function scheduleStopsFromNow(
  stops: readonly RouteStop[],
  nowMinutes: number,
  leadMinutes: number,
  anchorStopName?: string,
): readonly ScheduledStop[] {
  const anchorStop = (anchorStopName ? stops.find((stop) => stop.name === anchorStopName) : undefined) ?? stops[0];
  const anchorOffset = anchorStop?.offsetMinutes ?? 0;
  const anchor = nowMinutes + leadMinutes - anchorOffset;
  return stops.map((stop) => ({ name: stop.name, time: formatClockTime(anchor + stop.offsetMinutes) }));
}
