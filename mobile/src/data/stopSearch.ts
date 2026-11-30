import { callable } from '../lib/firebase';
import { whenWarm } from './backendWarmup';
import type { PlaceKind, SearchPlace, StopRoute } from './placesSearch';

/** Mirrors firebase/functions/src/stopSearch.ts's StopSuggestion. */
type StopSuggestion = {
  id: string;
  name: string;
  agencyLabel: string;
  mode: Exclude<PlaceKind, 'place'>;
  location: { lat: number; lng: number };
  routes: StopRoute[];
};

const WORD_FORMS: Record<string, string> = { street: 'st', avenue: 'av', ave: 'av', road: 'rd', boulevard: 'blvd', place: 'pl', parkway: 'pkwy', square: 'sq', station: 'sta' };

/** Same as the backend's normalizeStopName ("42nd Street" = "42 st"): compares names and queries. */
export function normalizeStopName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => WORD_FORMS[word] ?? word.replace(/^(\d+)(st|nd|rd|th)$/, '$1'))
    .join(' ');
}

type StationLookup = { name: string; kind: Exclude<PlaceKind, 'place'> };
type SearchTransitStopsRequest = { query?: string; stations?: StationLookup[]; near?: { lat: number; lng: number } };
type SearchTransitStopsResponse = { stops?: StopSuggestion[]; stations?: (StopSuggestion | null)[] };

const searchTransitStopsCallable = callable<SearchTransitStopsRequest, SearchTransitStopsResponse>(
  'searchTransitStops',
  ({ stops, stations }) => ({ names: (stops ?? stations ?? []).map((stop) => stop?.name ?? null) }),
);

const nearPoint = (near?: { latitude: number; longitude: number } | null) => (near ? { near: { lat: near.latitude, lng: near.longitude } } : {});

/**
 * What a stop is, in words: "Subway station", "Bus stop", "Ferry landing", or "LIRR station". The
 * agency is left to the route badges beside it, which already show whose lines stop there.
 */
export function stopKindLabel(mode: StopSuggestion['mode'], agencyLabel: string): string {
  if (agencyLabel === 'PATH') return 'PATH station';
  if (mode === 'subway') return 'Subway station';
  if (mode === 'bus') return 'Bus stop';
  if (mode === 'ferry') return 'Ferry landing';
  if (/metro[\s-]*north|\bmnr\b/i.test(agencyLabel)) return 'Metro-North station';
  return `${agencyLabel} station`;
}

/** Pathly's own stops matching `query`, as search places that already know where they are. */
export async function searchTransitStops(query: string, near?: { latitude: number; longitude: number } | null): Promise<SearchPlace[]> {
  await whenWarm('searchTransitStops');
  const { data } = await searchTransitStopsCallable({ query, ...nearPoint(near) });
  return (data.stops ?? []).map((stop) => ({
    id: `stop:${stop.id}`,
    title: stop.name,
    subtitle: stopKindLabel(stop.mode, stop.agencyLabel),
    location: { latitude: stop.location.lat, longitude: stop.location.lng },
    kind: stop.mode,
    routes: stop.routes,
    agency: stop.agencyLabel,
    source: 'pathly' as const,
  }));
}

const TRANSIT_KINDS: ReadonlySet<PlaceKind | undefined> = new Set(['subway', 'rail', 'bus', 'ferry']);

/** A Google suggestion for a station or stop, which can be given its lines. */
export const isTransitPlace = (place: SearchPlace) => TRANSIT_KINDS.has(place.kind);

/**
 * Google's own station suggestions with their lines from Pathly's stops: each gets the routes,
 * agency and name of the matching stop, and keeps Google's id and address (it's still resolved
 * through Google). The name is Pathly's because Google shows whichever of a station's names the
 * query matched, even in another language: "nwk wtc" finds "World Trade Center (estação PATH)".
 */
export async function addStationLines(places: readonly SearchPlace[], near?: { latitude: number; longitude: number } | null): Promise<Map<string, Pick<SearchPlace, 'routes' | 'agency'> & { title?: string }>> {
  const stations = places.filter((place) => isTransitPlace(place) && !place.routes?.length).slice(0, 8);
  if (stations.length === 0) return new Map();
  await whenWarm('searchTransitStops');
  const { data } = await searchTransitStopsCallable({
    stations: stations.map((place) => ({ name: place.title, kind: place.kind as StationLookup['kind'] })),
    ...nearPoint(near),
  });
  const lines = new Map<string, Pick<SearchPlace, 'routes' | 'agency'> & { title?: string }>();
  (data.stations ?? []).forEach((stop, index) => {
    if (stop) lines.set(stations[index]!.id, { routes: stop.routes, agency: stop.agencyLabel, ...(stop.name ? { title: stop.name } : {}) });
  });
  return lines;
}

/**
 * Google's suggestions in Google's order. A Google station that one of Pathly's stops covers (the
 * same name, or one starting with it) becomes that stop where it stands, since the stop knows its
 * lines; the other stops (at most 3 in all) follow Google's rows.
 */
export function mergeSearchResults(stops: readonly SearchPlace[], places: readonly SearchPlace[]): SearchPlace[] {
  const shown = stops.slice(0, 3);
  const placed = new Set<SearchPlace>();
  const merged = places.flatMap((place) => {
    if (!TRANSIT_KINDS.has(place.kind)) return [place];
    const name = normalizeStopName(place.title);
    const stop = shown.find((candidate) => {
      const stopName = normalizeStopName(candidate.title);
      return name === stopName || name.startsWith(`${stopName} `) || stopName.startsWith(`${name} `);
    });
    if (!stop) return [place];
    if (placed.has(stop)) return [];
    placed.add(stop);
    return [stop];
  });
  return [...merged, ...shown.filter((stop) => !placed.has(stop))];
}
