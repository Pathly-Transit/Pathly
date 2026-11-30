import { logger } from 'firebase-functions';

import type { AgencyId } from './gtfsAgencies';
import { getRouteGeometry } from './gtfsDiscovery';
import type { RouteGeometry } from './gtfsGeometry';
import { currentSnapshotVersion, readRouteShapeObject, saveRouteShapeObject } from './gtfsSnapshots';
import { agencySnapshotVersion, loadAgencyStaticData } from './gtfsStaticData';

/**
 * Each route's line and stops in both directions, saved by the daily refresh, so route view's map
 * and stop list read one small file instead of an agency's whole timetable. A file built from an
 * older snapshot than the one published isn't used.
 */

/** Bumped whenever the files' format or what's built into them changes; older files are then ignored. */
export const ROUTE_SHAPES_FORMAT = 1;
/** Names the snapshot an agency's files were all saved from; written last. */
const SAVED_MARKER = 'saved';
const SAVE_CONCURRENCY = 12;

type SavedShapes = { format: number; snapshotVersion: string; directions: [RouteGeometry | null, RouteGeometry | null] };

const parsed = (text: string | null): Partial<SavedShapes> | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as Partial<SavedShapes>;
  } catch {
    return null;
  }
};

/** Saves every route of these agencies from this instance's loaded timetables; an agency already saved from the same snapshot is skipped. */
export async function saveRouteShapes(agencyIds: readonly AgencyId[]): Promise<{ saved: AgencyId[]; routes: number }> {
  const saved: AgencyId[] = [];
  let routes = 0;
  for (const agencyId of agencyIds) {
    const snapshotVersion = agencySnapshotVersion(agencyId);
    if (!snapshotVersion) continue;
    try {
      const marker = parsed(await readRouteShapeObject(agencyId, SAVED_MARKER));
      if (marker?.format === ROUTE_SHAPES_FORMAT && marker.snapshotVersion === snapshotVersion) continue;
      const routeIds = [...loadAgencyStaticData(agencyId).routesById.keys()].filter((routeId) => routeId !== SAVED_MARKER);
      let next = 0;
      await Promise.all(Array.from({ length: SAVE_CONCURRENCY }, async () => {
        for (let index = next++; index < routeIds.length; index = next++) {
          const routeId = routeIds[index]!;
          const directions: SavedShapes['directions'] = [await getRouteGeometry(agencyId, routeId, 0), await getRouteGeometry(agencyId, routeId, 1)];
          if (!directions[0] && !directions[1]) continue;
          await saveRouteShapeObject(agencyId, routeId, JSON.stringify({ format: ROUTE_SHAPES_FORMAT, snapshotVersion, directions } satisfies SavedShapes));
          routes += 1;
        }
      }));
      await saveRouteShapeObject(agencyId, SAVED_MARKER, JSON.stringify({ format: ROUTE_SHAPES_FORMAT, snapshotVersion }));
      saved.push(agencyId);
    } catch (error) {
      logger.warn("Could not save an agency's route shapes", { agencyId, event: 'route_shapes_agency_failed', reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { saved, routes };
}

/** A route's saved geometry, or null when it has none from the snapshot now published (the timetable then answers). */
export async function readRouteShape(agencyId: AgencyId, routeId: string, directionId: 0 | 1): Promise<RouteGeometry | null> {
  const [version, text] = await Promise.all([currentSnapshotVersion(agencyId), readRouteShapeObject(agencyId, routeId)]);
  const file = parsed(text);
  if (!version || file?.format !== ROUTE_SHAPES_FORMAT || file.snapshotVersion !== version) return null;
  return file.directions?.[directionId] ?? null;
}
