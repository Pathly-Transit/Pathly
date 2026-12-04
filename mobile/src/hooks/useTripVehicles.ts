import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { visibleTrains } from '../data/liveTrains';
import { distanceMeters, onPath, splitPathAtStop, type LatLon } from '../data/routeDirection';
import { fetchRouteGeometry, type RouteGeometry } from '../data/routeGeometry';
import type { LiveSource } from '../data/transit';
import { fetchRouteLiveData, type RouteLiveVehicle } from '../data/transitLive';
import { inLineOrder } from '../data/vehicleProgress';
import { badgeMode, type Itinerary, type LatLng, type TransitStep } from '../data/tripPlanning';
import type { TripApproachLine, TripVehicle } from '../data/tripMap';
import type { TransitMode } from '../components/RouteBadge';
import { useAppActive } from './useAppActive';
import { useNow } from './useNow';

/** As often as Route View's live map asks; the feeds themselves update every few seconds. */
const POLL_MS = 15_000;

type LegLine = { key: string; source: LiveSource; boardStopId: string; board?: LatLng; alight: LatLng; directionId?: number; color: string; mode: TransitMode };

/**
 * A ride's line around the rider's part of it: before their stop and past where they get off (both
 * drawn faint, so vehicles there run on a line), and up to where they get off, where vehicles matter.
 */
type LineReach = { approach: LatLon[]; beyond: LatLon[]; upToAlighting: LatLon[] };
/** A boarding stop matched by place when its id isn't the shape's: no farther than this. */
const BOARD_MATCH_METERS = 200;
const NO_LIVE_LINES: ReadonlyMap<string, readonly RouteLiveVehicle[]> = new Map();
const NO_REACHES: ReadonlyMap<string, LineReach> = new Map();

/** A ride's line as the live feeds ask for it. */
export function legSource({ agencyId, routeId, boardStopId }: { agencyId: string; routeId: string; boardStopId: string }): LiveSource {
  return { agencyId: agencyId as LiveSource['agencyId'], routeId, direction1StopId: boardStopId, direction0StopId: boardStopId, direction1Index: 0 };
}

export function legLineKey({ agencyId, routeId, directionId }: { agencyId: string; routeId: string; directionId?: number }): string {
  return `${agencyId}:${routeId}:${directionId ?? ''}`;
}

/** Each ride's line once, in the direction the rider travels (backend tripStops.ts `liveRoute`). */
function legLines(itinerary: Itinerary | null | undefined, fallbackColor: string): LegLine[] {
  const lines = new Map<string, LegLine>();
  for (const step of itinerary?.steps ?? []) {
    if (step.kind !== 'transit' || !step.liveRoute) continue;
    const { agencyId, routeId, boardStopId, directionId } = step.liveRoute;
    const key = legLineKey(step.liveRoute);
    if (lines.has(key)) continue;
    lines.set(key, {
      key,
      source: legSource({ agencyId, routeId, boardStopId }),
      boardStopId,
      board: (step as TransitStep).from?.location,
      alight: (step as TransitStep).to.location,
      directionId,
      color: (step as TransitStep).line.color ?? fallbackColor,
      mode: badgeMode(step),
    });
  }
  return [...lines.values()];
}

/** The ride's stretch of its line's shape: cut at the boarding stop, and at the stop after it nearest where the rider gets off. */
/** The rider's stop on a way the line runs: by its id, else the stop nearest where they board. */
function boardIndexOn(stops: RouteGeometry['stops'], line: LegLine): number {
  const byId = stops.findIndex((stop) => stop.stopId === line.boardStopId);
  if (byId >= 0) return byId;
  if (!line.board) return -1;
  const board = { lat: line.board.lat, lon: line.board.lng };
  let nearest = -1;
  stops.forEach((stop, index) => {
    if (nearest < 0 || distanceMeters(stop, board) < distanceMeters(stops[nearest]!, board)) nearest = index;
  });
  return nearest >= 0 && distanceMeters(stops[nearest]!, board) <= BOARD_MATCH_METERS ? nearest : -1;
}

function lineReach(geometries: readonly RouteGeometry[], line: LegLine): LineReach | null {
  // The way its trains run that comes nearest to where the rider gets off: the line's usual one, or a
  // branch (either direction, when the ride doesn't say which).
  const ways = geometries.flatMap((geometry) => [geometry, ...(geometry.branches ?? [])]).flatMap((way) => {
    const board = boardIndexOn(way.stops, line);
    if (board < 0 || board >= way.stops.length - 1) return [];
    const off = Math.min(...way.stops.slice(board + 1).map((stop) => distanceMeters(stop, { lat: line.alight.lat, lon: line.alight.lng })));
    return [{ way, off }];
  });
  if (ways.length === 0) return null;
  const { way } = ways.reduce((best, candidate) => (candidate.off < best.off ? candidate : best));
  const { stops } = way;
  const path = way.path && way.path.length > 1 ? way.path : stops;
  const boardIndex = boardIndexOn(stops, line);
  if (boardIndex < 0) return null;
  const alight = { lat: line.alight.lat, lon: line.alight.lng };
  let alightIndex = -1;
  for (let index = boardIndex + 1; index < stops.length; index += 1) {
    if (alightIndex < 0 || distanceMeters(stops[index]!, alight) < distanceMeters(stops[alightIndex]!, alight)) alightIndex = index;
  }
  if (alightIndex < 0) return null;
  const atAlighting = splitPathAtStop(path, stops, alightIndex);
  return { approach: splitPathAtStop(path, stops, boardIndex).behind, beyond: atAlighting.ahead, upToAlighting: atAlighting.behind };
}

/**
 * The live vehicles of a planned trip's rides, refreshed while the trip is on screen, so the rider
 * can watch theirs come in, and each ride's line before the boarding stop to watch it on. Only
 * vehicles still to reach the rider's stop, or carrying them, show: one past where they get off no
 * longer matters. Empty for rides with no live feed (or a backend that doesn't say which line a ride is).
 */
export function useTripVehicles(itinerary: Itinerary | null | undefined, fallbackColor: string): { vehicles: readonly TripVehicle[]; approachLines: readonly TripApproachLine[]; refresh: () => Promise<void> } {
  const lines = useMemo(() => legLines(itinerary, fallbackColor), [itinerary, fallbackColor]);
  const linesKey = lines.map((line) => `${line.key}@${line.boardStopId}>${line.alight.lat},${line.alight.lng}`).join('|');
  const { user } = useAuth();
  const ownerKey = `${user?.uid ?? ''}|${linesKey}`;
  const [loaded, setLoaded] = useState<{ key: string; byLine: ReadonlyMap<string, readonly RouteLiveVehicle[]> } | null>(null);
  const [geometry, setGeometry] = useState<{ key: string; reaches: ReadonlyMap<string, LineReach> } | null>(null);
  const byLine = loaded?.key === ownerKey ? loaded.byLine : NO_LIVE_LINES;
  const reaches = geometry?.key === linesKey ? geometry.reaches : NO_REACHES;
  const now = useNow(POLL_MS);
  const appActive = useAppActive();
  const loadRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    // Paused in the background; coming back refreshes right away.
    if (lines.length === 0 || !appActive) return undefined;
    let cancelled = false;
    const load = (): Promise<void> => (
      Promise.all(lines.map((line) => fetchRouteLiveData(line.source).then((data) => [line.key, data.vehicles] as const, () => null))).then((results) => {
        if (cancelled) return;
        setLoaded((current) => {
          const next = new Map(current?.key === ownerKey ? current.byLine : []);
          for (const result of results) if (result) next.set(result[0], result[1]);
          return { key: ownerKey, byLine: next };
        });
      })
    );
    loadRef.current = load;
    void load();
    const timer = setInterval(() => { void load(); }, POLL_MS);
    // The line's shape (cached for the session), once per ride; both directions' when the ride doesn't say which.
    void Promise.all(lines.map((line) => Promise.all((line.directionId === 0 || line.directionId === 1 ? [line.directionId as 0 | 1] : [0, 1] as (0 | 1)[])
      .map((direction) => fetchRouteGeometry(line.source, direction).catch(() => null)))
      .then((geometries) => {
        const reach = lineReach(geometries.filter((geometry): geometry is RouteGeometry => geometry != null), line);
        return reach ? ([line.key, reach] as const) : null;
      }))).then((results) => {
      if (!cancelled) setGeometry({ key: linesKey, reaches: new Map(results.filter((result) => result !== null)) });
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      loadRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the lines themselves, not the itinerary object
  }, [linesKey, ownerKey, appActive]);

  const vehicles = useMemo(
    () => lines.flatMap((line) => {
      const reach = reaches.get(line.key);
      const running = visibleTrains(byLine.get(line.key) ?? [], line.directionId, now).filter((vehicle) => !reach || onPath(reach.upToAlighting, vehicle));
      // The ones farther along last, so they're drawn over the ones behind.
      return (reach ? inLineOrder(reach.upToAlighting, running) : running)
        .map((vehicle) => ({ ...vehicle, color: line.color, mode: line.mode, lineKey: line.key }));
    }),
    [byLine, lines, now, reaches],
  );
  const approachLines = useMemo(
    () => lines.flatMap((line) => {
      const reach = reaches.get(line.key);
      // Before the rider's stop, and on past where they get off.
      return ([[line.key, reach?.approach], [`${line.key}:beyond`, reach?.beyond]] as const).flatMap(([key, part]) => (
        part && part.length > 1 ? [{ key, color: line.color, path: part.map((point) => ({ lat: point.lat, lng: point.lon })) }] : []));
    }),
    [lines, reaches],
  );
  const refresh = useCallback(() => loadRef.current?.() ?? Promise.resolve(), []);
  return { vehicles, approachLines, refresh };
}
