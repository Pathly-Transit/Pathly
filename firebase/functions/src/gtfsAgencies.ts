/**
 * One entry per transit agency this backend knows how to talk to. Adding a new GTFS + GTFS-RT
 * agency (Metro-North) is meant to be: drop its static data into static_data/<dataDir>, add a
 * config entry here, done — no new files. The rest of the backend
 * (gtfsStaticData/gtfsRealtime/gtfsStatus/gtfsSchedule/gtfsDiscovery) reads every agency
 * through this same config, not agency-specific code paths.
 *
 * MTA Bus Time also publishes GTFS-RT (alongside its SIRI API), so the city buses fit the same
 * model: one entry per published borough feed, all sharing Bus Time's system-wide live feed.
 */

import type { GtfsSnapshotLimits } from './gtfsSnapshots';
import { njtUrl } from './njTransitApi';

export type AgencyId = 'lirr' | 'metronorth' | 'subway' | 'nice' | 'suffolk' | BusAgencyId | 'nycferry' | 'siferry' | 'path' | 'njtrail' | 'njtbus';
/** NYC Transit's five borough bus feeds and MTA Bus Company: one agency per published feed. */
export type BusAgencyId = 'bx' | 'bk' | 'mn' | 'qn' | 'si' | 'busco';
export const MTA_BUS_AGENCY_IDS: readonly BusAgencyId[] = ['bx', 'bk', 'mn', 'qn', 'si', 'busco'];

/** One GTFS-RT feed to fetch and merge in — most agencies need just one (an agency-wide feed that already bundles trip updates and vehicle positions); Swiftly-hosted agencies publish those as two separate feeds instead. */
export type FeedRequest = {
  url: string;
  headers?: Record<string, string>;
};

/** A latitude/longitude rectangle. */
export type StopBounds = { south: number; north: number; west: number; east: number };

export type AgencyConfig = {
  id: AgencyId;
  displayName: string;
  /** Subdirectory under firebase/functions/static_data/. */
  dataDir: string;
  /** Official static GTFS ZIP refreshed into Cloud Storage by the scheduled updater. */
  staticFeedUrl: string;
  /** Extra request headers that source needs (nyc.gov refuses requests without a browser User-Agent). */
  staticFeedHeaders?: Record<string, string>;
  /**
   * trips.txt leaves direction_id (and trip_headsign) blank: the refresh job fills them in from
   * each trip's stops and publishes the filled-in feed (see fillTripDirections in gtfsSnapshots.ts).
   */
  fillTripDirections?: boolean;
  /**
   * stop_times.txt names platforms but the live feed names their stations (PATH): the refresh job
   * replaces each platform with its parent station (see gtfsTransforms.ts), so one stop serves a
   * station in both directions, as live predictions see it.
   */
  stationStops?: boolean;
  /**
   * Every trip runs from one terminal to the other with no stops between (the Staten Island
   * Ferry): a direction is offered only from the terminal its trips leave, never as arrivals at
   * the one they end at.
   */
  terminalShuttle?: boolean;
  /** App fallback routes/stops that must remain operational before an update is published. */
  requiredStaticFallbacks?: readonly { routeId: string; stopIds: readonly string[] }[];
  /**
   * True when opposite directions use distinct stop_ids and direction must be read from which
   * stop a trip hits (with or without a parent_station link). False when one stop_id serves both
   * directions and direction_id can be trusted.
   */
  directionalStops: boolean;
  /** True when live trains report only the stop they're at or heading to, so their positions are estimated (estimatedPositions.ts). */
  positionsFromStops?: true;
  /**
   * Whether the realtime feed's trip_ids match the static schedule's, so a timetable entry
   * can be dropped exactly when its trip is already tracked live (see gtfsSchedule.ts) —
   * confirmed matching for LIRR and Suffolk County Transit (e.g. live "265-2429" is trips.txt's
   * "265-2429" exactly); confirmed *not* matching for NYC Subway (live "086750_E..N66R" vs
   * static "BSP26GEN-E049-Sunday-00_001400_E..S04R") or NICE Bus (live trip_ids like "2044028"
   * don't appear in trips.txt at all). When false, the timetable still pads live predictions,
   * but only with departures after the last live one, so a tracked trip isn't listed twice.
   */
  realtimeTripIdsMatchStatic: boolean;
  /** Raises the snapshot size guards for a feed bigger than the defaults allow. */
  snapshotLimits?: Partial<GtfsSnapshotLimits>;
  /**
   * Route timetables and geometry are fetched from Cloud Storage per route on first use instead of
   * being copied into every instance's /tmp (held in memory) at hydration: for feeds too big for that.
   * Such an agency has no committed static_data/ copy, and is skipped until a snapshot is published.
   */
  onDemandRouteFiles?: boolean;
  /**
   * The rectangle around every stop in the feed. A nearby search farther from it than the agency's
   * widest search radius doesn't download the agency's timetable (agenciesNear in gtfsDiscovery.ts),
   * so a cold start on Long Island skips the city's buses. Unset: always loaded. Widen it if the
   * agency adds stops outside it.
   */
  stopBounds?: StopBounds;
  /** The agency_ids MTA's service-alert feed files this agency's routes under (see gtfsAlerts.ts); none for agencies it doesn't cover. */
  serviceAlertAgencyIds?: readonly string[];
  /**
   * The agency's own GTFS-RT service-alerts feed, for agencies MTA's feed doesn't cover. Tried in
   * order until one answers (Swiftly's path isn't documented publicly); none for agencies without one.
   */
  alertFeedRequests?: () => FeedRequest[];
  /** Secret (an env var at runtime) the live feed needs; a feed without one is public. */
  liveFeedSecret?: 'SWIFTLY_API_KEY' | 'MTA_BUS_TIME_API_KEY' | 'NJ_TRANSIT_PASSWORD';
  /** Some agencies split their GTFS-RT feed by line group (subway) or by feed type (Swiftly-hosted agencies' trip-updates/vehicle-positions); most publish one combined feed for the whole system (LIRR). */
  feedRequestsForRoute(routeId: string): FeedRequest[];
};

const LIRR_FEED_URL = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr';
const METRO_NORTH_FEED_URL = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr';

const SUBWAY_FEED_BASE_URL = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/';
/**
 * The GTFS-RT feed (one per line group) for each route_id in the subway feed's routes.txt, checked
 * against the live feeds 2026-10-18. The shuttles sit with the lines they meet: GS (42 St) in the
 * numbered lines' feed, FS (Franklin Av) in B/D/F/M's, H (Rockaway Park) in A/C/E's.
 */
const SUBWAY_FEED_PATH_BY_ROUTE_ID: Record<string, string> = Object.fromEntries(Object.entries({
  'nyct%2Fgtfs': ['1', '2', '3', '4', '5', '6', '6X', '7', '7X', 'GS'],
  'nyct%2Fgtfs-ace': ['A', 'C', 'E', 'H'],
  'nyct%2Fgtfs-bdfm': ['B', 'D', 'F', 'FX', 'M', 'FS'],
  'nyct%2Fgtfs-g': ['G'],
  'nyct%2Fgtfs-jz': ['J', 'Z'],
  'nyct%2Fgtfs-nqrw': ['N', 'Q', 'R', 'W'],
  'nyct%2Fgtfs-l': ['L'],
  'nyct%2Fgtfs-si': ['SI'],
}).flatMap(([path, routeIds]) => routeIds.map((routeId) => [routeId, path])));

/**
 * NICE Bus and Suffolk County Transit's real-time feeds are hosted by Swiftly (a third-party
 * real-time data provider many smaller agencies use), not published directly by the agency —
 * one combined GTFS-RT feed per agency like LIRR/subway, just split across two endpoints
 * (trip updates, vehicle positions) under one shared URL/auth pattern. Set via
 * `firebase functions:secrets:set SWIFTLY_API_KEY`; injected into `process.env` at runtime by
 * the `secrets` option on whichever onCall function actually fetches live data
 * (getRouteLiveStatus) — see index.ts.
 */
function swiftlyFeedRequests(agencyKey: string): FeedRequest[] {
  const headers = { Authorization: process.env.SWIFTLY_API_KEY ?? '' };
  return [
    { url: `https://api.goswift.ly/real-time/${agencyKey}/gtfs-rt-trip-updates`, headers },
    { url: `https://api.goswift.ly/real-time/${agencyKey}/gtfs-rt-vehicle-positions`, headers },
  ];
}

/**
 * MTA Bus Time's GTFS-RT: one system-wide feed for every NYCT and MTA Bus Company route, split
 * into trip updates and vehicle positions. The key goes in the query string, as Bus Time requires
 * (`firebase functions:secrets:set MTA_BUS_TIME_API_KEY`; injected into `process.env` by the live
 * callables' `secrets` option). gtfsRealtime.ts leaves the query string out of its error messages.
 */
/** Swiftly's service alerts for an agency: the plain path, then the v2 one. */
function swiftlyAlertRequests(agencyKey: string): FeedRequest[] {
  const headers = { Authorization: process.env.SWIFTLY_API_KEY ?? '' };
  return [
    { url: `https://api.goswift.ly/real-time/${agencyKey}/gtfs-rt-alerts`, headers },
    { url: `https://api.goswift.ly/real-time/${agencyKey}/gtfs-rt-alerts/v2`, headers },
  ];
}

function busTimeFeedRequests(): FeedRequest[] {
  const key = encodeURIComponent(process.env.MTA_BUS_TIME_API_KEY ?? '');
  return [
    { url: `https://gtfsrt.prod.obanyc.com/tripUpdates?key=${key}` },
    { url: `https://gtfsrt.prod.obanyc.com/vehiclePositions?key=${key}` },
  ];
}

/**
 * Bus feeds measured 2026-10-14: Brooklyn's ZIP is 19.6 MB and unpacks to 164.5 MB with 2.4M stop
 * times (the largest); limits leave room to grow.
 */
const BUS_SNAPSHOT_LIMITS = {
  archiveBytes: 32 * 1024 * 1024,
  extractedBytes: 400 * 1024 * 1024,
  stopTimeRows: 6_000_000,
} as const;

function mtaBusConfig(id: BusAgencyId, feed: string, stopBounds: StopBounds): AgencyConfig {
  return {
    id,
    stopBounds,
    displayName: 'MTA Bus',
    dataDir: id,
    staticFeedUrl: `https://rrgtfsfeeds.s3.amazonaws.com/${feed}.zip`,
    // One stop_id per side of the street, with no parent_station (like NICE and Suffolk).
    directionalStops: true,
    // Bus Time's trip_ids appear in the borough feeds' trips.txt (sampled 2026-10-14).
    realtimeTripIdsMatchStatic: true,
    snapshotLimits: BUS_SNAPSHOT_LIMITS,
    onDemandRouteFiles: true,
    // NYC Transit's buses and MTA Bus Company's, by route_id (S79+, BXM10).
    serviceAlertAgencyIds: ['MTA NYCT', 'MTABC'],
    liveFeedSecret: 'MTA_BUS_TIME_API_KEY',
    feedRequestsForRoute: () => busTimeFeedRequests(),
  };
}

/**
 * PATH has no official live feed. This one is a community GTFS-RT feed (path.transitdata.nyc, from
 * github.com/jamespfennell/path-train-gtfs-realtime) built on the Port Authority's own RidePATH
 * arrivals: public, no key, and its route_ids and (station) stop_ids are the static feed's. It has
 * no real trips: each entry is one train's arrival at one station, with a made-up trip_id.
 */
const PATH_FEED_URL = 'https://path.transitdata.nyc/gtfsrt';

export const AGENCY_CONFIGS: Record<AgencyId, AgencyConfig> = {
  lirr: {
    id: 'lirr',
    displayName: 'LIRR',
    dataDir: 'lirr',
    staticFeedUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip',
    requiredStaticFallbacks: [{ routeId: '10', stopIds: ['14'] }],
    serviceAlertAgencyIds: ['LI'],
    directionalStops: false,
    realtimeTripIdsMatchStatic: true,
    feedRequestsForRoute: () => [{ url: LIRR_FEED_URL }],
  },
  metronorth: {
    id: 'metronorth',
    displayName: 'Metro-North Railroad',
    dataDir: 'metronorth',
    staticFeedUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip',
    requiredStaticFallbacks: [{ routeId: '3', stopIds: ['1'] }],
    // Stations use one stop_id for both directions; the GTFS direction_id is authoritative.
    directionalStops: false,
    // MTA live trip ids are train run identifiers and do not match the static trip_id scheme.
    realtimeTripIdsMatchStatic: false,
    serviceAlertAgencyIds: ['MNR'],
    stopBounds: { south: 40.75, north: 41.82, west: -73.99, east: -72.92 },
    feedRequestsForRoute: () => [{ url: METRO_NORTH_FEED_URL }],
  },
  subway: {
    id: 'subway',
    displayName: 'MTA Subway',
    dataDir: 'subway',
    // The supplemented feed: the next seven days as they'll run, weekend and overnight planned work
    // included (the regular feed has every train on its usual route), so timetables, stop lists and
    // trip plans send riders the way trains actually go. MTA updates it hourly.
    staticFeedUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_supplemented.zip',
    requiredStaticFallbacks: [
      { routeId: 'E', stopIds: ['G06S', 'G06N'] },
      { routeId: '7', stopIds: ['701S', '701N'] },
    ],
    serviceAlertAgencyIds: ['MTASBWY'],
    directionalStops: true,
    positionsFromStops: true,
    realtimeTripIdsMatchStatic: false,
    feedRequestsForRoute: (routeId) => {
      const path = SUBWAY_FEED_PATH_BY_ROUTE_ID[routeId];
      if (!path) throw new Error(`No known GTFS-RT feed for subway route_id "${routeId}"`);
      return [{ url: `${SUBWAY_FEED_BASE_URL}${path}` }];
    },
  },
  nice: {
    id: 'nice',
    displayName: 'NICE Bus',
    // Every stop on this system serves only one direction (confirmed: 0 of 2484 stops have a
    // parent_station, and every stop's trips are all one direction_id) — true, not false, so
    // getStopPredictions checks each of direction1StopId/direction0StopId independently rather
    // than assuming one shared id. Unlike subway, there's no parent_station linking a stop to
    // its opposite-direction twin, so getDirectionInfo/getNearestStopForRoute can't resolve
    // "the other direction's stop_id" from just one — a route's dynamic nearest-stop lookup
    // degrades gracefully to its static fallback stop (see transit.ts) rather than following
    // the rider's GPS location, which still needs addressing if that matters for this agency.
    directionalStops: true,
    dataDir: 'nice',
    staticFeedUrl: 'https://www.nicebus.com/NICE/media/nicebus-gtfs/NICE_GTFS.zip',
    requiredStaticFallbacks: [{ routeId: 'n4', stopIds: ['2004', '4538'] }],
    realtimeTripIdsMatchStatic: false,
    liveFeedSecret: 'SWIFTLY_API_KEY',
    feedRequestsForRoute: () => swiftlyFeedRequests('nice-bus'),
    alertFeedRequests: () => swiftlyAlertRequests('nice-bus'),
  },
  suffolk: {
    id: 'suffolk',
    displayName: 'Suffolk County Transit',
    // Same direction-paired-stops, no-parent_station situation as NICE Bus above.
    directionalStops: true,
    dataDir: 'suffolk',
    staticFeedUrl: 'https://tracksctbus.org/gtfs',
    requiredStaticFallbacks: [
      { routeId: '6859', stopIds: ['11420858', '11259869'] },
      { routeId: '6868', stopIds: ['11283786', '11283946'] },
    ],
    realtimeTripIdsMatchStatic: true,
    liveFeedSecret: 'SWIFTLY_API_KEY',
    feedRequestsForRoute: () => swiftlyFeedRequests('suffolk-county'),
    alertFeedRequests: () => swiftlyAlertRequests('suffolk-county'),
  },
  // stopBounds: each feed's stops.txt, rounded outward (sampled 2026-11-03).
  bx: mtaBusConfig('bx', 'gtfs_bx', { south: 40.79, north: 40.92, west: -73.96, east: -73.78 }),
  bk: mtaBusConfig('bk', 'gtfs_b', { south: 40.57, north: 40.78, west: -74.05, east: -73.78 }),
  mn: mtaBusConfig('mn', 'gtfs_m', { south: 40.70, north: 40.87, west: -74.02, east: -73.86 }),
  qn: mtaBusConfig('qn', 'gtfs_q', { south: 40.64, north: 40.85, west: -73.99, east: -73.70 }),
  si: mtaBusConfig('si', 'gtfs_si', { south: 40.50, north: 40.77, west: -74.26, east: -73.96 }),
  busco: mtaBusConfig('busco', 'gtfs_busco', { south: 40.56, north: 40.94, west: -74.02, east: -73.70 }),
  nycferry: {
    id: 'nycferry',
    displayName: 'NYC Ferry',
    dataDir: 'nycferry',
    staticFeedUrl: 'https://nycferry.connexionz.net/rtt/public/resource/gtfs.zip',
    // A landing is one stop for both directions.
    directionalStops: false,
    // Trip updates name trips by trips.txt's trip_id (sampled 2026-10-14), but leave route_id
    // empty; gtfsStatus.ts reads the route from trips.txt.
    realtimeTripIdsMatchStatic: true,
    // Tiny, but published like the buses so nothing needs committing.
    onDemandRouteFiles: true,
    // stops.txt, rounded outward (sampled 2026-11-03).
    stopBounds: { south: 40.56, north: 40.81, west: -74.08, east: -73.76 },
    // Trip updates only: NYC Ferry publishes no vehicle positions.
    feedRequestsForRoute: () => [{ url: 'https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/tripupdate' }],
    // Same host's service alerts (answered with an empty feed when there are none, checked 2026-10-25).
    alertFeedRequests: () => [{ url: 'https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/alert' }],
  },
  siferry: {
    id: 'siferry',
    displayName: 'Staten Island Ferry',
    dataDir: 'siferry',
    // NYC DOT's feed (one route, SIF, between St. George and Whitehall; checked 2026-10-18, service
    // through 2028-01-17). nyc.gov answers 403 without a browser-like User-Agent.
    staticFeedUrl: 'https://www.nyc.gov/html/dot/downloads/misc/siferry-gtfs.zip',
    staticFeedHeaders: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    },
    requiredStaticFallbacks: [{ routeId: 'SIF', stopIds: ['stgeorge', 'whitehall'] }],
    fillTripDirections: true,
    terminalShuttle: true,
    // Each direction is offered from the terminal it leaves (terminalShuttle), so each has its
    // own stop, and predictions read both stops rather than direction1's alone.
    directionalStops: true,
    // No realtime feed: departures come from the timetable.
    realtimeTripIdsMatchStatic: false,
    onDemandRouteFiles: true,
    stopBounds: { south: 40.64, north: 40.71, west: -74.08, east: -74.01 },
    feedRequestsForRoute: () => [],
  },
  path: {
    id: 'path',
    displayName: 'PATH',
    dataDir: 'path',
    // The operator's current feed replaced the expired Trillium archive. Import normalization
    // keeps the station/line/direction IDs that live arrivals and saved routes already use.
    staticFeedUrl: 'https://www.panynj.gov/content/dam/path/gtfs/PATH_GTFS.zip',
    stationStops: true,
    // Newark - World Trade Center at Newark (station 26733, once platforms are stations).
    requiredStaticFallbacks: [{ routeId: '862', stopIds: ['26733'] }],
    // With stationStops a station is one stop_id for both directions; direction_id decides.
    directionalStops: false,
    realtimeTripIdsMatchStatic: false,
    stopBounds: { south: 40.70, north: 40.76, west: -74.17, east: -73.98 },
    feedRequestsForRoute: () => [{ url: PATH_FEED_URL }],
  },
  /**
   * NJ Transit's trains and its buses (which include the Hudson-Bergen, Newark and River LINE light
   * rail) are two separate APIs, each with its own static GTFS and live feeds, all behind a token
   * (njTransitApi.ts). Neither has a committed static_data/ copy: both wait for the refresh job's
   * first published snapshot.
   */
  njtrail: {
    id: 'njtrail',
    displayName: 'NJ Transit Rail',
    dataDir: 'njtrail',
    staticFeedUrl: njtUrl('rail', 'getGTFS'),
    // A station is one stop_id for both directions; direction_id decides.
    directionalStops: false,
    // Not yet sampled against the live feed: the timetable pads only after the last live train.
    realtimeTripIdsMatchStatic: false,
    onDemandRouteFiles: true,
    // Every rail line's stations, from Port Jervis and Spring Valley down to Atlantic City and Philadelphia.
    stopBounds: { south: 39.3, north: 41.4, west: -75.25, east: -73.95 },
    liveFeedSecret: 'NJ_TRANSIT_PASSWORD',
    feedRequestsForRoute: () => [{ url: njtUrl('rail', 'getTripUpdates') }, { url: njtUrl('rail', 'getVehiclePositions') }],
    alertFeedRequests: () => [{ url: njtUrl('rail', 'getAlerts') }],
  },
  njtbus: {
    id: 'njtbus',
    displayName: 'NJ Transit Bus',
    dataDir: 'njtbus',
    staticFeedUrl: njtUrl('bus', 'getGTFS'),
    // One stop_id per side of the street, like the MTA's buses.
    directionalStops: true,
    realtimeTripIdsMatchStatic: false,
    // Statewide, and bigger than any one MTA borough's feed.
    snapshotLimits: { archiveBytes: 64 * 1024 * 1024, extractedBytes: 800 * 1024 * 1024, stopTimeRows: 12_000_000 },
    onDemandRouteFiles: true,
    // Cape May to the New York state line, and its buses into Manhattan's Port Authority.
    stopBounds: { south: 38.9, north: 41.4, west: -75.6, east: -73.9 },
    liveFeedSecret: 'NJ_TRANSIT_PASSWORD',
    feedRequestsForRoute: () => [{ url: njtUrl('bus', 'getTripUpdates') }, { url: njtUrl('bus', 'getVehiclePositions') }],
    alertFeedRequests: () => [{ url: njtUrl('bus', 'getAlerts') }],
  },
};

export function agencyConfig(agencyId: AgencyId): AgencyConfig {
  const config = AGENCY_CONFIGS[agencyId];
  if (!config) throw new Error(`Unknown agency "${agencyId}"`);
  return config;
}
