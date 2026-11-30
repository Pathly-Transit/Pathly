import type { AgencyId } from './gtfsAgencies';
import type { GtfsStop } from './gtfsFeed';
import { loadAgencyStaticData } from './gtfsStaticData';
import subwayRows from './subwayEntrances.json';

/**
 * A station's ways in and out, for the stop list and a trip's boarding and alighting stops.
 *
 * From the agency's own stops.txt where it publishes entrances (location_type 2, under their
 * parent_station: PATH, every station). The MTA's subway feed publishes none, so the subway's come
 * from the state's "Subway Entrances and Exits" open data, keyed by the same GTFS station ids
 * (scripts/generate-subway-entrances.mjs). LIRR, Metro-North, the ferries and buses have none.
 *
 * Each says which side of the station it's on (`corner`: the compass point from the station's own
 * point), or none when it's right at it. No source names an entrance's street; the subway's come
 * from the nearest OpenStreetMap roads (scripts/add-entrance-streets.mjs). Where the two platforms
 * have their own entrances, OpenStreetMap says which each reaches (scripts/add-entrance-directions.mjs),
 * and a platform's stop id ("101N") finds only those that reach it.
 */

export type EntranceKind = 'stair' | 'elevator' | 'escalator' | 'stair-escalator' | 'ramp' | 'street' | 'passage' | 'station-house' | 'walkway' | 'entrance';
export type EntranceAccess = 'both' | 'entry' | 'exit';
export type EntranceCorner = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type StationEntrance = { lat: number; lon: number; kind: EntranceKind; access: EntranceAccess; corner?: EntranceCorner; /** The street it's on, or the two it's at the corner of, and where: "Broadway & W 34th St, NE corner". */ street?: string };

type SubwayRow = [lat: number, lon: number, type: string, access: EntranceAccess, street?: string, only?: 'N' | 'S'];
const SUBWAY = subwayRows as unknown as Record<string, SubwayRow[]>;

/** Closer than this to the station's point, an entrance is at no side of it worth naming. */
const CENTER_METERS = 20;
const CORNERS: readonly EntranceCorner[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const KINDS: Record<string, EntranceKind> = {
  Stair: 'stair',
  Elevator: 'elevator',
  Escalator: 'escalator',
  'Stair/Escalator': 'stair-escalator',
  Ramp: 'ramp',
  'Stair/Ramp': 'ramp',
  'Stair/Ramp/Walkway': 'ramp',
  'Easement - Street': 'street',
  'Easement - Passage': 'passage',
  Underpass: 'passage',
  Overpass: 'passage',
  'Station House': 'station-house',
  Walkway: 'walkway',
};

/** The compass point from `from` to `to`, or undefined when they're within CENTER_METERS. */
export function entranceCorner(from: { lat: number; lon: number }, to: { lat: number; lon: number }): EntranceCorner | undefined {
  const east = (to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180) * 111_320;
  const north = (to.lat - from.lat) * 110_540;
  if (Math.hypot(east, north) < CENTER_METERS) return undefined;
  const bearing = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
  return CORNERS[Math.round(bearing / 45) % 8];
}

/** The rows that reach a platform: those known to reach only the other one are left out, unless that's all of them. */
function rowsFor(stopId: string, rows: readonly SubwayRow[]): readonly SubwayRow[] {
  const platform = /[NS]$/.exec(stopId)?.[0];
  if (!platform) return rows;
  const reaching = rows.filter(([, , , , , only]) => only === undefined || only === platform);
  return reaching.length > 0 ? reaching : rows;
}

/** Where a station is and its published entrances, when the agency's whole timetable isn't loaded. */
export type StationSource = { station(stopId: string): { id: string; point?: { lat: number; lon: number }; published: readonly { lat: number; lon: number }[] } };
const stationSources = new Map<AgencyId, StationSource>();

export function setStationSource(agencyId: AgencyId, source: StationSource | null): void {
  if (source) stationSources.set(agencyId, source);
  else stationSources.delete(agencyId);
}

/** The agency's loaded timetable as a station source, or null when it can't be read here. */
export function loadedStations(agencyId: AgencyId): StationSource | null {
  let data: ReturnType<typeof loadAgencyStaticData>;
  try {
    data = loadAgencyStaticData(agencyId);
  } catch {
    return null;
  }
  return {
    station(stopId) {
      const id = data.stopsById.get(stopId)?.parentStation ?? stopId;
      const stop = data.stopsById.get(id);
      return { id, ...(stop ? { point: { lat: stop.lat, lon: stop.lon } } : {}), published: data.entrancesByStation?.get(id) ?? [] };
    },
  };
}

function withCorner(station: { lat: number; lon: number } | undefined, entrance: Omit<StationEntrance, 'corner'>): StationEntrance {
  const corner = station ? entranceCorner(station, entrance) : undefined;
  return corner ? { ...entrance, corner } : entrance;
}

/**
 * The entrances and exits of the station `stopId` is (or is a platform of), clockwise from north;
 * empty when the agency publishes none for it, or its data isn't loaded.
 */
export function stationEntrances(agencyId: AgencyId, stopId: string, source = stationSources.get(agencyId) ?? loadedStations(agencyId)): StationEntrance[] {
  if (!source) return [];
  const { id: stationId, point: station, published } = source.station(stopId);
  const entrances = published.length > 0
    ? published.map((point) => withCorner(station, { lat: point.lat, lon: point.lon, kind: 'entrance', access: 'both' }))
    : agencyId === 'subway'
      ? rowsFor(stopId, SUBWAY[stationId] ?? []).map(([lat, lon, type, access, street]) => withCorner(station, { lat, lon, kind: KINDS[type] ?? 'entrance', access, ...(street ? { street } : {}) }))
      : [];
  const order = (entrance: StationEntrance) => (entrance.corner ? CORNERS.indexOf(entrance.corner) : -1);
  return entrances.sort((a, b) => order(a) - order(b));
}

/** The route's stops, each with its station's entrances when it has any. */
export function withStopEntrances<T extends { stopId: string }>(agencyId: AgencyId, stops: readonly T[], source?: StationSource): (T & { entrances?: StationEntrance[] })[] {
  return stops.map((stop) => {
    const entrances = stationEntrances(agencyId, stop.stopId, source);
    return entrances.length > 0 ? { ...stop, entrances } : stop;
  });
}

/** Where to go in at a leg's boarding station and out at its alighting one, where they have entrances. */
export function legEntrances(agencyId: AgencyId, boardStopId: string, alightStopId: string): { boardEntrances?: StationEntrance[]; alightEntrances?: StationEntrance[] } {
  const boardEntrances = stationEntrances(agencyId, boardStopId);
  const alightEntrances = stationEntrances(agencyId, alightStopId);
  return {
    ...(boardEntrances.length > 0 ? { boardEntrances } : {}),
    ...(alightEntrances.length > 0 ? { alightEntrances } : {}),
  };
}
