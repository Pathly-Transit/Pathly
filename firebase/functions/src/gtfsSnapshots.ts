import { createHash, randomUUID } from 'node:crypto';
import { fetchUpstream, njtConfigured, parseNjtUrl, type NjtSystem } from './njTransitApi';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';

import { getApps, initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { parse as parseCsv } from 'csv-parse/sync';
import { unzipSync, zipSync, type Zippable } from 'fflate';

import { AGENCY_CONFIGS, type AgencyId } from './gtfsAgencies';
import { DERIVED_DIR, DERIVED_VERSION } from './gtfsDerived';
import { buildDerivedData } from './gtfsDerivedBuild';
import { transformSourceArchive } from './gtfsTransforms';

const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_ROOT = 'gtfs/v1';
/** Size guards for one agency's feed; an agency's config can raise them (city bus feeds are big). */
export type GtfsSnapshotLimits = {
  archiveBytes: number;
  extractedBytes: number;
  stopTimeRows: number;
  derivedArchiveBytes: number;
  derivedExtractedBytes: number;
};
const MAX_MANIFEST_BYTES = 256 * 1024;
const DEFAULT_LIMITS: GtfsSnapshotLimits = {
  archiveBytes: 16 * 1024 * 1024,
  extractedBytes: 64 * 1024 * 1024,
  stopTimeRows: 1_000_000,
  derivedArchiveBytes: 32 * 1024 * 1024,
  derivedExtractedBytes: 160 * 1024 * 1024,
};

export function snapshotLimitsFor(agencyId: AgencyId): GtfsSnapshotLimits {
  return { ...DEFAULT_LIMITS, ...AGENCY_CONFIGS[agencyId].snapshotLimits };
}
const MAX_STOP_TIMES_PER_TRIP = 500;
const MANIFEST_CHECK_INTERVAL_MS = 5 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 2 * 60_000;
const SNAPSHOT_CHECK_TIMEOUT_MS = 10_000;
// A new instance has no last good snapshot, so a timeout there means serving the older bundled
// copy (or no data, for on-demand agencies). Give its first check longer, but keep two rounds of
// a warm-up's agency checks inside the 60 s callable deadline.
const FIRST_SNAPSHOT_CHECK_TIMEOUT_MS = 25_000;

const RUNTIME_FILES = [
  'routes.txt',
  'shapes.txt',
  'stops.txt',
  'trips.txt',
  'stop_times.txt',
  'calendar.txt',
  'calendar_dates.txt',
  'feed_info.txt',
] as const;

const RUNTIME_FILE_SET = new Set<string>(RUNTIME_FILES);
const REQUIRED_FILES = ['routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt'] as const;
const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  'routes.txt': ['route_id'],
  'shapes.txt': ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'],
  'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
  'trips.txt': ['trip_id', 'route_id', 'service_id'],
  'stop_times.txt': ['trip_id', 'stop_id', 'arrival_time', 'departure_time', 'stop_sequence'],
  'calendar.txt': ['service_id', 'start_date', 'end_date'],
  'calendar_dates.txt': ['service_id', 'date', 'exception_type'],
  'feed_info.txt': ['feed_publisher_name'],
};

export type GtfsSnapshotFile = {
  name: string;
  sha256: string;
  size: number;
};

/**
 * The prepared timetable files (gtfsDerivedBuild.ts) for one snapshot version, published as a
 * separate archive so the runtime archive, its hash, and the snapshot version never change when
 * prepared output is added or rebuilt in a newer format.
 */
export type GtfsSnapshotDerived = {
  /** DERIVED_VERSION the archive was built with. */
  version: number;
  object: string;
  sha256: string;
  size: number;
  /**
   * Agencies with on-demand route files: where each route's prepared stop times and geometry were
   * uploaded as their own objects (the archive then holds only the indexes and route-files.json).
   */
  routeFilesPrefix?: string;
};

export type GtfsSnapshotManifest = {
  agencyId: AgencyId;
  archiveObject: string;
  archiveSha256: string;
  archiveSize: number;
  /** Absent for snapshots published before prepared output existed, or when its build failed. */
  derived?: GtfsSnapshotDerived;
  files: GtfsSnapshotFile[];
  previousArchiveObject: string | null;
  /**
   * The prepared output of the version this one replaced, so the next publication can delete it
   * by name (the writer can't list the bucket). Absent before cleanup existed.
   */
  previousDerived?: { object: string; routeFilesPrefix?: string };
  publishedAt: string;
  schemaVersion: 1;
  serviceEndDate: string | null;
  sourceLastModified: string | null;
  sourceUrl: string;
  version: string;
};

export type ExtractedGtfsArchive = {
  files: Map<string, Buffer>;
  metadata: GtfsSnapshotFile[];
  serviceEndDate: string | null;
};

export type ExtractGtfsArchiveOptions = {
  /** Runtime hydration can skip this because it verifies hashes from a scheduler-validated manifest. */
  semanticValidation?: boolean;
  /** The agency's size guards (defaults for agencies that don't set their own). */
  limits?: GtfsSnapshotLimits;
  /** Leave stop_times.txt compressed (runtime hydration of agencies that load route files on demand). */
  skipStopTimes?: boolean;
};

export type HydratedGtfsSnapshot = {
  dataDir: string;
  version: string;
  /** For agencies with on-demand route files: where the route files live in Cloud Storage. */
  routeFilesPrefix?: string;
};

/** route-files.json in an on-demand agency's core archive: each route file's size and hash. */
export const ROUTE_FILES_INDEX = 'route-files.json';
export type RouteFileIndex = Record<string, { size: number; sha256: string }>;
/**
 * The prepared files an on-demand agency keeps in Cloud Storage, each fetched on first use: every
 * route's stop times and geometry, and the agency's routing timetable (read only by trip planning).
 */
const ON_DEMAND_FILE_PATTERN = /^(?:(?:stop_times|geometry)\/[^/\\]+\.json|routing\.bin)$/;
const ROUTE_FILE_UPLOAD_CONCURRENCY = 16;
/** One route's prepared stop times (a long Brooklyn route is a few MB), or an agency's routing timetable (Brooklyn's is under 2 MB). */
const MAX_ROUTE_FILE_BYTES = 32 * 1024 * 1024;

type SnapshotState = {
  checkedAtMs: number;
  inFlight?: Promise<HydratedGtfsSnapshot | null>;
  snapshot: HydratedGtfsSnapshot | null;
};

type CurrentManifest = {
  generation: number | string;
  invalidMessage?: string;
  manifest: GtfsSnapshotManifest | null;
};

type StorageBucket = ReturnType<ReturnType<typeof getStorage>['bucket']>;

const snapshotStates = new Map<AgencyId, SnapshotState>();
let storageBucketForTests: StorageBucket | undefined;
let derivedArchiveBuilderForTests: ((agencyId: AgencyId, files: ReadonlyMap<string, Buffer>) => Promise<Buffer>) | undefined;

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function snapshotVersion(files: readonly GtfsSnapshotFile[]): string {
  const versionHash = createHash('sha256');
  for (const file of [...files].sort((left, right) => left.name.localeCompare(right.name))) {
    versionHash.update(file.name).update('\0').update(String(file.size)).update('\0').update(file.sha256).update('\n');
  }
  return versionHash.digest('hex');
}

export function derivedRouteFilesPrefix(agencyId: AgencyId, version: string, derivedVersion: number): string {
  return `${SNAPSHOT_ROOT}/${agencyId}/derived/${version}/${derivedVersion}`;
}

export function derivedArchiveObject(agencyId: AgencyId, version: string, derivedVersion: number): string {
  return `${SNAPSHOT_ROOT}/${agencyId}/derived/${version}-v${derivedVersion}.zip`;
}

function normalizedBasename(name: string): string {
  return basename(name.replaceAll('\\', '/'));
}

function csvRows(data: Buffer): string[][] {
  return parseCsv(data, { bom: true, relax_column_count: true, skip_empty_lines: true }) as string[][];
}

function validateCsv(name: string, data: Buffer): void {
  if (data.length === 0) throw new Error(`${name} is empty`);
  const newline = data.indexOf(10);
  if (newline < 0 || newline === data.length - 1) throw new Error(`${name} has no data rows`);

  const rows = csvRows(data.subarray(0, newline));
  const columns = new Set(rows[0] ?? []);
  for (const required of REQUIRED_COLUMNS[name] ?? []) {
    if (!columns.has(required)) throw new Error(`${name} is missing required column ${required}`);
  }
}

type CsvRecord = Record<string, string>;

function requiredCsvValue(record: CsvRecord, name: string, column: string): string {
  const value = record[column] ?? '';
  if (!value.trim()) throw new Error(`${name} contains a row without ${column}`);
  if (value !== value.trim()) throw new Error(`${name} contains surrounding whitespace in ${column}`);
  return value;
}

function scanCsv(name: string, data: Buffer, visit: (record: CsvRecord) => void): number {
  let count = 0;
  try {
    parseCsv(data, {
      bom: true,
      columns: true,
      on_record: (record: CsvRecord) => {
        count += 1;
        visit(record);
        // csv-parse/sync otherwise retains every row in its result array. Returning null keeps
        // validation bounded while still parsing every record, including the large stop_times.
        return null;
      },
      relax_column_count: true,
      skip_empty_lines: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${name} failed semantic validation: ${message}`, { cause: error });
  }
  if (count === 0) throw new Error(`${name} has no data rows`);
  return count;
}

function isGtfsDate(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isGtfsTime(value: string): boolean {
  return /^\d{1,3}:[0-5]\d:[0-5]\d$/.test(value);
}

/** Fully parse the records the backend consumes and reject broken core references. */
function validateGtfsSemantics(files: Map<string, Buffer>, limits: GtfsSnapshotLimits): void {
  const routeIds = new Set<string>();
  scanCsv('routes.txt', files.get('routes.txt')!, (record) => {
    const routeId = requiredCsvValue(record, 'routes.txt', 'route_id');
    if (routeIds.has(routeId)) throw new Error(`routes.txt contains duplicate route_id ${routeId}`);
    routeIds.add(routeId);
  });

  const stops = new Map<string, { hasCoordinates: boolean; parentStation: string | null }>();
  scanCsv('stops.txt', files.get('stops.txt')!, (record) => {
    const stopId = requiredCsvValue(record, 'stops.txt', 'stop_id');
    if (stops.has(stopId)) throw new Error(`stops.txt contains duplicate stop_id ${stopId}`);

    const latText = record.stop_lat?.trim() ?? '';
    const lonText = record.stop_lon?.trim() ?? '';
    const hasCoordinates = Boolean(latText || lonText);
    if (hasCoordinates) {
      if (!latText || !lonText) throw new Error(`stops.txt contains incomplete coordinates for stop_id ${stopId}`);
      const lat = Number(latText);
      const lon = Number(lonText);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        throw new Error(`stops.txt contains invalid coordinates for stop_id ${stopId}`);
      }
    }
    const parentStation = record.parent_station || null;
    if (parentStation && parentStation !== parentStation.trim()) {
      throw new Error(`stops.txt contains surrounding whitespace in parent_station for stop_id ${stopId}`);
    }
    stops.set(stopId, { hasCoordinates, parentStation });
  });
  for (const [stopId, stop] of stops) {
    if (stop.parentStation) {
      const parent = stops.get(stop.parentStation);
      if (!parent) throw new Error(`stops.txt stop_id ${stopId} references unknown parent_station ${stop.parentStation}`);
      if (!parent.hasCoordinates) {
        throw new Error(`stops.txt parent_station ${stop.parentStation} has no coordinates`);
      }
    }
  }

  const serviceIds = new Set<string>();
  const calendarServiceIds = new Set<string>();
  const calendar = files.get('calendar.txt');
  if (calendar) {
    scanCsv('calendar.txt', calendar, (record) => {
      const serviceId = requiredCsvValue(record, 'calendar.txt', 'service_id');
      if (calendarServiceIds.has(serviceId)) {
        throw new Error(`calendar.txt contains duplicate service_id ${serviceId}`);
      }
      calendarServiceIds.add(serviceId);
      serviceIds.add(serviceId);
      const startDate = requiredCsvValue(record, 'calendar.txt', 'start_date');
      const endDate = requiredCsvValue(record, 'calendar.txt', 'end_date');
      if (!isGtfsDate(startDate) || !isGtfsDate(endDate) || endDate < startDate) {
        throw new Error(`calendar.txt contains an invalid date range for service_id ${serviceId}`);
      }
      for (const day of ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']) {
        if (record[day] !== '0' && record[day] !== '1') {
          throw new Error(`calendar.txt contains an invalid ${day} flag for service_id ${serviceId}`);
        }
      }
    });
  }

  const calendarDates = files.get('calendar_dates.txt');
  const calendarDateKeys = new Set<string>();
  if (calendarDates) {
    scanCsv('calendar_dates.txt', calendarDates, (record) => {
      const serviceId = requiredCsvValue(record, 'calendar_dates.txt', 'service_id');
      serviceIds.add(serviceId);
      const date = requiredCsvValue(record, 'calendar_dates.txt', 'date');
      const key = `${serviceId}\0${date}`;
      if (calendarDateKeys.has(key)) {
        throw new Error(`calendar_dates.txt contains duplicate service_id/date ${serviceId}/${date}`);
      }
      calendarDateKeys.add(key);
      if (!isGtfsDate(date) || (record.exception_type !== '1' && record.exception_type !== '2')) {
        throw new Error(`calendar_dates.txt contains an invalid exception for service_id ${serviceId}`);
      }
    });
  }

  const tripIds = new Set<string>();
  scanCsv('trips.txt', files.get('trips.txt')!, (record) => {
    const tripId = requiredCsvValue(record, 'trips.txt', 'trip_id');
    const routeId = requiredCsvValue(record, 'trips.txt', 'route_id');
    const serviceId = requiredCsvValue(record, 'trips.txt', 'service_id');
    if (tripIds.has(tripId)) throw new Error(`trips.txt contains duplicate trip_id ${tripId}`);
    if (!routeIds.has(routeId)) throw new Error(`trips.txt references unknown route_id ${routeId}`);
    if (!serviceIds.has(serviceId)) throw new Error(`trips.txt references unknown service_id ${serviceId}`);
    if (record.direction_id !== '0' && record.direction_id !== '1') {
      throw new Error(`trips.txt contains invalid direction_id for trip_id ${tripId}`);
    }
    tripIds.add(tripId);
  });

  const stopTimeCounts = new Map<string, number>();
  const stopSequencesByTrip = new Map<string, Set<number>>();
  let stopTimeRowCount = 0;
  scanCsv('stop_times.txt', files.get('stop_times.txt')!, (record) => {
    stopTimeRowCount += 1;
    if (stopTimeRowCount > limits.stopTimeRows) {
      throw new Error(`stop_times.txt exceeds ${limits.stopTimeRows} rows`);
    }
    const tripId = requiredCsvValue(record, 'stop_times.txt', 'trip_id');
    const stopId = requiredCsvValue(record, 'stop_times.txt', 'stop_id');
    if (!tripIds.has(tripId)) throw new Error(`stop_times.txt references unknown trip_id ${tripId}`);
    const stop = stops.get(stopId);
    if (!stop) throw new Error(`stop_times.txt references unknown stop_id ${stopId}`);
    // Runtime distance/geometry code reads the referenced stop's coordinates directly; parent
    // coordinates are not a safe substitute here because Number('') would silently become 0.
    if (!stop.hasCoordinates) throw new Error(`stop_times.txt stop_id ${stopId} has no coordinates`);

    const sequence = Number(requiredCsvValue(record, 'stop_times.txt', 'stop_sequence'));
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error(`stop_times.txt contains invalid stop_sequence for trip_id ${tripId}`);
    }
    const sequences = stopSequencesByTrip.get(tripId) ?? new Set<number>();
    if (sequences.has(sequence)) {
      throw new Error(`stop_times.txt contains duplicate stop_sequence ${sequence} for trip_id ${tripId}`);
    }
    if (sequences.size >= MAX_STOP_TIMES_PER_TRIP) {
      throw new Error(`stop_times.txt trip_id ${tripId} exceeds ${MAX_STOP_TIMES_PER_TRIP} stops`);
    }
    sequences.add(sequence);
    stopSequencesByTrip.set(tripId, sequences);
    const arrival = record.arrival_time?.trim() ?? '';
    const departure = record.departure_time?.trim() ?? '';
    if (!arrival && !departure) throw new Error(`stop_times.txt contains an untimed stop for trip_id ${tripId}`);
    if ((arrival && !isGtfsTime(arrival)) || (departure && !isGtfsTime(departure))) {
      throw new Error(`stop_times.txt contains an invalid time for trip_id ${tripId}`);
    }
    stopTimeCounts.set(tripId, (stopTimeCounts.get(tripId) ?? 0) + 1);
  });

  for (const tripId of tripIds) {
    if ((stopTimeCounts.get(tripId) ?? 0) < 2) throw new Error(`trips.txt trip_id ${tripId} has fewer than two stop times`);
  }
}

function maxGtfsDate(values: Iterable<string | undefined>): string | null {
  let latest: string | null = null;
  for (const value of values) {
    if (!value || !/^\d{8}$/.test(value)) continue;
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

function serviceEndDate(files: Map<string, Buffer>): string | null {
  const dates: (string | undefined)[] = [];

  const feedInfo = files.get('feed_info.txt');
  if (feedInfo) {
    const [headers = [], ...rows] = csvRows(feedInfo);
    const endIndex = headers.indexOf('feed_end_date');
    if (endIndex >= 0) dates.push(...rows.map((row) => row[endIndex]));
  }

  const calendar = files.get('calendar.txt');
  if (calendar) {
    const [headers = [], ...rows] = csvRows(calendar);
    const endIndex = headers.indexOf('end_date');
    if (endIndex >= 0) dates.push(...rows.map((row) => row[endIndex]));
  }

  const calendarDates = files.get('calendar_dates.txt');
  if (calendarDates) {
    const [headers = [], ...rows] = csvRows(calendarDates);
    const dateIndex = headers.indexOf('date');
    if (dateIndex >= 0) dates.push(...rows.map((row) => row[dateIndex]));
  }

  return maxGtfsDate(dates);
}

type ServicePattern = {
  daysOfWeek: readonly boolean[];
  endDate: string;
  startDate: string;
};

type ServiceSchedule = {
  exceptions: Map<string, Map<string, '1' | '2'>>;
  patterns: Map<string, ServicePattern>;
  referencedServiceIds: Set<string>;
};

function buildServiceSchedule(files: Map<string, Buffer>): ServiceSchedule {
  const patterns = new Map<string, ServicePattern>();
  const calendar = files.get('calendar.txt');
  if (calendar) {
    const [headers = [], ...rows] = csvRows(calendar);
    const position = (column: string): number => headers.indexOf(column);
    for (const row of rows) {
      const serviceId = row[position('service_id')]!;
      patterns.set(serviceId, {
        daysOfWeek: [
          row[position('sunday')],
          row[position('monday')],
          row[position('tuesday')],
          row[position('wednesday')],
          row[position('thursday')],
          row[position('friday')],
          row[position('saturday')],
        ].map((value) => value === '1'),
        endDate: row[position('end_date')]!,
        startDate: row[position('start_date')]!,
      });
    }
  }

  const exceptions = new Map<string, Map<string, '1' | '2'>>();
  const calendarDates = files.get('calendar_dates.txt');
  if (calendarDates) {
    const [headers = [], ...rows] = csvRows(calendarDates);
    const serviceIndex = headers.indexOf('service_id');
    const dateIndex = headers.indexOf('date');
    const typeIndex = headers.indexOf('exception_type');
    for (const row of rows) {
      const serviceId = row[serviceIndex]!;
      const dates = exceptions.get(serviceId) ?? new Map<string, '1' | '2'>();
      dates.set(row[dateIndex]!, row[typeIndex] === '2' ? '2' : '1');
      exceptions.set(serviceId, dates);
    }
  }

  const referencedServiceIds = new Set<string>();
  const trips = files.get('trips.txt')!;
  const [headers = [], ...rows] = csvRows(trips);
  const serviceIndex = headers.indexOf('service_id');
  for (const row of rows) referencedServiceIds.add(row[serviceIndex]!);

  return { exceptions, patterns, referencedServiceIds };
}

function serviceRunsOn(schedule: ServiceSchedule, serviceId: string, value: Date): boolean {
  const key = dateKey(value);
  const exception = schedule.exceptions.get(serviceId)?.get(key);
  if (exception) return exception === '1';
  const pattern = schedule.patterns.get(serviceId);
  if (!pattern || key < pattern.startDate || key > pattern.endDate) return false;
  return pattern.daysOfWeek[value.getUTCDay()] ?? false;
}

function activeServiceIdsInWindow(schedule: ServiceSchedule, now: Date, daysAhead: number): Set<string> {
  const active = new Set<string>();
  const date = dateFromKey(dateKey(now));
  for (let offset = 0; offset <= daysAhead; offset += 1) {
    for (const serviceId of schedule.referencedServiceIds) {
      if (serviceRunsOn(schedule, serviceId, date)) active.add(serviceId);
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return active;
}

/** The first date any of a feed's trips is scheduled, or null when it schedules none. */
function firstServiceDate(files: Map<string, Buffer>): string | null {
  const schedule = buildServiceSchedule(files);
  let earliest: string | null = null;
  for (const serviceId of schedule.referencedServiceIds) {
    const added = [...(schedule.exceptions.get(serviceId) ?? [])].filter(([, type]) => type === '1').map(([date]) => date);
    const pattern = schedule.patterns.get(serviceId);
    for (const date of pattern ? [pattern.startDate, ...added] : added) {
      if (earliest === null || date < earliest) earliest = date;
    }
  }
  return earliest;
}

/**
 * True when a new feed only starts later and the published one still covers today. Agencies post a
 * new schedule days ahead; publishing it early would leave today with no scheduled trips at all, so
 * no leg could be matched to its stops or live data.
 */
export function gtfsFeedShouldWaitForStart(extracted: ExtractedGtfsArchive, publishedServiceEndDate: string | null | undefined, now = new Date()): boolean {
  const today = dateKey(now);
  const start = firstServiceDate(extracted.files);
  return start !== null && start > today && publishedServiceEndDate != null && publishedServiceEndDate >= today;
}

function operationalServiceEndDate(files: Map<string, Buffer>): string | null {
  const schedule = buildServiceSchedule(files);
  let latest: string | null = null;

  for (const serviceId of schedule.referencedServiceIds) {
    const pattern = schedule.patterns.get(serviceId);
    if (pattern) {
      const end = dateFromKey(pattern.endDate);
      for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
        if (!pattern.daysOfWeek[dayOfWeek]) continue;
        const candidate = new Date(end);
        candidate.setUTCDate(candidate.getUTCDate() - ((candidate.getUTCDay() - dayOfWeek + 7) % 7));
        while (dateKey(candidate) >= pattern.startDate) {
          const key = dateKey(candidate);
          if (schedule.exceptions.get(serviceId)?.get(key) !== '2') {
            if (latest === null || key > latest) latest = key;
            break;
          }
          candidate.setUTCDate(candidate.getUTCDate() - 7);
        }
      }
    }

    for (const [key, type] of schedule.exceptions.get(serviceId) ?? []) {
      if (type === '1' && (latest === null || key > latest)) latest = key;
    }
  }

  const feedInfo = files.get('feed_info.txt');
  if (feedInfo) {
    const [headers = [], ...rows] = csvRows(feedInfo);
    const endIndex = headers.indexOf('feed_end_date');
    const declaredEnd = endIndex < 0 ? null : maxGtfsDate(rows.map((row) => row[endIndex]));
    if (declaredEnd && (!latest || declaredEnd < latest)) latest = declaredEnd;
  }

  return latest;
}

function hasActiveServiceInWindow(files: Map<string, Buffer>, now: Date, daysAhead: number): boolean {
  const schedule = buildServiceSchedule(files);
  return activeServiceIdsInWindow(schedule, now, daysAhead).size > 0;
}

/** Keep automatic updates from breaking the route/stop pairs hard-coded as app fallbacks. */
export function validateAgencySnapshotContract(
  agencyId: AgencyId,
  extracted: ExtractedGtfsArchive,
  now = new Date(),
): void {
  const config = AGENCY_CONFIGS[agencyId];
  const requiredRouteIds = new Set((config.requiredStaticFallbacks ?? []).map(({ routeId }) => routeId));
  const routeRows = csvRows(extracted.files.get('routes.txt')!);
  const routeIdIndex = routeRows[0]?.indexOf('route_id') ?? -1;
  const routeIds = new Set(routeRows.slice(1).map((row) => row[routeIdIndex]));
  const activeServices = activeServiceIdsInWindow(buildServiceSchedule(extracted.files), now, 1);

  const tripRows = csvRows(extracted.files.get('trips.txt')!);
  const tripIdIndex = tripRows[0]?.indexOf('trip_id') ?? -1;
  const tripRouteIndex = tripRows[0]?.indexOf('route_id') ?? -1;
  const tripServiceIndex = tripRows[0]?.indexOf('service_id') ?? -1;
  const activeRouteByTrip = new Map<string, string>();
  for (const row of tripRows.slice(1)) {
    const routeId = row[tripRouteIndex];
    const serviceId = row[tripServiceIndex];
    if (routeId && serviceId && requiredRouteIds.has(routeId) && activeServices.has(serviceId)) {
      activeRouteByTrip.set(row[tripIdIndex]!, routeId);
    }
  }

  const servedStopsByRoute = new Map<string, Set<string>>();
  scanCsv('stop_times.txt', extracted.files.get('stop_times.txt')!, (record) => {
    const routeId = activeRouteByTrip.get(record.trip_id ?? '');
    const stopId = record.stop_id;
    if (!routeId || !stopId) return;
    const servedStops = servedStopsByRoute.get(routeId) ?? new Set<string>();
    servedStops.add(stopId);
    servedStopsByRoute.set(routeId, servedStops);
  });

  for (const { routeId, stopIds } of config.requiredStaticFallbacks ?? []) {
    if (!routeIds.has(routeId)) throw new Error(`${agencyId} GTFS feed is missing required route_id ${routeId}`);
    const servedStops = servedStopsByRoute.get(routeId);
    if (!servedStops) throw new Error(`${agencyId} required route_id ${routeId} has no current trips`);
    for (const stopId of stopIds) {
      if (!servedStops.has(stopId)) {
        throw new Error(`${agencyId} required stop_id ${stopId} is not served by current route_id ${routeId}`);
      }
    }
  }
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

function dateFromKey(value: string): Date {
  return new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(4, 6)) - 1, Number(value.slice(6, 8))));
}

/** Reject feeds with no current service instead of atomically replacing a still-usable snapshot. */
export function daysUntilGtfsServiceEnd(serviceEndDate: string | null, now = new Date()): number {
  if (!serviceEndDate || !isGtfsDate(serviceEndDate)) throw new Error('GTFS feed has no valid service end date');
  const today = dateFromKey(dateKey(now));
  return Math.floor((dateFromKey(serviceEndDate).getTime() - today.getTime()) / 86_400_000);
}

export function assertGtfsServiceIsCurrent(extracted: ExtractedGtfsArchive, now = new Date()): number {
  const daysRemaining = daysUntilGtfsServiceEnd(extracted.serviceEndDate, now);
  if (daysRemaining < 0) throw new Error(`GTFS feed expired on ${extracted.serviceEndDate}`);
  if (!hasActiveServiceInWindow(extracted.files, now, 1)) {
    throw new Error('GTFS feed has no trip-referenced service today or tomorrow');
  }
  return daysRemaining;
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/**
 * For a feed whose trips.txt leaves direction_id blank (see fillTripDirections in
 * gtfsAgencies.ts): the same archive with each such trip's direction_id filled in from its first
 * and last stop — 0 when the first stop_id sorts before the last, else 1, so the two ways between
 * a pair of terminals get opposite directions — and a blank trip_headsign set to its last stop's
 * name. A trip without a direction that starts and ends at the same stop has none to fill in, and
 * is left out with its stop times (the Staten Island Ferry's never-scheduled "threeboat" service
 * has 15 St. George to St. George trips, which would add a phantom St. George departure and loop
 * the route map). The filled-in archive is what gets published, so hydration (which may leave stop_times.txt
 * compressed) reads the directions as published. Entry times are fixed, so the same source
 * yields the same bytes. An archive with nothing to fill is returned unchanged.
 */
export function fillTripDirections(archive: Uint8Array): Buffer {
  const entries = unzipSync(archive);
  const entryName = (file: string) => Object.keys(entries).find((name) => normalizedBasename(name) === file);
  const tripsEntry = entryName('trips.txt');
  const stopTimesEntry = entryName('stop_times.txt');
  const stopsEntry = entryName('stops.txt');
  if (!tripsEntry || !stopTimesEntry || !stopsEntry) return Buffer.from(archive);
  const read = (name: string) => parseCsv(Buffer.from(entries[name]!), { bom: true, columns: true, relax_column_count: true, skip_empty_lines: true }) as CsvRecord[];

  const trips = read(tripsEntry);
  if (trips.every((trip) => trip.direction_id?.trim())) return Buffer.from(archive);

  const stopNames = new Map(read(stopsEntry).map((stop) => [stop.stop_id ?? '', stop.stop_name ?? '']));
  const ends = new Map<string, { first: [number, string]; last: [number, string] }>();
  for (const row of read(stopTimesEntry)) {
    const tripId = row.trip_id ?? '';
    const sequence = Number(row.stop_sequence);
    const stop: [number, string] = [sequence, row.stop_id ?? ''];
    const known = ends.get(tripId);
    if (!known) ends.set(tripId, { first: stop, last: stop });
    else if (sequence < known.first[0]) known.first = stop;
    else if (sequence > known.last[0]) known.last = stop;
  }

  const dropped = new Set<string>();
  for (const trip of trips) {
    const tripId = trip.trip_id ?? '';
    const tripEnds = ends.get(tripId);
    if (!tripEnds || trip.direction_id?.trim()) continue;
    if (tripEnds.first[1] === tripEnds.last[1]) {
      dropped.add(tripId);
      continue;
    }
    trip.direction_id = tripEnds.first[1] < tripEnds.last[1] ? '0' : '1';
    if (!trip.trip_headsign?.trim()) trip.trip_headsign = stopNames.get(tripEnds.last[1]) ?? '';
  }

  const csvText = (name: string, records: readonly CsvRecord[], extraColumns: readonly string[] = []) => {
    const [header = []] = csvRows(Buffer.from(entries[name]!.subarray(0, entries[name]!.indexOf(10) + 1)));
    const columns = [...header, ...extraColumns.filter((column) => !header.includes(column))];
    const lines = [columns.join(','), ...records.map((record) => columns.map((column) => csvField(record[column] ?? '')).join(','))];
    return new TextEncoder().encode(`${lines.join('\n')}\n`);
  };
  const filled: Zippable = {};
  for (const name of Object.keys(entries).sort()) filled[name] = entries[name]!;
  filled[tripsEntry] = csvText(tripsEntry, trips.filter((trip) => !dropped.has(trip.trip_id ?? '')), ['direction_id', 'trip_headsign']);
  if (dropped.size > 0) filled[stopTimesEntry] = csvText(stopTimesEntry, read(stopTimesEntry).filter((row) => !dropped.has(row.trip_id ?? '')));
  return Buffer.from(zipSync(filled, { level: 6, mtime: DERIVED_ZIP_MTIME }));
}

/** Extract only files the runtime reads and reject incomplete or unexpectedly large feeds. */
export function extractGtfsArchive(
  archive: Uint8Array,
  { semanticValidation = true, limits = DEFAULT_LIMITS, skipStopTimes = false }: ExtractGtfsArchiveOptions = {},
): ExtractedGtfsArchive {
  if (archive.byteLength === 0 || archive.byteLength > limits.archiveBytes) {
    throw new Error(`GTFS archive size ${archive.byteLength} is outside the allowed range`);
  }

  const selected = new Set<string>();
  let extractedBytes = 0;
  const unzipped = unzipSync(archive, {
    filter: (entry) => {
      const name = normalizedBasename(entry.name);
      if (!RUNTIME_FILE_SET.has(name)) return false;
      if (selected.has(name)) throw new Error(`GTFS archive contains duplicate ${name}`);
      if (skipStopTimes && name === 'stop_times.txt') {
        selected.add(name);
        return false;
      }
      if (entry.originalSize <= 0) {
        // An empty optional file means the same as a missing one.
        if (!(REQUIRED_FILES as readonly string[]).includes(name)) return false;
        throw new Error(`${name} is empty`);
      }
      extractedBytes += entry.originalSize;
      if (extractedBytes > limits.extractedBytes) throw new Error('GTFS archive expands beyond the allowed size');
      selected.add(name);
      return true;
    },
  });

  const files = new Map<string, Buffer>();
  for (const [entryName, bytes] of Object.entries(unzipped)) {
    const name = normalizedBasename(entryName);
    if (RUNTIME_FILE_SET.has(name)) files.set(name, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }

  // An optional file with a header but no rows (NYC Ferry's calendar_dates.txt) is dropped too,
  // so it's treated exactly as if the feed had left it out.
  for (const [name, data] of files) {
    if ((REQUIRED_FILES as readonly string[]).includes(name)) continue;
    const firstNewline = data.indexOf(10);
    if (firstNewline < 0 || data.subarray(firstNewline + 1).toString('utf-8').trim() === '') files.delete(name);
  }

  for (const name of REQUIRED_FILES) {
    if (!files.has(name) && !(skipStopTimes && name === 'stop_times.txt' && selected.has(name))) throw new Error(`GTFS archive is missing ${name}`);
  }
  if (!files.has('calendar.txt') && !files.has('calendar_dates.txt')) {
    throw new Error('GTFS archive must include calendar.txt or calendar_dates.txt');
  }

  for (const [name, data] of files) validateCsv(name, data);
  if (semanticValidation) validateGtfsSemantics(files, limits);
  const metadata = [...files.entries()]
    .map(([name, data]) => ({ name, sha256: sha256(data), size: data.length }))
    .sort((left, right) => left.name.localeCompare(right.name));

  return {
    files,
    metadata,
    serviceEndDate: semanticValidation ? operationalServiceEndDate(files) : serviceEndDate(files),
  };
}

function isAgencyId(value: unknown): value is AgencyId {
  return typeof value === 'string' && Object.hasOwn(AGENCY_CONFIGS, value);
}

function isSnapshotFile(value: unknown, maxBytes: number): value is GtfsSnapshotFile {
  if (!value || typeof value !== 'object') return false;
  const file = value as Partial<GtfsSnapshotFile>;
  return (
    typeof file.name === 'string' &&
    RUNTIME_FILE_SET.has(file.name) &&
    typeof file.size === 'number' &&
    Number.isInteger(file.size) &&
    file.size > 0 &&
    file.size <= maxBytes &&
    typeof file.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(file.sha256)
  );
}

/** Treat the manifest as untrusted input before using any object name or local directory. */
export function parseGtfsSnapshotManifest(value: unknown, expectedAgencyId?: AgencyId): GtfsSnapshotManifest {
  if (!value || typeof value !== 'object') throw new Error('GTFS manifest must be an object');
  const manifest = value as Partial<GtfsSnapshotManifest>;
  if (manifest.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) throw new Error('Unsupported GTFS manifest schema');
  if (!isAgencyId(manifest.agencyId) || (expectedAgencyId && manifest.agencyId !== expectedAgencyId)) {
    throw new Error('GTFS manifest agency does not match');
  }
  if (typeof manifest.version !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.version)) {
    throw new Error('GTFS manifest version is invalid');
  }
  if (typeof manifest.archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.archiveSha256)) {
    throw new Error('GTFS manifest archive hash is invalid');
  }
  const limits = snapshotLimitsFor(manifest.agencyId);
  if (typeof manifest.archiveSize !== 'number' || manifest.archiveSize <= 0 || manifest.archiveSize > limits.archiveBytes) {
    throw new Error('GTFS manifest archive size is invalid');
  }

  const expectedObject = `${SNAPSHOT_ROOT}/${manifest.agencyId}/versions/${manifest.archiveSha256}.zip`;
  if (manifest.archiveObject !== expectedObject) throw new Error('GTFS manifest archive object is invalid');
  if (manifest.previousArchiveObject !== null) {
    const escapedAgencyId = manifest.agencyId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const previousPattern = new RegExp(`^${SNAPSHOT_ROOT}/${escapedAgencyId}/versions/[a-f0-9]{64}\\.zip$`);
    if (
      typeof manifest.previousArchiveObject !== 'string' ||
      manifest.previousArchiveObject === manifest.archiveObject ||
      !previousPattern.test(manifest.previousArchiveObject)
    ) {
      throw new Error('GTFS manifest previous archive object is invalid');
    }
  }
  // NJ Transit's archives come from its token-authenticated API, named with an njt:// URL (njTransitApi.ts).
  if (typeof manifest.sourceUrl !== 'string' || !(manifest.sourceUrl.startsWith('https://') || parseNjtUrl(manifest.sourceUrl)?.endpoint === 'getGTFS')) {
    throw new Error('GTFS manifest source URL is invalid');
  }
  if (typeof manifest.publishedAt !== 'string' || Number.isNaN(Date.parse(manifest.publishedAt))) {
    throw new Error('GTFS manifest publication date is invalid');
  }
  if (manifest.serviceEndDate !== null && (typeof manifest.serviceEndDate !== 'string' || !/^\d{8}$/.test(manifest.serviceEndDate))) {
    throw new Error('GTFS manifest service end date is invalid');
  }
  if (
    manifest.sourceLastModified !== null &&
    (typeof manifest.sourceLastModified !== 'string' || Number.isNaN(Date.parse(manifest.sourceLastModified)))
  ) {
    throw new Error('GTFS manifest source modification date is invalid');
  }
  if (!Array.isArray(manifest.files) || !manifest.files.every((file) => isSnapshotFile(file, limits.extractedBytes))) {
    throw new Error('GTFS manifest file list is invalid');
  }

  const names = new Set(manifest.files.map((file) => file.name));
  if (names.size !== manifest.files.length) throw new Error('GTFS manifest contains duplicate files');
  for (const name of REQUIRED_FILES) {
    if (!names.has(name)) throw new Error(`GTFS manifest is missing ${name}`);
  }
  if (!names.has('calendar.txt') && !names.has('calendar_dates.txt')) {
    throw new Error('GTFS manifest has no service calendar');
  }
  if (manifest.version !== snapshotVersion(manifest.files)) {
    throw new Error('GTFS manifest version does not match its runtime files');
  }
  if (manifest.previousDerived !== undefined) {
    // Cleanup deletes what these name, so they must be this agency's prepared objects and nothing else.
    const previous = manifest.previousDerived as Partial<NonNullable<GtfsSnapshotManifest['previousDerived']>> | null;
    const escapedAgency = manifest.agencyId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (
      !previous ||
      typeof previous.object !== 'string' ||
      !new RegExp(`^${SNAPSHOT_ROOT}/${escapedAgency}/derived/[a-f0-9]{64}-v\\d+\\.zip$`).test(previous.object) ||
      (previous.routeFilesPrefix !== undefined &&
        (typeof previous.routeFilesPrefix !== 'string' || !new RegExp(`^${SNAPSHOT_ROOT}/${escapedAgency}/derived/[a-f0-9]{64}/\\d+$`).test(previous.routeFilesPrefix)))
    ) {
      throw new Error('GTFS manifest previous prepared-data reference is invalid');
    }
  }
  if (manifest.derived !== undefined) {
    const derived = manifest.derived as Partial<GtfsSnapshotDerived> | null;
    if (
      !derived ||
      typeof derived !== 'object' ||
      !Number.isInteger(derived.version) ||
      derived.version! < 1 ||
      derived.object !== derivedArchiveObject(manifest.agencyId, manifest.version, derived.version!) ||
      typeof derived.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(derived.sha256) ||
      typeof derived.size !== 'number' ||
      derived.size <= 0 ||
      derived.size > limits.derivedArchiveBytes ||
      (derived.routeFilesPrefix !== undefined && derived.routeFilesPrefix !== derivedRouteFilesPrefix(manifest.agencyId, manifest.version, derived.version!))
    ) {
      throw new Error('GTFS manifest prepared-data archive is invalid');
    }
  }

  return manifest as GtfsSnapshotManifest;
}

export function createGtfsSnapshotManifest(
  agencyId: AgencyId,
  sourceUrl: string,
  archive: Uint8Array,
  extracted: ExtractedGtfsArchive,
  publishedAt = new Date(),
  sourceLastModified: string | null = null,
  previousArchiveObject: string | null = null,
): GtfsSnapshotManifest {
  const version = snapshotVersion(extracted.metadata);
  const archiveSha256 = sha256(archive);
  return {
    agencyId,
    archiveObject: `${SNAPSHOT_ROOT}/${agencyId}/versions/${archiveSha256}.zip`,
    archiveSha256,
    archiveSize: archive.byteLength,
    files: extracted.metadata,
    previousArchiveObject,
    publishedAt: publishedAt.toISOString(),
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    serviceEndDate: extracted.serviceEndDate,
    sourceLastModified,
    sourceUrl,
    version,
  };
}

function bucket(): StorageBucket {
  if (storageBucketForTests) return storageBucketForTests;
  const app = getApps()[0] ?? initializeApp();
  return getStorage(app).bucket();
}

function currentManifestObject(agencyId: AgencyId): string {
  return `${SNAPSHOT_ROOT}/${agencyId}/current.json`;
}

function isNotFound(error: unknown): boolean {
  const code = (error as { code?: number | string } | null)?.code;
  return code === 404 || code === '404';
}

function isPreconditionFailed(error: unknown): boolean {
  const code = (error as { code?: number | string } | null)?.code;
  return code === 412 || code === '412';
}

function boundedStoredObjectSize(value: unknown, maximum: number, label: string): number {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size <= 0 || size > maximum) {
    throw new Error(`${label} size is outside the allowed range`);
  }
  return size;
}

async function readCurrentManifest(agencyId: AgencyId): Promise<CurrentManifest> {
  const storage = bucket();
  const object = currentManifestObject(agencyId);

  // Pin the download to the generation whose metadata we read. Without this, an overwrite
  // between getMetadata() and download() could pair stale JSON with a newer generation and
  // defeat the compare-and-swap used when publishing below.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [metadata] = await storage.file(object).getMetadata();
      if (metadata.generation === undefined) throw new Error('GTFS manifest has no storage generation');
      const generation = metadata.generation;
      const declaredSize = Number(metadata.size);
      if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > MAX_MANIFEST_BYTES) {
        return {
          generation,
          invalidMessage: 'GTFS manifest size is outside the allowed range',
          manifest: null,
        };
      }
      const [data] = await storage.file(object, { generation }).download();
      if (data.length !== declaredSize) {
        return {
          generation,
          invalidMessage: 'GTFS manifest size changed during download',
          manifest: null,
        };
      }
      try {
        return {
          generation,
          manifest: parseGtfsSnapshotManifest(JSON.parse(data.toString('utf8')) as unknown, agencyId),
        };
      } catch (error) {
        return {
          generation,
          invalidMessage: error instanceof Error ? error.message : String(error),
          manifest: null,
        };
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
      if (attempt === 0) continue;
    }
  }

  return { generation: 0, manifest: null };
}

async function downloadArchive(
  sourceUrl: string,
  maxBytes: number,
  headers: Record<string, string> = {},
): Promise<{ archive: Buffer; sourceLastModified: string | null }> {
  const response = await fetchUpstream(sourceUrl, {
    headers: { 'User-Agent': 'Pathly-GTFS-Refresh/1.0', ...headers },
    // Sources are version-controlled HTTPS URLs. Refuse redirects so a compromised upstream
    // cannot turn the scheduled server-side fetch into a request to an internal endpoint.
    redirect: 'error',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GTFS source returned HTTP ${response.status}`);

  const declaredSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
    throw new Error(`GTFS source declared ${declaredSize} bytes, above the allowed size`);
  }
  if (!response.body) throw new Error('GTFS source returned no body');

  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('GTFS source exceeded the allowed download size');
    }
    chunks.push(Buffer.from(value));
  }
  const lastModified = response.headers.get('last-modified');
  const sourceLastModified = lastModified && !Number.isNaN(Date.parse(lastModified))
    ? new Date(lastModified).toISOString()
    : null;
  return { archive: Buffer.concat(chunks, total), sourceLastModified };
}

async function ensureSnapshotArchive(
  storage: ReturnType<typeof bucket>,
  manifest: GtfsSnapshotManifest,
  archive: Buffer,
): Promise<void> {
  const save = (ifGenerationMatch: number | string) =>
    storage.file(manifest.archiveObject).save(archive, {
      metadata: { cacheControl: 'private, max-age=31536000, immutable', contentType: 'application/zip' },
      preconditionOpts: { ifGenerationMatch },
      resumable: archive.length >= 5 * 1024 * 1024,
      validation: 'crc32c',
    });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await save(0);
      return;
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error;
    }

    try {
      const [metadata] = await storage.file(manifest.archiveObject).getMetadata();
      if (metadata.generation === undefined) throw new Error('GTFS archive has no storage generation');
      const generation = metadata.generation;
      const declaredSize = Number(metadata.size);
      const canDownload = Number.isSafeInteger(declaredSize) && declaredSize > 0 && declaredSize <= snapshotLimitsFor(manifest.agencyId).archiveBytes;
      if (canDownload && declaredSize === manifest.archiveSize) {
        const [existing] = await storage.file(manifest.archiveObject, { generation }).download();
        if (existing.length === declaredSize && sha256(existing) === manifest.archiveSha256) return;
      }

      logger.error('Repairing corrupt immutable GTFS archive', {
        agencyId: manifest.agencyId,
        event: 'gtfs_snapshot_archive_repair',
        version: manifest.version,
      });
      try {
        await save(generation);
        return;
      } catch (error) {
        if (!isPreconditionFailed(error)) throw error;
      }
    } catch (error) {
      if (!isNotFound(error) || attempt > 0) throw error;
    }
  }

  throw new Error('GTFS archive changed repeatedly while it was being verified');
}

async function snapshotArchiveMatches(
  storage: ReturnType<typeof bucket>,
  manifest: GtfsSnapshotManifest,
): Promise<boolean> {
  try {
    const [metadata] = await storage.file(manifest.archiveObject).getMetadata();
    if (metadata.generation === undefined) return false;
    const declaredSize = Number(metadata.size);
    if (
      !Number.isSafeInteger(declaredSize) ||
      declaredSize !== manifest.archiveSize ||
      declaredSize <= 0 ||
      declaredSize > snapshotLimitsFor(manifest.agencyId).archiveBytes
    ) {
      return false;
    }
    const [existing] = await storage.file(manifest.archiveObject, { generation: metadata.generation }).download();
    return existing.length === declaredSize && sha256(existing) === manifest.archiveSha256;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

// Fixed entry times make the prepared archive's bytes depend only on its contents, so a rebuild
// of the same snapshot can be recognised as the archive another run already published.
const DERIVED_ZIP_MTIME = new Date('2000-01-01T00:00:00Z');

async function zipDirectory(dir: string): Promise<Buffer> {
  const entries: Zippable = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(dir, path).split(sep).join('/');
    entries[name] = new Uint8Array(await readFile(path));
  }
  const sorted: Zippable = {};
  for (const name of Object.keys(entries).sort()) sorted[name] = entries[name]!;
  return Buffer.from(zipSync(sorted, { level: 6, mtime: DERIVED_ZIP_MTIME }));
}

/** Runs the deploy-time builder (gtfsDerivedBuild.ts) on a snapshot's files and zips its output. */
async function buildDerivedArchive(agencyId: AgencyId, files: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const stagingDir = join(tmpdir(), 'pathly-gtfs-build', `${agencyId}-${randomUUID()}`);
  const feedDir = join(stagingDir, 'feed');
  const derivedDir = join(stagingDir, 'derived');
  try {
    await mkdir(feedDir, { recursive: true });
    await Promise.all([...files].map(([name, data]) => writeFile(join(feedDir, name), data)));
    await buildDerivedData(agencyId, feedDir, derivedDir);
    return await zipDirectory(derivedDir);
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

/**
 * For an agency with on-demand route files: builds its prepared files, uploads each route's stop
 * times and geometry as its own object, and zips only the indexes plus route-files.json (their
 * sizes and hashes). Objects already uploaded for this version (an earlier, interrupted run) are
 * kept: their names are fixed by the snapshot and format versions.
 */
async function buildSplitDerivedArchive(
  storage: ReturnType<typeof bucket>,
  agencyId: AgencyId,
  version: string,
  files: ReadonlyMap<string, Buffer>,
): Promise<{ archive: Buffer; routeFilesPrefix: string }> {
  const stagingDir = join(tmpdir(), 'pathly-gtfs-build', `${agencyId}-${randomUUID()}`);
  const feedDir = join(stagingDir, 'feed');
  const derivedDir = join(stagingDir, 'derived');
  const prefix = derivedRouteFilesPrefix(agencyId, version, DERIVED_VERSION);
  try {
    await mkdir(feedDir, { recursive: true });
    await Promise.all([...files].map(([name, data]) => writeFile(join(feedDir, name), data)));
    await buildDerivedData(agencyId, feedDir, derivedDir);

    const routeFiles = (await readdir(derivedDir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(derivedDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((name) => ON_DEMAND_FILE_PATTERN.test(name))
      .sort();
    const index: RouteFileIndex = {};
    for (let start = 0; start < routeFiles.length; start += ROUTE_FILE_UPLOAD_CONCURRENCY) {
      await Promise.all(routeFiles.slice(start, start + ROUTE_FILE_UPLOAD_CONCURRENCY).map(async (name) => {
        const data = await readFile(join(derivedDir, name));
        index[name] = { size: data.length, sha256: sha256(data) };
        try {
          await storage.file(`${prefix}/${name}`).save(data, {
            metadata: { cacheControl: 'private, max-age=31536000, immutable', contentType: name.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
            preconditionOpts: { ifGenerationMatch: 0 },
            resumable: false,
            validation: 'crc32c',
          });
        } catch (error) {
          if (!isPreconditionFailed(error)) throw error;
        }
        await rm(join(derivedDir, name));
      }));
    }
    const sortedIndex: RouteFileIndex = {};
    for (const name of Object.keys(index).sort()) sortedIndex[name] = index[name]!;
    await writeFile(join(derivedDir, ROUTE_FILES_INDEX), JSON.stringify(sortedIndex));
    return { archive: await zipDirectory(derivedDir), routeFilesPrefix: prefix };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

/**
 * One on-demand route file from Cloud Storage, checked against the size and hash its core
 * archive's route-files.json lists; anything else is rejected.
 */
export async function downloadRouteFile(object: string, expected: { size: number; sha256: string }): Promise<Buffer> {
  if (!Number.isSafeInteger(expected.size) || expected.size <= 0 || expected.size > MAX_ROUTE_FILE_BYTES) {
    throw new Error('GTFS route file size is outside the allowed range');
  }
  const [data] = await withTimeout(bucket().file(object).download(), DOWNLOAD_TIMEOUT_MS, 'GTFS route file download timed out');
  if (data.length !== expected.size || sha256(data) !== expected.sha256) throw new Error('GTFS route file does not match its index');
  return data;
}

/**
 * Uploads a snapshot version's prepared archive. Its object name is fixed by the snapshot and
 * format versions, so an archive another run already published for them is kept (and described
 * as-is) rather than replaced underneath instances that may be reading it.
 */
async function publishDerivedArchive(
  storage: ReturnType<typeof bucket>,
  agencyId: AgencyId,
  version: string,
  archive: Buffer,
): Promise<GtfsSnapshotDerived> {
  const object = derivedArchiveObject(agencyId, version, DERIVED_VERSION);
  const maxDerivedBytes = snapshotLimitsFor(agencyId).derivedArchiveBytes;
  if (archive.length > maxDerivedBytes) throw new Error('Prepared GTFS archive exceeds the allowed size');
  const save = (ifGenerationMatch: number | string) =>
    storage.file(object).save(archive, {
      metadata: { cacheControl: 'private, max-age=31536000, immutable', contentType: 'application/zip' },
      preconditionOpts: { ifGenerationMatch },
      resumable: archive.length >= 5 * 1024 * 1024,
      validation: 'crc32c',
    });
  const described = (data: Buffer): GtfsSnapshotDerived => ({ version: DERIVED_VERSION, object, sha256: sha256(data), size: data.length });

  try {
    await save(0);
    return described(archive);
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
  }
  const [metadata] = await storage.file(object).getMetadata();
  if (metadata.generation === undefined) throw new Error('Prepared GTFS archive has no storage generation');
  const size = Number(metadata.size);
  if (Number.isSafeInteger(size) && size > 0 && size <= maxDerivedBytes) {
    const [existing] = await storage.file(object, { generation: metadata.generation }).download();
    if (existing.length === size) return described(existing);
  }
  await save(metadata.generation);
  return described(archive);
}

/**
 * Builds and publishes a snapshot's prepared archive. Never fails the refresh: without it,
 * instances read the snapshot's raw files (slower, same results).
 */
async function tryPublishDerived(
  storage: ReturnType<typeof bucket>,
  agencyId: AgencyId,
  version: string,
  files: ReadonlyMap<string, Buffer>,
): Promise<GtfsSnapshotDerived | undefined> {
  try {
    if (AGENCY_CONFIGS[agencyId].onDemandRouteFiles && !derivedArchiveBuilderForTests) {
      const { archive, routeFilesPrefix } = await buildSplitDerivedArchive(storage, agencyId, version, files);
      return { ...(await publishDerivedArchive(storage, agencyId, version, archive)), routeFilesPrefix };
    }
    const build = derivedArchiveBuilderForTests ?? buildDerivedArchive;
    return await publishDerivedArchive(storage, agencyId, version, await build(agencyId, files));
  } catch (error) {
    logger.error('Could not prepare GTFS snapshot timetable indexes', {
      agencyId,
      event: 'gtfs_snapshot_derived_failed',
      reason: error instanceof Error ? error.message : String(error),
      version,
    });
    return undefined;
  }
}

/**
 * Days of published service left at which a refresh warns (and the alert on it emails): a few
 * nightly refreshes from riders seeing no timetable at all.
 */
const SERVICE_ENDING_WARNING_DAYS = 3;

export async function refreshGtfsSnapshot(agencyId: AgencyId): Promise<'published' | 'unchanged' | 'waiting for start date'> {
  const config = AGENCY_CONFIGS[agencyId];
  // Capture the publication generation before the network fetch. A slower invocation that
  // started against an older pointer must not be allowed to overwrite a newer run that wins
  // while this one is still downloading or validating its source feed.
  const current = await readCurrentManifest(agencyId);
  const limits = snapshotLimitsFor(agencyId);
  const downloaded = await downloadArchive(config.staticFeedUrl, limits.archiveBytes, config.staticFeedHeaders);
  const { sourceLastModified } = downloaded;
  const filled = config.fillTripDirections ? fillTripDirections(downloaded.archive) : downloaded.archive;
  // PATH's platforms as stations (gtfsTransforms.ts).
  const archive = transformSourceArchive(config, filled);
  const extracted = extractGtfsArchive(archive, { limits });
  if (gtfsFeedShouldWaitForStart(extracted, current.manifest?.serviceEndDate)) {
    logger.info('Keeping the published GTFS snapshot until the new feed starts', { agencyId, event: 'gtfs_feed_not_started' });
    return 'waiting for start date';
  }
  validateAgencySnapshotContract(agencyId, extracted);
  const daysOfServiceRemaining = assertGtfsServiceIsCurrent(extracted);
  // Only when it's serious: agencies keep extending feeds that cover a few weeks (the subway's
  // only ever covers one), so a feed this close to its end means renewals stopped coming.
  if (daysOfServiceRemaining <= SERVICE_ENDING_WARNING_DAYS) {
    logger.warn('GTFS source feed is nearing the end of published service', {
      agencyId,
      daysOfServiceRemaining,
      event: 'gtfs_service_expiring',
      serviceEndDate: extracted.serviceEndDate,
    });
  }
  const manifest = createGtfsSnapshotManifest(
    agencyId,
    config.staticFeedUrl,
    archive,
    extracted,
    new Date(),
    sourceLastModified,
    null,
  );
  const contentUnchanged = current.manifest?.version === manifest.version;
  manifest.previousArchiveObject = contentUnchanged
    ? current.manifest?.previousArchiveObject ?? null
    : current.manifest?.archiveObject ?? null;
  // The Last-Modified checks guard against publishing an older feed over a newer one. When the
  // content is identical there's nothing to roll back, and some servers report slightly different
  // times on each request (NICE's moves by a second), so the published watermark is just kept.
  // (A missing Last-Modified is still rejected below.)
  if (contentUnchanged && current.manifest?.sourceLastModified && manifest.sourceLastModified
    && Date.parse(manifest.sourceLastModified) < Date.parse(current.manifest.sourceLastModified)) {
    manifest.sourceLastModified = current.manifest.sourceLastModified;
  }
  if (current.manifest?.sourceLastModified && !manifest.sourceLastModified) {
    throw new Error('GTFS source omitted Last-Modified after previously providing it');
  }
  if (current.manifest?.sourceLastModified && manifest.sourceLastModified) {
    const previousModifiedAt = Date.parse(current.manifest.sourceLastModified);
    const nextModifiedAt = Date.parse(manifest.sourceLastModified);
    if (nextModifiedAt < previousModifiedAt) {
      throw new Error(
        `GTFS source Last-Modified moved backward from ${current.manifest.sourceLastModified} to ${manifest.sourceLastModified}`,
      );
    }
    if (nextModifiedAt === previousModifiedAt && manifest.version !== current.manifest.version) {
      throw new Error('GTFS source changed content without advancing Last-Modified');
    }
  }
  if (current.invalidMessage) {
    logger.warn('Replacing invalid GTFS manifest', {
      agencyId,
      event: 'gtfs_snapshot_manifest_repair',
      reason: current.invalidMessage,
    });
  }
  const storage = bucket();
  if (contentUnchanged) {
    // A source can repackage the same runtime CSVs with different ZIP metadata or ignored
    // files. Keep the already-published archive so warm instances do not rehydrate/reindex.
    let archiveChanged = false;
    let refreshedManifest: GtfsSnapshotManifest = current.manifest!;
    // Snapshots published before prepared output existed (or in an older format) gain it here,
    // without a new snapshot version, since the freshly downloaded feed has identical content.
    const backfilledDerived = current.manifest!.derived?.version === DERIVED_VERSION
      ? undefined
      : await tryPublishDerived(storage, agencyId, manifest.version, extracted.files);
    if (backfilledDerived) refreshedManifest = { ...refreshedManifest, derived: backfilledDerived };
    if (!(await snapshotArchiveMatches(storage, current.manifest!))) {
      await ensureSnapshotArchive(storage, manifest, archive);
      archiveChanged = current.manifest!.archiveObject !== manifest.archiveObject;
      refreshedManifest = {
        ...refreshedManifest,
        archiveObject: manifest.archiveObject,
        archiveSha256: manifest.archiveSha256,
        archiveSize: manifest.archiveSize,
      };
    }
    if (!archiveChanged && !backfilledDerived && current.manifest!.sourceLastModified === manifest.sourceLastModified) {
      logger.info('GTFS snapshot is unchanged', { agencyId, event: 'gtfs_snapshot_unchanged', version: manifest.version });
      return 'unchanged';
    }

    refreshedManifest = {
      ...refreshedManifest,
      publishedAt: manifest.publishedAt,
      sourceLastModified: manifest.sourceLastModified,
    };
    try {
      await storage.file(currentManifestObject(agencyId)).save(JSON.stringify(refreshedManifest), {
        metadata: { cacheControl: 'no-store', contentType: 'application/json' },
        preconditionOpts: { ifGenerationMatch: current.generation },
        resumable: false,
        validation: 'crc32c',
      });
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error;
      const latest = await readCurrentManifest(agencyId);
      if (latest.manifest?.version === manifest.version) {
        return 'unchanged';
      }
      throw new Error('GTFS manifest changed while its source watermark was being refreshed', { cause: error });
    }
    if (backfilledDerived) {
      logger.info('Added prepared timetable indexes to GTFS snapshot', {
        agencyId,
        derivedVersion: backfilledDerived.version,
        event: 'gtfs_snapshot_derived_backfilled',
        version: manifest.version,
      });
    }
    logger.info('GTFS snapshot is unchanged', { agencyId, event: 'gtfs_snapshot_unchanged', version: manifest.version });
    return 'unchanged';
  }

  await ensureSnapshotArchive(storage, manifest, archive);
  const derived = await tryPublishDerived(storage, agencyId, manifest.version, extracted.files);
  if (derived) manifest.derived = derived;
  const replaced = current.manifest;
  if (replaced?.derived) {
    manifest.previousDerived = {
      object: replaced.derived.object,
      ...(replaced.derived.routeFilesPrefix ? { routeFilesPrefix: replaced.derived.routeFilesPrefix } : {}),
    };
  }

  try {
    // Publishing the small manifest last makes the version switch atomic for every reader.
    // The generation precondition also prevents an overlapping, slower invocation from
    // replacing a manifest that a newer invocation has already published.
    await storage.file(currentManifestObject(agencyId)).save(JSON.stringify(manifest), {
      metadata: { cacheControl: 'no-store', contentType: 'application/json' },
      preconditionOpts: { ifGenerationMatch: current.generation },
      resumable: false,
      validation: 'crc32c',
    });
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
    const latest = await readCurrentManifest(agencyId);
    if (latest.manifest?.version === manifest.version) {
      return 'unchanged';
    }
    throw new Error('GTFS manifest changed during publication; retrying with a fresh source feed', { cause: error });
  }

  logger.info('Published GTFS snapshot', {
    agencyId,
    archiveBytes: manifest.archiveSize,
    event: 'gtfs_snapshot_published',
    fileCount: manifest.files.length,
    serviceEndDate: manifest.serviceEndDate,
    version: manifest.version,
  });
  if (replaced) {
    // Best effort: storage cleanup must never fail the publication it follows.
    await retireVersion(storage, agencyId, replaced, manifest).catch((error: unknown) => {
      logger.warn('Could not delete a retired GTFS snapshot version', {
        agencyId,
        event: 'gtfs_snapshot_retire_failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return 'published';
}

/** A retired version must have stopped being current this long ago, so instances have moved off it. */
const RETIRE_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const RETIRE_DELETE_CONCURRENCY = 32;

/**
 * After `latest` replaces `replaced`, deletes the version `replaced` itself had replaced (two
 * publications back): its archive, its prepared archive, and, for on-demand agencies, every route
 * file its route-files.json lists. Only kept-version objects are spared, and nothing is deleted
 * unless `replaced` has been current for a day (instances re-check the manifest every few minutes).
 * Objects are deleted by name, since the writer may not list the bucket.
 */
async function retireVersion(
  storage: StorageBucket,
  agencyId: AgencyId,
  replaced: GtfsSnapshotManifest,
  latest: GtfsSnapshotManifest,
  nowMs = Date.now(),
): Promise<number> {
  const retiredArchive = replaced.previousArchiveObject;
  const retiredDerived = replaced.previousDerived;
  if (!retiredArchive && !retiredDerived) return 0;
  if (nowMs - Date.parse(replaced.publishedAt) < RETIRE_MIN_AGE_MS) {
    logger.info('Keeping a recently retired GTFS snapshot version', { agencyId, event: 'gtfs_snapshot_retire_deferred', version: replaced.version });
    return 0;
  }

  // Never delete anything the two live versions use (a feed can return to earlier content).
  const live = new Set([latest.archiveObject, replaced.archiveObject, latest.derived?.object, replaced.derived?.object].filter(Boolean));
  const livePrefixes = [latest.derived?.routeFilesPrefix, replaced.derived?.routeFilesPrefix].filter((prefix): prefix is string => Boolean(prefix));
  const doomed: string[] = [];
  if (retiredDerived?.routeFilesPrefix && !livePrefixes.includes(retiredDerived.routeFilesPrefix) && !live.has(retiredDerived.object)) {
    // The route files are listed in their own core archive's route-files.json.
    const [core] = await storage.file(retiredDerived.object).download();
    const index = unzipSync(new Uint8Array(core), { filter: (entry) => entry.name === ROUTE_FILES_INDEX })[ROUTE_FILES_INDEX];
    if (index) {
      for (const name of Object.keys(JSON.parse(Buffer.from(index).toString('utf-8')) as RouteFileIndex)) {
        if (ON_DEMAND_FILE_PATTERN.test(name)) doomed.push(`${retiredDerived.routeFilesPrefix}/${name}`);
      }
    }
  }
  if (retiredDerived && !live.has(retiredDerived.object)) doomed.push(retiredDerived.object);
  if (retiredArchive && !live.has(retiredArchive)) doomed.push(retiredArchive);

  for (let start = 0; start < doomed.length; start += RETIRE_DELETE_CONCURRENCY) {
    await Promise.all(doomed.slice(start, start + RETIRE_DELETE_CONCURRENCY).map((name) => storage.file(name).delete({ ignoreNotFound: true })));
  }
  if (doomed.length > 0) {
    logger.info('Deleted a retired GTFS snapshot version', { agencyId, deleted: doomed.length, event: 'gtfs_snapshot_retired' });
  }
  return doomed.length;
}

function lastRefreshObject(agencyId: AgencyId): string {
  return `${SNAPSHOT_ROOT}/${agencyId}/last-refresh.json`;
}

/** The outcome of an agency's most recent scheduled refresh, for the admin status page. */
export type GtfsRefreshOutcome = { at: string; ok: boolean; result?: 'published' | 'unchanged' | 'waiting for start date'; message?: string };

/** Best effort: a status write must never fail the refresh it describes. */
async function recordRefreshOutcome(agencyId: AgencyId, outcome: GtfsRefreshOutcome): Promise<void> {
  try {
    await bucket().file(lastRefreshObject(agencyId)).save(JSON.stringify(outcome), { contentType: 'application/json', resumable: false });
  } catch (error) {
    logger.warn('Could not record GTFS refresh outcome', { agencyId, reason: error instanceof Error ? error.message : String(error) });
  }
}

export async function readLastRefreshOutcome(agencyId: AgencyId): Promise<GtfsRefreshOutcome | null> {
  try {
    const [data] = await bucket().file(lastRefreshObject(agencyId)).download();
    const parsed = JSON.parse(data.toString('utf8')) as Partial<GtfsRefreshOutcome>;
    if (typeof parsed.at !== 'string' || typeof parsed.ok !== 'boolean') return null;
    return {
      at: parsed.at,
      ok: parsed.ok,
      ...(parsed.result === 'published' || parsed.result === 'unchanged' ? { result: parsed.result } : {}),
      ...(typeof parsed.message === 'string' ? { message: parsed.message.slice(0, 300) } : {}),
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

// The app's list of every line (listTransitLines), saved by each daily refresh so a cold instance
// can answer it without downloading every agency's timetables.
const LINE_INDEX_OBJECT = `${SNAPSHOT_ROOT}/lines.json`;
let lineIndexCache: { format: number; readAtMs: number; lines: Promise<unknown[] | null> } | undefined;

/** Saves the line list built from the current snapshots; `format` marks how it was built. */
export async function saveLineIndex(format: number, lines: readonly unknown[]): Promise<void> {
  await bucket().file(LINE_INDEX_OBJECT).save(JSON.stringify({ format, builtAt: new Date().toISOString(), lines }), { contentType: 'application/json', resumable: false });
}

/**
 * The saved line list, or null when there is none of this `format` (a deploy that changed how
 * lines are built ignores the old one until the next refresh) or it can't be read: the caller
 * then builds it from the timetables. Kept for a few minutes per instance.
 */
export function readLineIndex(format: number, nowMs = Date.now()): Promise<unknown[] | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  if (lineIndexCache && lineIndexCache.format === format && nowMs - lineIndexCache.readAtMs < MANIFEST_CHECK_INTERVAL_MS) return lineIndexCache.lines;
  const lines = withTimeout(bucket().file(LINE_INDEX_OBJECT).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'line index read timed out')
    .then(([data]) => {
      const parsed = JSON.parse(data.toString('utf8')) as { format?: unknown; lines?: unknown };
      return parsed.format === format && Array.isArray(parsed.lines) && parsed.lines.length > 0 ? parsed.lines : null;
    })
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read the saved line list', { reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
  lineIndexCache = { format, readAtMs: nowMs, lines };
  return lines;
}

// Every searchable stop with its lines (stopSearch.ts), saved by each daily refresh so a cold
// search reads one small file instead of downloading every agency's timetables.
const STOP_SEARCH_INDEX_OBJECT = `${SNAPSHOT_ROOT}/stops.json`;

export async function saveStopSearchIndexObject(body: string): Promise<void> {
  await bucket().file(STOP_SEARCH_INDEX_OBJECT).save(body, { contentType: 'application/json', resumable: false });
}

/** The saved stop search index's text, or null when there is none or it can't be read. */
export function readStopSearchIndexObject(): Promise<string | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  return withTimeout(bucket().file(STOP_SEARCH_INDEX_OBJECT).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'stop search index read timed out')
    .then(([data]) => data.toString('utf8'))
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read the stop search index', { reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
}

// Each agency's lines as the map layers draw them (gtfsDiscovery.ts's getAgencyLines), saved by
// each daily refresh so a cold instance answers without loading the agency's timetables.
const mapLinesObject = (agencyId: AgencyId) => `${SNAPSHOT_ROOT}/map-lines/${agencyId}.json`;
const mapLinesCache = new Map<AgencyId, { readAtMs: number; lines: Promise<unknown[] | null> }>();

export async function saveMapLines(agencyId: AgencyId, format: number, lines: readonly unknown[]): Promise<void> {
  await bucket().file(mapLinesObject(agencyId)).save(JSON.stringify({ format, lines }), { contentType: 'application/json', resumable: false });
}

/** The saved lines, or null when there are none of this `format` or they can't be read. Kept for a few minutes per instance. */
export function readMapLines(agencyId: AgencyId, format: number, nowMs = Date.now()): Promise<unknown[] | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  const cached = mapLinesCache.get(agencyId);
  if (cached && nowMs - cached.readAtMs < MANIFEST_CHECK_INTERVAL_MS) return cached.lines;
  const lines = withTimeout(bucket().file(mapLinesObject(agencyId)).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'map lines read timed out')
    .then(([data]) => {
      const parsed = JSON.parse(data.toString('utf8')) as { format?: unknown; lines?: unknown };
      return parsed.format === format && Array.isArray(parsed.lines) && parsed.lines.length > 0 ? parsed.lines : null;
    })
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read the saved map lines', { agencyId, reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
  mapLinesCache.set(agencyId, { readAtMs: nowMs, lines });
  return lines;
}

// The nearby index (gtfsNearbyIndex.ts): per agency, what a nearby search reads, saved by each
// daily refresh so a search reads a small file instead of downloading the agency's timetables.
const NEARBY_INDEX_ROOT = `${SNAPSHOT_ROOT}/nearby`;
const NEARBY_INDEX_NAME = /^[a-z0-9-]+\.json$/;

function nearbyIndexObject(name: string): string {
  if (!NEARBY_INDEX_NAME.test(name)) throw new Error(`Invalid nearby index name: ${name}`);
  return `${NEARBY_INDEX_ROOT}/${name}`;
}

/** Saves one nearby index file ("<agencyId>.json", or "coverage.json" last). */
export async function saveNearbyIndexObject(name: string, body: string): Promise<void> {
  await bucket().file(nearbyIndexObject(name)).save(body, { contentType: 'application/json', resumable: false });
}

/** One nearby index file's text, or null when there is none or it can't be read (the search then uses the timetables). */
export function readNearbyIndexObject(name: string): Promise<string | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  return withTimeout(bucket().file(nearbyIndexObject(name)).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'nearby index read timed out')
    .then(([data]) => data.toString('utf8'))
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read the nearby index', { file: name, reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
}

// Every agency's routing timetable in one file (plannerPack.ts), for a cold trip planner.
const PLANNER_PACK_OBJECT = `${SNAPSHOT_ROOT}/planner.bin`;

export async function savePlannerPackObject(body: Buffer): Promise<void> {
  await bucket().file(PLANNER_PACK_OBJECT).save(body, { contentType: 'application/octet-stream', resumable: false });
}

/** The planner pack, or null when there is none or it can't be read. */
export function readPlannerPackObject(): Promise<Buffer | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  return withTimeout(bucket().file(PLANNER_PACK_OBJECT).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'planner pack read timed out')
    .then(([data]) => data)
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read the planner pack', { reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
}

// Each route's line and stops (gtfsRouteShapes.ts), one small file per route.
const routeShapeObject = (agencyId: AgencyId, routeId: string) => `${SNAPSHOT_ROOT}/route-shapes/${agencyId}/${encodeURIComponent(routeId)}.json`;

export async function saveRouteShapeObject(agencyId: AgencyId, routeId: string, body: string): Promise<void> {
  await bucket().file(routeShapeObject(agencyId, routeId)).save(body, { contentType: 'application/json', resumable: false });
}

/** One route's saved file, or null when there is none or it can't be read. */
export function readRouteShapeObject(agencyId: AgencyId, routeId: string): Promise<string | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  return withTimeout(bucket().file(routeShapeObject(agencyId, routeId)).download(), SNAPSHOT_CHECK_TIMEOUT_MS, 'route shape read timed out')
    .then(([data]) => data.toString('utf8'))
    .catch((error: unknown) => {
      if (!isNotFound(error)) logger.warn('Could not read a saved route shape', { agencyId, reason: error instanceof Error ? error.message : String(error) });
      return null;
    });
}

const snapshotVersionCache = new Map<AgencyId, { readAtMs: number; version: Promise<string | null> }>();

/**
 * The version of the agency's published snapshot, checked at most every few minutes per instance,
 * or null when there is none or it can't be read. Saved files built from an older version aren't used.
 */
export function currentSnapshotVersion(agencyId: AgencyId, nowMs = Date.now()): Promise<string | null> {
  if (!remoteSnapshotsEnabled()) return Promise.resolve(null);
  const cached = snapshotVersionCache.get(agencyId);
  if (cached && nowMs - cached.readAtMs < MANIFEST_CHECK_INTERVAL_MS) return cached.version;
  const version = withTimeout(readCurrentManifest(agencyId), SNAPSHOT_CHECK_TIMEOUT_MS, 'GTFS manifest check timed out')
    .then((current) => current.manifest?.version ?? null)
    .catch(() => null);
  snapshotVersionCache.set(agencyId, { readAtMs: nowMs, version });
  return version;
}

/** The published snapshot's identity and age, or why there is none (admin status page). */
export type GtfsSnapshotSummary =
  | { state: 'published'; version: string; publishedAt: string; serviceEndDate: string | null; hasDerived: boolean }
  | { state: 'missing' }
  | { state: 'invalid'; message: string };

export async function readSnapshotSummary(agencyId: AgencyId): Promise<GtfsSnapshotSummary> {
  const current = await readCurrentManifest(agencyId);
  if (current.manifest) {
    const { version, publishedAt, serviceEndDate, derived } = current.manifest;
    return { state: 'published', version, publishedAt, serviceEndDate, hasDerived: Boolean(derived) };
  }
  return current.invalidMessage ? { state: 'invalid', message: current.invalidMessage } : { state: 'missing' };
}

export async function refreshAllGtfsSnapshots(): Promise<void> {
  const failures: { agencyId: AgencyId; message: string }[] = [];
  for (const agencyId of Object.keys(AGENCY_CONFIGS) as AgencyId[]) {
    // NJ Transit's timetables need its developer account: until it's set, they're skipped, not failed.
    const njt = /^njt:\/\/(rail|bus)\//.exec(AGENCY_CONFIGS[agencyId].staticFeedUrl);
    if (njt && !njtConfigured(njt[1] as NjtSystem)) {
      logger.info('GTFS snapshot refresh skipped: no NJ Transit developer account', { agencyId, event: 'gtfs_refresh_skipped' });
      continue;
    }
    try {
      const result = await refreshGtfsSnapshot(agencyId);
      await recordRefreshOutcome(agencyId, { at: new Date().toISOString(), ok: true, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ agencyId, message });
      logger.error('GTFS snapshot refresh failed', { agencyId, event: 'gtfs_refresh_failed', reason: message });
      await recordRefreshOutcome(agencyId, { at: new Date().toISOString(), ok: false, message });
    }
  }

  if (failures.length > 0) {
    throw new Error(`GTFS refresh failed for ${failures.map(({ agencyId }) => agencyId).join(', ')}`);
  }
  logger.info('Completed GTFS snapshot refresh', {
    agencyCount: Object.keys(AGENCY_CONFIGS).length,
    event: 'gtfs_refresh_completed',
  });
}

function remoteSnapshotsEnabled(): boolean {
  const override = process.env.GTFS_USE_CLOUD_STORAGE;
  if (override === 'true') return true;
  if (override === 'false') return false;
  return Boolean(process.env.K_SERVICE);
}

function assertExtractedMatchesManifest(extracted: ExtractedGtfsArchive, manifest: GtfsSnapshotManifest, skipped: ReadonlySet<string> = new Set()): void {
  const actual = new Map(extracted.metadata.map((file) => [file.name, file]));
  const expectedFiles = manifest.files.filter((file) => !skipped.has(file.name));
  if (actual.size !== expectedFiles.length) throw new Error('GTFS snapshot file count does not match its manifest');
  for (const expected of expectedFiles) {
    const file = actual.get(expected.name);
    if (!file || file.size !== expected.size || file.sha256 !== expected.sha256) {
      throw new Error(`GTFS snapshot file ${expected.name} does not match its manifest`);
    }
  }
}

// A prepared archive holds only these files; anything else (or any nested path) is rejected.
const DERIVED_ENTRY_PATTERN = /^(?:manifest\.json|stop-indexes\.json|route-files\.json|routing\.bin|(?:stop_times|geometry)\/[^/\\]+\.json)$/;

/**
 * The snapshot's prepared files, verified against its manifest, or undefined (logged) when they
 * can't be used — hydration then writes the raw files and the loaders scan them as before.
 */
async function tryLoadDerivedFiles(
  storage: ReturnType<typeof bucket>,
  manifest: GtfsSnapshotManifest,
): Promise<Map<string, Uint8Array> | undefined> {
  const derived = manifest.derived!;
  try {
    const [metadata] = await storage.file(derived.object).getMetadata();
    if (metadata.generation === undefined) throw new Error('prepared archive has no storage generation');
    const declaredSize = boundedStoredObjectSize(metadata.size, snapshotLimitsFor(manifest.agencyId).derivedArchiveBytes, 'Prepared GTFS archive');
    if (declaredSize !== derived.size) throw new Error('prepared archive size does not match its manifest');
    const [archive] = await storage.file(derived.object, { generation: metadata.generation }).download();
    if (archive.length !== declaredSize || sha256(archive) !== derived.sha256) {
      throw new Error('prepared archive does not match its manifest');
    }

    let extractedBytes = 0;
    const entries = unzipSync(new Uint8Array(archive), {
      filter: (file) => {
        if (!DERIVED_ENTRY_PATTERN.test(file.name)) throw new Error(`unexpected prepared archive entry ${file.name}`);
        extractedBytes += file.originalSize;
        if (extractedBytes > snapshotLimitsFor(manifest.agencyId).derivedExtractedBytes) throw new Error('prepared archive expands beyond the allowed size');
        return true;
      },
    });
    if (!entries['manifest.json'] || !entries['stop-indexes.json']) throw new Error('prepared archive is incomplete');
    return new Map(Object.entries(entries));
  } catch (error) {
    logger.warn('Using raw GTFS files because prepared timetable indexes are unavailable', {
      agencyId: manifest.agencyId,
      event: 'gtfs_snapshot_derived_unavailable',
      reason: error instanceof Error ? error.message : String(error),
      version: manifest.version,
    });
    return undefined;
  }
}

type HydratedFile = { size: number; sha256: string };
const snapshotInstallations = new Map<string, Promise<void>>();

/** A content-addressed name alone does not establish that a prior hydration completed. */
async function cachedSnapshotMatches(dataDir: string, expected: ReadonlyMap<string, HydratedFile>): Promise<boolean> {
  try {
    if (!(await lstat(dataDir)).isDirectory()) return false;
    let files = 0;
    const checkDirectory = async (directory: string, prefix = ''): Promise<boolean> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const name = join(prefix, entry.name);
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (!(await checkDirectory(path, name))) return false;
          continue;
        }
        const file = expected.get(name);
        if (!entry.isFile() || !file) return false;
        const info = await lstat(path);
        if (!info.isFile() || info.size !== file.size) return false;
        const hash = createHash('sha256');
        // Hash one file at a time without keeping another copy of a large timetable in memory.
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        if (hash.digest('hex') !== file.sha256) return false;
        files += 1;
      }
      return true;
    };
    return await checkDirectory(dataDir) && files === expected.size;
  } catch {
    return false;
  }
}

const transientRenameError = (error: unknown) => ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException | null)?.code ?? '');

/** Install a fully written snapshot, repairing incomplete/corrupt destinations rather than trusting their name. */
async function installSnapshot(stagingDir: string, dataDir: string, expected: ReadonlyMap<string, HydratedFile>): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(stagingDir, dataDir);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes(code ?? '') && !transientRenameError(error)) throw error;
      if (await cachedSnapshotMatches(dataDir, expected)) return;
      if (attempt >= 10) throw error;
      // Do not merge files into a directory readers might observe half repaired. Move the invalid
      // root aside, then publish the verified staging directory in one rename. A previous active
      // snapshot has a different version/path and remains untouched until preparation activates us.
      const invalidDir = join(dirname(dataDir), `.${basename(dataDir)}.${randomUUID()}.invalid`);
      try {
        await rename(dataDir, invalidDir);
      } catch (moveError) {
        if ((moveError as NodeJS.ErrnoException | null)?.code !== 'ENOENT' && !transientRenameError(moveError)) throw moveError;
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      try {
        await rename(stagingDir, dataDir);
      } catch (installError) {
        // Preserve the old directory if publishing the replacement failed. Another process may
        // already have published its own valid copy; never remove that winner during rollback.
        if (await cachedSnapshotMatches(dataDir, expected)) {
          await removeInvalidSnapshot(invalidDir);
          return;
        }
        if (!existsSync(dataDir)) await rename(invalidDir, dataDir);
        if (!transientRenameError(installError)) throw installError;
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      await removeInvalidSnapshot(invalidDir);
      return;
    }
  }
}

async function removeInvalidSnapshot(dataDir: string): Promise<void> {
  try {
    await rm(dataDir, { recursive: true, force: true });
  } catch (error) {
    logger.warn('Could not remove a replaced invalid GTFS snapshot cache', {
      event: 'gtfs_snapshot_cache_prune_failed',
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Late timed-out hydrations can overlap a retry; serialize validation/repair of the same disk root. */
async function renameIntoPlace(stagingDir: string, dataDir: string, expected: ReadonlyMap<string, HydratedFile>): Promise<void> {
  const previous = snapshotInstallations.get(dataDir) ?? Promise.resolve();
  const installation = previous.catch(() => undefined).then(() => installSnapshot(stagingDir, dataDir, expected));
  snapshotInstallations.set(dataDir, installation);
  try {
    await installation;
  } finally {
    if (snapshotInstallations.get(dataDir) === installation) snapshotInstallations.delete(dataDir);
  }
}

async function hydrateManifest(manifest: GtfsSnapshotManifest): Promise<HydratedGtfsSnapshot> {
  const storage = bucket();
  const [metadata] = await storage.file(manifest.archiveObject).getMetadata();
  if (metadata.generation === undefined) throw new Error('GTFS snapshot archive has no storage generation');
  const declaredSize = boundedStoredObjectSize(metadata.size, snapshotLimitsFor(manifest.agencyId).archiveBytes, 'GTFS snapshot archive');
  if (declaredSize !== manifest.archiveSize) throw new Error('GTFS snapshot archive size does not match its manifest');
  const [archive] = await storage.file(manifest.archiveObject, { generation: metadata.generation }).download();
  if (archive.length !== declaredSize || sha256(archive) !== manifest.archiveSha256) {
    throw new Error('GTFS snapshot archive does not match its manifest');
  }

  // The scheduler already fully parsed this exact content hash before publishing it. Runtime
  // hydration repeats structural checks and hash verification without re-parsing hundreds of
  // thousands of stop-time records on a cold request.
  // On-demand agencies read stop times from their route files, so the raw file stays compressed.
  const routeFilesPrefix = manifest.derived?.version === DERIVED_VERSION ? manifest.derived.routeFilesPrefix : undefined;
  const derivedFiles = manifest.derived?.version === DERIVED_VERSION ? await tryLoadDerivedFiles(storage, manifest) : undefined;
  const onDemand = routeFilesPrefix !== undefined && derivedFiles?.has(ROUTE_FILES_INDEX) === true;
  const extracted = extractGtfsArchive(archive, { semanticValidation: false, limits: snapshotLimitsFor(manifest.agencyId), skipStopTimes: onDemand });
  assertExtractedMatchesManifest(extracted, manifest, onDemand ? new Set(['stop_times.txt']) : new Set());
  const agencyDir = join(tmpdir(), 'pathly-gtfs', manifest.agencyId);
  const dataDir = join(agencyDir, manifest.version);
  const stagingDir = join(agencyDir, `.${manifest.version}.${randomUUID()}.tmp`);
  await mkdir(stagingDir, { recursive: true });
  try {
    // With prepared files, leave the raw stop times out (as a deploy does): the loaders then read
    // only the prepared files, and /tmp (held in memory) stays about the size it was before.
    const rawFiles = [...extracted.files].filter(([name]) => !derivedFiles || name !== 'stop_times.txt');
    const expectedFiles = new Map<string, HydratedFile>(rawFiles.map(([name, data]) => [name, { size: data.length, sha256: sha256(data) }]));
    await Promise.all(rawFiles.map(([name, data]) => writeFile(join(stagingDir, name), data)));
    if (derivedFiles) {
      for (const dir of new Set([...derivedFiles.keys()].map((name) => dirname(join(stagingDir, DERIVED_DIR, name))))) {
        await mkdir(dir, { recursive: true });
      }
      await Promise.all([...derivedFiles].map(([name, data]) => writeFile(join(stagingDir, DERIVED_DIR, name), data)));
      for (const [name, data] of derivedFiles) expectedFiles.set(join(DERIVED_DIR, name), { size: data.length, sha256: sha256(data) });
    }
    await renameIntoPlace(stagingDir, dataDir, expectedFiles);
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
  logger.info('Hydrated GTFS snapshot', {
    agencyId: manifest.agencyId,
    event: 'gtfs_snapshot_hydrated',
    prepared: derivedFiles !== undefined,
    version: manifest.version,
  });
  return { dataDir, version: manifest.version, ...(onDemand ? { routeFilesPrefix } : {}) };
}

async function checkForSnapshot(
  agencyId: AgencyId,
  existing: HydratedGtfsSnapshot | null,
): Promise<HydratedGtfsSnapshot | null> {
  const { invalidMessage, manifest } = await readCurrentManifest(agencyId);
  if (invalidMessage) throw new Error(`GTFS manifest is invalid: ${invalidMessage}`);
  if (!manifest) return existing;
  if (existing?.version === manifest.version) return existing;
  return hydrateManifest(manifest);
}

/**
 * Resolve the current durable snapshot into this callable instance's /tmp cache. Any storage,
 * manifest, or download failure keeps the last good snapshot (or the deploy-bundled fallback).
 */
export async function hydrateCurrentGtfsSnapshot(
  agencyId: AgencyId,
  nowMs = Date.now(),
  timeoutMs?: number,
): Promise<HydratedGtfsSnapshot | null> {
  if (!remoteSnapshotsEnabled()) return null;

  const previous = snapshotStates.get(agencyId) ?? { checkedAtMs: 0, snapshot: null };
  if (previous.inFlight) return previous.inFlight;
  if (nowMs - previous.checkedAtMs < MANIFEST_CHECK_INTERVAL_MS) return previous.snapshot;
  const snapshotCheckTimeoutMs = timeoutMs ?? (previous.snapshot ? SNAPSHOT_CHECK_TIMEOUT_MS : FIRST_SNAPSHOT_CHECK_TIMEOUT_MS);

  // Share the handled promise, not the raw storage operation. Every concurrent caller must
  // resolve to the same last-good/bundled fallback when Storage fails.
  // The Storage client can otherwise retry a stalled read for up to ten minutes, beyond the
  // callable deadline. Bound the complete manifest/archive check so callers reach the last-good
  // or bundled fallback while there is still time to serve the request.
  const inFlight = withTimeout(
    checkForSnapshot(agencyId, previous.snapshot),
    snapshotCheckTimeoutMs,
    `GTFS snapshot check timed out after ${snapshotCheckTimeoutMs}ms`,
  ).then(
    (snapshot) => {
      snapshotStates.set(agencyId, { checkedAtMs: nowMs, snapshot });
      return snapshot;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Using last known or bundled GTFS data after snapshot check failed', {
        agencyId,
        event: 'gtfs_snapshot_fallback',
        reason: message,
      });
      snapshotStates.set(agencyId, { checkedAtMs: nowMs, snapshot: previous.snapshot });
      return previous.snapshot;
    },
  );
  snapshotStates.set(agencyId, { ...previous, inFlight });
  return inFlight;
}

/** Unit-test isolation only. */
export function resetGtfsSnapshotStateForTests(): void {
  mapLinesCache.clear();
  snapshotStates.clear();
  lineIndexCache = undefined;
  snapshotVersionCache.clear();
  storageBucketForTests = undefined;
  derivedArchiveBuilderForTests = undefined;
}

/** Unit-test dependency injection only. */
export function setGtfsSnapshotBucketForTests(value: StorageBucket): void {
  storageBucketForTests = value;
}

/** Unit-test dependency injection only. */
export function setGtfsDerivedArchiveBuilderForTests(value: typeof derivedArchiveBuilderForTests): void {
  derivedArchiveBuilderForTests = value;
}
