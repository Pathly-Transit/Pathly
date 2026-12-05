import { useEffect, useState } from 'react';

import { callable } from '../lib/firebase';
import type { LiveSource } from './transit';

type AgencyId = LiveSource['agencyId'];
type LatLon = { lat: number; lon: number };
type MapPoint = { latitude: number; longitude: number };

/** firebase/functions/src/gtfsStatus.ts's MapDetour: one line's detour in one direction. */
export type MapDetour = { routeId: string; directionId: number; path: readonly LatLon[]; skippedPath: readonly LatLon[]; kind?: 'stops' | 'gps' | 'skipped' };
/** By line ("subway:F", as lineLayerRouteKey). */
export type LineDetours = ReadonlyMap<string, readonly MapDetour[]>;

const getLineDetoursCallable = callable<{ agencyId: AgencyId }, { detours: MapDetour[] }>('getLineDetours');
/** Detours start and end with the trains: asked again this often while a map shows the lines. */
const REFRESH_MS = 2 * 60_000;
/** Maps opened within this of the last answer share it. */
const FRESH_MS = 60_000;
const NO_DETOURS: LineDetours = new Map();

const loaded = new Map<AgencyId, { at: number; promise: Promise<LineDetours> }>();

function loadDetours(agencyId: AgencyId): Promise<LineDetours> {
  const known = loaded.get(agencyId);
  if (known && Date.now() - known.at < FRESH_MS) return known.promise;
  const promise = getLineDetoursCallable({ agencyId }).then(({ data }) => {
    const byLine = new Map<string, MapDetour[]>();
    for (const detour of data.detours) {
      const key = `${agencyId}:${detour.routeId}`;
      byLine.set(key, [...(byLine.get(key) ?? []), detour]);
    }
    return byLine as LineDetours;
  }).catch(() => {
    // A failed ask keeps the last answer, if any, and is retried at the next refresh.
    loaded.delete(agencyId);
    return known ? known.promise : NO_DETOURS;
  });
  loaded.set(agencyId, { at: Date.now(), promise });
  return promise;
}

/** Agencies whose detours are tracked: ferries aren't (a boat's way across varies too much to tell). */
const NOT_TRACKED: readonly string[] = ['nycferry', 'siferry'];

/**
 * Live detours by line ("bk:B63") for the agencies of `lineKeys` (the subway's weekend work, a bus
 * around a blocked street), kept current while the caller is shown.
 */
export function useLineDetours(lineKeys: readonly string[]): LineDetours {
  const agencies = [...new Set(lineKeys.map((key) => key.slice(0, key.indexOf(':'))))].filter((agencyId) => agencyId && !NOT_TRACKED.includes(agencyId)).sort();
  const wanted = agencies.join(',');
  const [detours, setDetours] = useState<{ wanted: string; byLine: LineDetours } | null>(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let cancelled = false;
    const refresh = () => {
      void Promise.all(wanted.split(',').map((agencyId) => loadDetours(agencyId as AgencyId))).then((each) => {
        if (cancelled) return;
        const byLine = new Map<string, readonly MapDetour[]>();
        for (const agency of each) for (const [key, value] of agency) byLine.set(key, value);
        setDetours({ wanted, byLine });
      });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [wanted]);
  return wanted && detours?.wanted === wanted ? detours.byLine : NO_DETOURS;
}

/** Within this of the skipped track, a piece of a drawn line is that track. */
const ON_SKIPPED_METERS = 25;

function metersFromPath(point: MapPoint, path: readonly LatLon[]): number {
  const scale = Math.cos((point.latitude * Math.PI) / 180) * 111_320;
  let best = Infinity;
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index]!;
    const b = path[index + 1]!;
    const [ax, ay] = [(a.lon - point.longitude) * scale, (a.lat - point.latitude) * 110_540];
    const [dx, dy] = [(b.lon - a.lon) * scale, (b.lat - a.lat) * 110_540];
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/**
 * A drawn line split around the track its trains skip today: `kept` is drawn as usual, `skipped`
 * faint. A stretch of line belongs to the skipped track when its middle (or both its ends) lie on it.
 */
export function splitAroundSkipped(path: readonly MapPoint[], skippedPaths: readonly (readonly LatLon[])[]): { kept: MapPoint[][]; skipped: MapPoint[][] } {
  const tracks = skippedPaths.filter((track) => track.length >= 2);
  if (tracks.length === 0 || path.length < 2) return { kept: [[...path]], skipped: [] };
  const near = (point: MapPoint) => tracks.some((track) => metersFromPath(point, track) <= ON_SKIPPED_METERS);
  const kept: MapPoint[][] = [];
  const skipped: MapPoint[][] = [];
  let piece: MapPoint[] = [];
  let pieceSkipped: boolean | null = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index]!;
    const b = path[index + 1]!;
    const middle = { latitude: (a.latitude + b.latitude) / 2, longitude: (a.longitude + b.longitude) / 2 };
    const isSkipped = near(middle) || (near(a) && near(b));
    if (isSkipped !== pieceSkipped) {
      if (piece.length >= 2) (pieceSkipped ? skipped : kept).push(piece);
      piece = [a];
      pieceSkipped = isSkipped;
    }
    piece.push(b);
  }
  if (piece.length >= 2) (pieceSkipped ? skipped : kept).push(piece);
  return { kept, skipped };
}

export const toMapPoints = (path: readonly LatLon[]): MapPoint[] => path.map(({ lat, lon }) => ({ latitude: lat, longitude: lon }));
