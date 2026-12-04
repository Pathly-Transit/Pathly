import { callable } from '../lib/firebase';
import { readCache, writeCache } from './deviceCache';
import { fetchRouteGeometry } from './routeGeometry';
import type { LiveSource } from './transit';

type AgencyId = LiveSource['agencyId'];

/** The kinds of transit an agency runs, for its stops on the map. */
export const LINE_LAYER_MODES = [
  { id: 'train', label: 'Trains' },
  { id: 'bus', label: 'Buses' },
  { id: 'ferry', label: 'Ferries' },
] as const;

export type LineLayerMode = (typeof LINE_LAYER_MODES)[number]['id'];

/**
 * The areas the Layers sheet groups agencies by, busiest first; the rider's own agencies
 * (riderAgencies.ts) bring theirs to the top.
 */
export const LINE_LAYER_AREAS = [
  { id: 'nyc', label: 'New York City' },
  { id: 'nj', label: 'New Jersey' },
  { id: 'li', label: 'Long Island' },
  { id: 'north', label: 'Hudson Valley and Connecticut' },
] as const;

export type LineLayerAreaId = (typeof LINE_LAYER_AREAS)[number]['id'];

/**
 * The home map's "show every line" switches: one per agency the rider knows, not per feed, by the
 * area it serves (busiest first within one). `logo` is the feed whose agency logo stands for it.
 */
export const LINE_LAYER_GROUPS = [
  { id: 'subway', area: 'nyc', mode: 'train', label: 'MTA Subway', icon: 'subway', logo: 'subway', agencies: ['subway'] },
  { id: 'bus', area: 'nyc', mode: 'bus', label: 'MTA Bus', icon: 'bus', logo: 'bx', agencies: ['bx', 'bk', 'mn', 'qn', 'si', 'busco'] },
  // One switch for both: riders think of the Staten Island Ferry as one of the city's ferries.
  { id: 'ferry', area: 'nyc', mode: 'ferry', label: 'NYC Ferry and Staten Island Ferry', icon: 'ferry', logo: 'nycferry', agencies: ['nycferry', 'siferry'] },
  { id: 'path', area: 'nj', mode: 'train', label: 'PATH', icon: 'subway', logo: 'path', agencies: ['path'] },
  { id: 'njtrail', area: 'nj', mode: 'train', label: 'NJ Transit Rail', icon: 'rail', logo: 'njtrail', agencies: ['njtrail'] },
  // NJ Transit's bus feed carries its light rail lines too.
  { id: 'njtbus', area: 'nj', mode: 'bus', label: 'NJ Transit Bus and Light Rail', icon: 'bus', logo: 'njtbus', agencies: ['njtbus'] },
  { id: 'lirr', area: 'li', mode: 'train', label: 'LIRR', icon: 'rail', logo: 'lirr', agencies: ['lirr'] },
  { id: 'nice', area: 'li', mode: 'bus', label: 'NICE Bus', icon: 'bus', logo: 'nice', agencies: ['nice'] },
  { id: 'suffolk', area: 'li', mode: 'bus', label: 'Suffolk Transit', icon: 'bus', logo: 'suffolk', agencies: ['suffolk'] },
  { id: 'metronorth', area: 'north', mode: 'train', label: 'Metro-North', icon: 'rail', logo: 'metronorth', agencies: ['metronorth'] },
] as const satisfies readonly { id: string; area: LineLayerAreaId; mode: LineLayerMode; label: string; icon: string; logo: AgencyId; agencies: readonly AgencyId[] }[];

export type LineLayerGroupId = (typeof LINE_LAYER_GROUPS)[number]['id'];

/** One line switched on by itself, with what's needed to draw and name it. */
export type LineLayerRoute = { agencyId: AgencyId; routeId: string; shortName: string; color: string };

/** What the rider has switched on, kept on this device. */
export type LineLayerChoice = { groups: readonly LineLayerGroupId[]; routes: readonly LineLayerRoute[] };

export const EMPTY_LINE_LAYERS: LineLayerChoice = { groups: [], routes: [] };

/** One of a drawn line's stops. */
export type MapLineStop = { name: string; latitude: number; longitude: number };
/** One drawn line: its color, path, and the stops shown once the map is close enough. */
export type MapLine = { key: string; color: string; path: readonly { latitude: number; longitude: number }[]; kind?: MapLineKind; stops?: readonly MapLineStop[] };
export type MapLineKind = 'subway' | 'rail' | 'bus' | 'ferry';

/** What a line of this agency is, for its stops. */
export function lineKind(agencyId: string): MapLineKind {
  return LINE_LAYER_GROUPS.find((group) => (group.agencies as readonly string[]).includes(agencyId))?.icon ?? 'bus';
}

const CHOICE_KEY = 'pathly.lineLayers.v1';
// A choice is a preference, not a snapshot: it stays until the rider changes it.
const CHOICE_MAX_AGE_MS = Number.MAX_SAFE_INTEGER;

export async function readLineLayerChoice(): Promise<LineLayerChoice> {
  const saved = await readCache<LineLayerChoice>(CHOICE_KEY, CHOICE_MAX_AGE_MS);
  return saved ? migrateLineLayerChoice(saved) : EMPTY_LINE_LAYERS;
}

/** A choice saved before the Staten Island Ferry's own switch ('siferry') joined NYC Ferry's ('ferry'). */
export function migrateLineLayerChoice(choice: LineLayerChoice): LineLayerChoice {
  const ids = choice.groups.map((id) => ((id as string) === 'siferry' ? 'ferry' : id));
  const groups = LINE_LAYER_GROUPS.map((group) => group.id).filter((id) => ids.includes(id));
  return groups.length === choice.groups.length && groups.every((id, i) => id === choice.groups[i]) ? choice : { ...choice, groups };
}

export function writeLineLayerChoice(choice: LineLayerChoice): Promise<void> {
  return writeCache(CHOICE_KEY, choice);
}

export function lineLayerRouteKey(route: { agencyId: string; routeId: string }): string {
  return `${route.agencyId}:${route.routeId}`;
}

type AgencyLinesResponse = { lines: { routeId: string; shortName: string; color: string; path: [number, number][]; stops?: [string, number, number][] }[] };
const getAgencyLinesCallable = callable<{ agencyId: AgencyId }, AgencyLinesResponse>('getAgencyLines');
const agencyLinesCache = new Map<AgencyId, Promise<MapLine[]>>();
const savedLinesKey = (agencyId: AgencyId) => `pathly.mapLines.v1.${agencyId}`;
/** Lines hardly ever change: this device's copy is drawn at once, and replaced once it's a week old. */
const SAVED_LINES_FRESH_MS = 7 * 24 * 60 * 60_000;
const SAVED_LINES_MAX_AGE_MS = 180 * 24 * 60 * 60_000;

/** Test isolation only. */
export function resetAgencyLinesForTests(): void {
  agencyLinesCache.clear();
}

function routeColor(color: string): string {
  const hex = color.replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : '#6B7280';
}

async function downloadAgencyLines(agencyId: AgencyId): Promise<AgencyLinesResponse['lines']> {
  const { data } = await getAgencyLinesCallable({ agencyId });
  if (data.lines.length > 0) void writeCache(savedLinesKey(agencyId), data.lines);
  return data.lines;
}

async function agencyLines(agencyId: AgencyId): Promise<AgencyLinesResponse['lines']> {
  const fresh = await readCache<AgencyLinesResponse['lines']>(savedLinesKey(agencyId), SAVED_LINES_FRESH_MS);
  // A copy saved before lines came with their stops is replaced now rather than in a week.
  if (fresh) return fresh.some((line) => line.stops) ? fresh : downloadAgencyLines(agencyId).catch(() => fresh);
  const old = await readCache<AgencyLinesResponse['lines']>(savedLinesKey(agencyId), SAVED_LINES_MAX_AGE_MS);
  if (!old) return downloadAgencyLines(agencyId);
  // Drawn now; the new copy is for next time.
  downloadAgencyLines(agencyId).catch(() => undefined);
  return old;
}

/** Every line of one agency, for a "show all" switch. Kept on the device, and for the session; a failure isn't. */
export function fetchAgencyLines(agencyId: AgencyId): Promise<MapLine[]> {
  const cached = agencyLinesCache.get(agencyId);
  if (cached) return cached;
  const promise = agencyLines(agencyId).then((lines) => lines.map((line): MapLine => ({
    key: lineLayerRouteKey({ agencyId, routeId: line.routeId }),
    color: routeColor(line.color),
    path: line.path.map(([latitude, longitude]) => ({ latitude, longitude })),
    kind: lineKind(agencyId),
    ...(line.stops ? { stops: line.stops.map(([name, latitude, longitude]) => ({ name, latitude, longitude })) } : {}),
  })));
  agencyLinesCache.set(agencyId, promise);
  promise.catch(() => agencyLinesCache.delete(agencyId));
  return promise;
}

/** One line switched on by itself: its direction-0 path from route geometry (else direction 1). */
export async function fetchRouteLine(route: LineLayerRoute): Promise<MapLine | null> {
  const source = { agencyId: route.agencyId, routeId: route.routeId } as LiveSource;
  const geometry = (await fetchRouteGeometry(source, 0)) ?? (await fetchRouteGeometry(source, 1));
  const points = geometry?.path ?? geometry?.stops ?? [];
  if (points.length < 2) return null;
  return {
    key: lineLayerRouteKey(route),
    color: routeColor(route.color),
    path: points.map((point) => ({ latitude: point.lat, longitude: point.lon })),
    kind: lineKind(route.agencyId),
    stops: geometry!.stops.map((stop) => ({ name: stop.name, latitude: stop.lat, longitude: stop.lon })),
  };
}

/**
 * The lines to draw for a choice: each switched-on group's agencies, then single lines not already
 * drawn. `onPartial` gets what has loaded so far, so one slow agency doesn't hold up the others.
 */
export async function loadMapLines(choice: LineLayerChoice, onPartial?: (lines: MapLine[]) => void): Promise<MapLine[]> {
  const agencies = LINE_LAYER_GROUPS.filter((group) => choice.groups.includes(group.id)).flatMap((group) => group.agencies);
  const byAgency = agencies.map((): MapLine[] => []);
  await Promise.all(agencies.map(async (agencyId, index) => {
    byAgency[index] = await fetchAgencyLines(agencyId).catch(() => []);
    if (byAgency[index]!.length > 0) onPartial?.(byAgency.flat());
  }));
  const groupLines = byAgency.flat();
  const drawn = new Set(groupLines.map((line) => line.key));
  const single = await Promise.all(choice.routes.filter((route) => !drawn.has(lineLayerRouteKey(route))).map((route) => fetchRouteLine(route).catch(() => null)));
  return [...groupLines, ...single.filter((line): line is MapLine => line !== null)];
}
