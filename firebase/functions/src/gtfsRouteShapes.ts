import { logger } from 'firebase-functions';

import type { AgencyId } from './gtfsAgencies';
import { getRouteGeometry, getRouteTransfers, type StopTransfer } from './gtfsDiscovery';
import type { RouteGeometry } from './gtfsGeometry';
import { currentSnapshotVersion, readRouteShapeObject, saveRouteShapeObject } from './gtfsSnapshots';
import { agencySnapshotVersion, loadAgencyStaticData } from './gtfsStaticData';
import { loadedStations, type StationSource } from './stationEntrances';

/**
 * Each route's line, stops and transfers in both directions, saved by the daily refresh, so route
 * view's map and stop list read one small file instead of an agency's whole timetable (and, for the
 * transfers, every other agency's). A file built from an older snapshot than the one published
 * isn't used; the other agencies' lines in it are as of the last refresh.
 */

/** Bumped whenever the files' format or what's built into them changes; the next refresh saves them again. */
export const ROUTE_SHAPES_FORMAT = 4;
/**
 * The oldest format still served until the next refresh saves the current one: a deploy that only
 * changes which transfers are listed mustn't send every line page back to the timetables.
 */
export const ROUTE_SHAPES_OLDEST_FORMAT = 2;
/** Names the snapshots an agency's files were all saved from (every agency's, for the transfers); written last. */
const SAVED_MARKER = 'saved';
const SAVE_CONCURRENCY = 12;

type Transfers = Record<string, StopTransfer[]>;
type Station = ReturnType<StationSource['station']>;
type SavedShapes = {
  format: number;
  snapshotVersion: string;
  directions: [RouteGeometry | null, RouteGeometry | null];
  transfers: [Transfers, Transfers];
  /** Each stop's station, for its entrances. */
  stations: Record<string, Station>;
};
type SavedMarker = { format: number; snapshotVersions: string };

const parsed = <T>(text: string | null): Partial<T> | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as Partial<T>;
  } catch {
    return null;
  }
};

/** Saves every route of these agencies from this instance's loaded timetables; one already saved from the same snapshots is skipped. */
export async function saveRouteShapes(agencyIds: readonly AgencyId[]): Promise<{ saved: AgencyId[]; routes: number }> {
  const saved: AgencyId[] = [];
  let routes = 0;
  const snapshotVersions = agencyIds.map((agencyId) => `${agencyId}@${agencySnapshotVersion(agencyId) ?? 'none'}`).join(',');
  for (const agencyId of agencyIds) {
    const snapshotVersion = agencySnapshotVersion(agencyId);
    if (!snapshotVersion) continue;
    try {
      const marker = parsed<SavedMarker>(await readRouteShapeObject(agencyId, SAVED_MARKER));
      if (marker?.format === ROUTE_SHAPES_FORMAT && marker.snapshotVersions === snapshotVersions) continue;
      const stationsOf = loadedStations(agencyId);
      const routeIds = [...loadAgencyStaticData(agencyId).routesById.keys()].filter((routeId) => routeId !== SAVED_MARKER);
      let next = 0;
      await Promise.all(Array.from({ length: SAVE_CONCURRENCY }, async () => {
        for (let index = next++; index < routeIds.length; index = next++) {
          const routeId = routeIds[index]!;
          const directions: SavedShapes['directions'] = [await getRouteGeometry(agencyId, routeId, 0), await getRouteGeometry(agencyId, routeId, 1)];
          if (!directions[0] && !directions[1]) continue;
          const transfers: SavedShapes['transfers'] = [await getRouteTransfers(agencyId, routeId, 0), await getRouteTransfers(agencyId, routeId, 1)];
          const stations: SavedShapes['stations'] = {};
          for (const { stopId } of directions.flatMap((direction) => [...(direction?.stops ?? []), ...(direction?.branches ?? []).flatMap((branch) => branch.stops)])) if (stationsOf) stations[stopId] ??= stationsOf.station(stopId);
          await saveRouteShapeObject(agencyId, routeId, JSON.stringify({ format: ROUTE_SHAPES_FORMAT, snapshotVersion, directions, transfers, stations } satisfies SavedShapes));
          routes += 1;
        }
      }));
      await saveRouteShapeObject(agencyId, SAVED_MARKER, JSON.stringify({ format: ROUTE_SHAPES_FORMAT, snapshotVersions } satisfies SavedMarker));
      saved.push(agencyId);
    } catch (error) {
      logger.warn("Could not save an agency's route shapes", { agencyId, event: 'route_shapes_agency_failed', reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { saved, routes };
}

/** A direction's saved line, transfers and stations, or null when it has none from the snapshot now published (the timetables then answer). */
export async function readRouteShape(agencyId: AgencyId, routeId: string, directionId: 0 | 1): Promise<{ geometry: RouteGeometry; transfers: Transfers; stations: StationSource } | null> {
  const [version, text] = await Promise.all([currentSnapshotVersion(agencyId), readRouteShapeObject(agencyId, routeId)]);
  const file = parsed<SavedShapes>(text);
  if (!version || !file?.format || file.format < ROUTE_SHAPES_OLDEST_FORMAT || file.format > ROUTE_SHAPES_FORMAT || file.snapshotVersion !== version) return null;
  const geometry = file.directions?.[directionId];
  const { stations = {}, transfers } = file;
  if (!geometry || !transfers) return null;
  return { geometry, transfers: transfers[directionId], stations: { station: (stopId) => stations[stopId] ?? { id: stopId, published: [] } } };
}
