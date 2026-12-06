import { stopRevealZoom } from './stopDeclutter';
import { entranceLabel, legEntrances } from './stationEntrances';
import { subwayEntrancesAt } from './subwayEntrances';
import { formatTripClock, type Itinerary, type LatLng, type TransitStep, type TripStep } from './tripPlanning';
import { distanceMeters, type NavigationCursor, type NormalizedNavigationPlan } from './enrouteNavigation';
import type { RouteLiveVehicle } from './transitLive';
import type { TripAlternateLine } from './tripAlternates';
import type { TransitMode } from '../components/RouteBadge';

/** A live vehicle on one of a trip's rides, colored and drawn like that ride's line. */
export type TripVehicle = RouteLiveVehicle & { color: string; mode: TransitMode; lineKey?: string };
/** A ride's line before the rider boards, drawn faint like Route View's line behind the rider's stop. */
export type TripApproachLine = { key: string; color: string; path: readonly LatLng[] };

/** `area`: what to keep in view around the point (an entrance's walk and platform), seen from farther. */
export type TripMapFocus = { point: LatLng; area?: readonly LatLng[]; key: number };

export type TripMapProps = {
  /** The planned trip; omitted while results load, when only the endpoints are shown. */
  itinerary?: Itinerary | null;
  origin?: LatLng | null;
  destination?: LatLng | null;
  padding?: { top: number; right: number; bottom: number; left: number };
  /** Pan and zoom by gesture, tap stops for their name and time, and re-frame the trip. */
  interactive?: boolean;
  /** Centers the map on a stop and shows its label; a new `key` repeats it for the same stop. */
  focusStop?: TripMapFocus | null;
  /** Incremented when the rider changes their stop: each change eases the map to the whole trip. */
  frameRequest?: number;
  /** The trip's lines draw under the map's street and stop names, which stay readable over them. */
  underNames?: boolean;
  /** The rider's real position: drawn on the map, and what the location button centers on. */
  userLocation?: LatLng | null;
  /** Last on-route, usable evidence allowed to drive automatic follow-camera movement. */
  followLocation?: LatLng | null;
  /** Incremented by the location button; each change centers the map on `userLocation`. */
  centerOnUserRequest?: number;
  /** The rider dragged the map, so the location button can drop its selected state. */
  onUserPan?: () => void;
  /** Enroute-only route states and the next point the follow camera should keep in view. */
  navigationProgress?: TripMapProgress | null;
  /** Whether accepted location fixes should keep updating the camera. */
  followUser?: boolean;
  /** Keeps the last explicit marker but gives it a visually stale treatment. */
  userLocationStale?: boolean;
  /** Reports gesture-paused or locate-resumed follow mode. */
  onFollowModeChange?: (following: boolean) => void;
  /** The rides' live vehicles (useTripVehicles), drawn like Route View's. */
  vehicles?: readonly TripVehicle[];
  /** A vehicle tapped, by its trip id; vehicles aren't tappable without it. */
  onVehiclePress?: (tripId: string) => void;
  /** Lines a ride could be taken on instead (tripAlternates.ts), drawn faded behind the one taken. */
  alternateLines?: readonly TripAlternateLine[];
  /** An alternate line's badge tapped: take it. */
  onAlternatePress?: (line: TripAlternateLine) => void;
  /** Each ride's line leading up to where the rider boards (useTripVehicles). */
  approachLines?: readonly TripApproachLine[];
  /**
   * While set, the map opens on this camera and doesn't frame the trip (e.g. back from editing an
   * endpoint without choosing one, where the rider had panned). Cleared, the trip is framed again.
   */
  holdCamera?: TripMapCamera | null;
  /** Each time the map comes to rest after the rider has moved it (gesture or location button). */
  onUserCameraChange?: (camera: TripMapCamera) => void;
  testID?: string;
};

/** Where an interactive trip map rests: its center and zoom (a region span, from older maps). */
export type TripMapCamera = { latitude: number; longitude: number; latitudeDelta?: number; longitudeDelta?: number; zoom?: number; bearing?: number };

/** `indoor`: the part of a walk inside a station, between its platform and the entrance or exit taken, drawn thin. */
export type TripMapLeg = { path: LatLng[]; walk: boolean; color?: string; indoor?: boolean };
export type TripMapProgressState = 'completed' | 'current' | 'upcoming';
export type TripMapRenderSegment = TripMapLeg & {
  state: TripMapProgressState;
  stepIndex: number;
};
/** Subway entrances appear from this zoom, when a station's street corners can be told apart. */
export const ENTRANCE_REVEAL_ZOOM = 16;

/** `stop`: where the rider boards or gets off; `via`: a stop passed in between; `entrance`: a way in or out of a subway station the rider uses. */
export type TripMapStop = {
  point: LatLng;
  kind: 'start' | 'stop' | 'via' | 'end' | 'entrance';
  color?: string;
  label?: string;
  /** The transit leg a boarding, alighting, or in-between stop belongs to. */
  leg?: number;
  /** An entrance the trip itself goes in or out by (drawn bigger than the station's others). */
  chosen?: boolean;
  /** Live vehicles aren't stopping here right now: drawn faded, and always shown. */
  skipped?: true;
};

export type TripMapProgressStop = TripMapStop & {
  state: TripMapProgressState;
  /** Progress never removes a stop; renderers can still apply their normal zoom decluttering. */
  visible: boolean;
};

export type TripMapProgress = {
  segments: TripMapRenderSegment[];
  stops: TripMapProgressStop[];
  followTarget: LatLng | null;
};

function closestPathIndex(path: readonly LatLng[], point: LatLng): number {
  let closest = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  path.forEach((candidate, index) => {
    const distance = distanceMeters(candidate, point);
    if (distance < closestDistance) {
      closest = index;
      closestDistance = distance;
    }
  });
  return closest;
}

/** The rider counts as on the line within this many meters of it (GPS and drawn lines don't match exactly). */
const RIDER_ON_LINE_METERS = 120;

type PathSpot = { index: number; point: LatLng; along: number; off: number };

/** The spot on `path` nearest `point`: which segment (index → index + 1), how far along the path, and how far off it. */
export function nearestSpotOnPath(path: readonly LatLng[], point: LatLng): PathSpot | null {
  if (path.length < 2) return null;
  const xScale = 111_320 * Math.cos(point.lat * (Math.PI / 180));
  const x = (p: LatLng) => (p.lng - point.lng) * xScale;
  const y = (p: LatLng) => (p.lat - point.lat) * 111_320;
  let best: PathSpot | null = null;
  let walked = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index]!;
    const b = path[index + 1]!;
    const dx = x(b) - x(a);
    const dy = y(b) - y(a);
    const length = Math.hypot(dx, dy);
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, -(x(a) * dx + y(a) * dy) / (length * length)));
    const off = Math.hypot(x(a) + t * dx, y(a) + t * dy);
    if (!best || off < best.off) {
      best = { index, point: { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) }, along: walked + t * length, off };
    }
    walked += length;
  }
  return best;
}

/**
 * Completed/current/upcoming route pieces and the immediate route point for follow-camera framing.
 * With the rider's position on the current piece (`rider`), the line turns gray exactly where they
 * are, and the stops behind them on it count as passed; without it, at the last checkpoint reached.
 */
export function navigationMapProgress(plan: NormalizedNavigationPlan, cursor: NavigationCursor, rider: LatLng | null = null): TripMapProgress {
  const segments: TripMapRenderSegment[] = [];
  const currentCheckpoint = plan.checkpoints[cursor.checkpointOrdinal];
  // Where the rider is along the piece they're on, keyed by that piece's step.
  const riderAlong = new Map<number, number>();

  for (const segment of plan.segments) {
    const base = { walk: segment.kind === 'walk', color: segment.color, stepIndex: segment.stepIndex };
    if (cursor.phase === 'arrived' || cursor.checkpointOrdinal >= segment.endCheckpointOrdinal) {
      if (segment.path.length >= 2) segments.push({ ...base, path: segment.path, state: 'completed' });
      continue;
    }
    if (cursor.checkpointOrdinal < segment.startCheckpointOrdinal) {
      if (segment.path.length >= 2) segments.push({ ...base, path: segment.path, state: 'upcoming' });
      continue;
    }

    const spot = rider ? nearestSpotOnPath(segment.path, rider) : null;
    let completed: LatLng[];
    let current: LatLng[];
    if (spot && spot.off <= RIDER_ON_LINE_METERS) {
      riderAlong.set(segment.stepIndex, spot.along);
      completed = [...segment.path.slice(0, spot.index + 1), spot.point];
      current = [spot.point, ...segment.path.slice(spot.index + 1)];
    } else {
      const splitIndex = currentCheckpoint ? closestPathIndex(segment.path, currentCheckpoint.point) : 0;
      completed = segment.path.slice(0, splitIndex + 1);
      current = segment.path.slice(splitIndex);
    }
    if (completed.length >= 2) segments.push({ ...base, path: completed, state: 'completed' });
    if (current.length >= 2) segments.push({ ...base, path: current, state: 'current' });
  }

  const stops: TripMapProgressStop[] = plan.checkpoints.flatMap((checkpoint) => {
    if (checkpoint.kind === 'walk') return [];
    const segment = plan.segments.find((candidate) => candidate.stepIndex === checkpoint.stepIndex && candidate.kind === 'transit');
    const kind: TripMapStop['kind'] = checkpoint.kind === 'start'
      ? 'start'
      : checkpoint.kind === 'destination'
        ? 'end'
        : checkpoint.kind === 'transit-stop'
          ? 'via'
          : 'stop';
    let state: TripMapProgressState = checkpoint.ordinal < cursor.checkpointOrdinal
      ? 'completed'
      : checkpoint.ordinal === cursor.checkpointOrdinal
        ? 'current'
        : 'upcoming';
    // On the piece the rider is on, a stop behind where they are is passed, and one ahead isn't yet.
    const along = segment ? riderAlong.get(segment.stepIndex) : undefined;
    if (segment && along !== undefined) {
      const stopAlong = nearestSpotOnPath(segment.path, checkpoint.point)?.along;
      if (stopAlong !== undefined) state = stopAlong <= along ? 'completed' : state === 'completed' ? 'upcoming' : state;
    }
    return [{
      point: checkpoint.point,
      kind,
      color: segment?.color,
      label: checkpoint.time ? `${checkpoint.label}, ${formatTripClock(checkpoint.time)}` : checkpoint.label,
      leg: checkpoint.transitLegIndex,
      state,
      visible: true,
    }];
  });

  if (cursor.phase === 'arrived') return { segments, stops, followTarget: currentCheckpoint?.point ?? null };
  const currentSegment = plan.segments.find((segment) => cursor.checkpointOrdinal >= segment.startCheckpointOrdinal
    && cursor.checkpointOrdinal < segment.endCheckpointOrdinal);
  let followTarget: LatLng | null = null;
  if (currentSegment && currentCheckpoint && currentSegment.path.length > 0) {
    const index = closestPathIndex(currentSegment.path, currentCheckpoint.point);
    followTarget = currentSegment.path[Math.min(index + 1, currentSegment.path.length - 1)] ?? null;
  }
  followTarget ??= plan.checkpoints[cursor.checkpointOrdinal + 1]?.point ?? currentCheckpoint?.point ?? null;
  return { segments, stops, followTarget };
}

/**
 * What a trip map draws, shared by the web and native maps: one line per step (walking flagged
 * so it can be drawn dotted), a marker at the start, at every boarding and alighting point, at
 * each known stop in between, and at the destination, each labeled, and the points to frame.
 */
/** Within this (meters) a path already reaches a point; farther, the point is added to its end. */
const JOIN_METERS = 2;

/** `path`, starting at `from` and ending at `to` when it doesn't already. */
function joinEnds(path: readonly LatLng[], from?: LatLng, to?: LatLng): LatLng[] {
  const near = (a: LatLng, b: LatLng) => distanceMeters(a, b) <= JOIN_METERS;
  const joined = [...path];
  if (from && !near(from, joined[0]!)) joined.unshift(from);
  if (to && !near(to, joined.at(-1)!)) joined.push(to);
  return joined;
}

/** A walk vertex this close (meters) to the entrance taken is where the walk comes through it. */
const THROUGH_ENTRANCE_METERS = 40;

/**
 * A walk leaving a station, split where it comes out at the exit taken: the part inside the
 * station first, then the street part. Unsplit (null) when there's nothing left outside.
 */
function splitAtExit(path: readonly LatLng[], exit: LatLng, onlyThrough = false): { indoor: LatLng[]; outdoor: LatLng[] } | null {
  if (path.length < 2) return null;
  let nearest = 0;
  for (let index = 1; index < path.length; index += 1) if (distanceMeters(path[index]!, exit) < distanceMeters(path[nearest]!, exit)) nearest = index;
  const through = distanceMeters(path[nearest]!, exit) <= THROUGH_ENTRANCE_METERS;
  // A piece of a walk (what's left of it under way) is split only where it comes through the exit.
  if (onlyThrough && !through) return null;
  // Through it: the walk's own way to it is inside. Past it: straight from the platform to it.
  const indoor = through && nearest > 0 ? [...path.slice(0, nearest), exit] : [path[0]!, exit];
  const outdoor = [exit, ...path.slice(through ? nearest + 1 : Math.max(1, nearest))];
  return outdoor.length >= 2 ? { indoor, outdoor } : null;
}

/** A walk's legs: in a station (from an exit, to an entrance) drawn thin, the street part as usual. */
function walkLegs(path: LatLng[], exit?: LatLng, enter?: LatLng, onlyThrough = false): TripMapLeg[] {
  let start: LatLng[] = [];
  let street = path;
  let end: LatLng[] = [];
  if (exit) {
    const split = splitAtExit(street, exit, onlyThrough);
    if (split) ({ indoor: start, outdoor: street } = split);
  }
  if (enter) {
    const split = splitAtExit([...street].reverse(), enter, onlyThrough);
    if (split) {
      end = split.indoor.reverse();
      street = split.outdoor.reverse();
    }
  }
  return [
    ...(start.length >= 2 ? [{ path: start, walk: true, indoor: true }] : []),
    { path: street, walk: true },
    ...(end.length >= 2 ? [{ path: end, walk: true, indoor: true }] : []),
  ];
}

/** The exit a walk leaves a station by, and the entrance it goes in by, where it has them. */
function walkStationEnds(steps: readonly TripStep[], index: number): { exit?: LatLng; enter?: LatLng } {
  const exit = steps[index - 1]?.kind === 'transit' ? legEntrances(steps, index - 1).exit : undefined;
  const enter = steps[index + 1]?.kind === 'transit' ? legEntrances(steps, index + 1).enter : undefined;
  return { ...(exit ? { exit: { lat: exit.lat, lng: exit.lon } } : {}), ...(enter ? { enter: { lat: enter.lat, lng: enter.lon } } : {}) };
}

/**
 * Under way, the walks' parts inside a station (between the platform and the way in or out) drawn
 * thin, as before the trip started and as Route View draws them.
 */
export function withIndoorWalks(segments: readonly TripMapRenderSegment[], steps: readonly TripStep[]): TripMapRenderSegment[] {
  return segments.flatMap((segment) => {
    if (!segment.walk || segment.indoor) return [segment];
    const { exit, enter } = walkStationEnds(steps, segment.stepIndex);
    if (!exit && !enter) return [segment];
    return walkLegs(segment.path, exit, enter, true).filter((leg) => leg.path.length >= 2).map((leg) => ({ ...segment, path: leg.path, ...(leg.indoor ? { indoor: true } : {}) }));
  });
}

const isCurbStop = (step: TripStep | undefined): step is TransitStep => step?.kind === 'transit' && step.mode !== 'subway' && step.mode !== 'rail';

export function tripMapPoints(itinerary: Itinerary | null | undefined, origin?: LatLng | null, destination?: LatLng | null) {
  const legs: TripMapLeg[] = [];
  const stops: TripMapStop[] = [];
  const entrances = new Map<string, TripMapStop>();
  let transitIndex = 0;
  const steps = itinerary?.steps ?? [];
  steps.forEach((step, index) => {
    if (step.path.length < 2) return;
    if (step.kind === 'walk') {
      // Google's walk ends where its path does, a little off a bus stop's own point, so it's joined to
      // that dot. A station's walk is left alone: it ends at the entrance Google chose, and the dot is
      // only one point in a station with many ways in.
      const before = steps[index - 1];
      const after = steps[index + 1];
      const path = joinEnds(step.path, isCurbStop(before) ? before.to.location : undefined, isCurbStop(after) ? after.from.location : undefined);
      // Out through the exit Trip Details names, and in through its entrance: inside the station, thin.
      const { exit, enter } = walkStationEnds(steps, index);
      legs.push(...walkLegs(path, exit, enter));
    } else {
      // A ride's line is snapped to the road; it's run on to its stops' dots so it ends on them.
      legs.push({ path: joinEnds(step.path, step.from.location, step.to.location), walk: false, color: step.line.color });
      const color = step.line.color;
      const leg = transitIndex;
      transitIndex += 1;
      const skipped = { label: (name: string) => `${name}, skipped: not stopping here right now`, mark: { skipped: true as const } };
      stops.push(
        step.skipped?.from
          ? { point: step.from.location, kind: 'stop', color, leg, label: skipped.label(step.from.name), ...skipped.mark }
          : { point: step.from.location, kind: 'stop', color, leg, label: `${step.from.name}, ${formatTripClock(step.from.time)}` },
        ...(step.stops ?? []).map((stop, stopIndex): TripMapStop => (step.skipped?.stops?.includes(stopIndex)
          ? { point: stop.location, kind: 'via', color, leg, label: skipped.label(stop.name), ...skipped.mark }
          : { point: stop.location, kind: 'via', color, leg, label: `${stop.name}, ${formatTripClock(stop.time)}` })),
        step.skipped?.to
          ? { point: step.to.location, kind: 'stop', color, leg, label: skipped.label(step.to.name), ...skipped.mark }
          : { point: step.to.location, kind: 'stop', color, leg, label: `${step.to.name}, ${formatTripClock(step.to.time)}` },
      );
      // The stations' own entrances as the backend matched them (subway and PATH), else, for a subway
      // ride it didn't match, the open data's nearest station's. A transfer's two legs can share a
      // station, whose entrances are drawn once.
      const ends = [[step.boardEntrances, step.from.location], [step.alightEntrances, step.to.location]] as const;
      const used = legEntrances(steps, index);
      const chosen = new Set([used.enter, used.exit].flatMap((entrance) => (entrance ? [`${entrance.lat},${entrance.lon}`] : [])));
      for (const [served, at] of ends) {
        const shown = served
          ? served.map((entrance) => ({ point: { lat: entrance.lat, lng: entrance.lon }, label: entranceLabel(entrance) }))
          : step.mode === 'subway' ? subwayEntrancesAt(at) : [];
        for (const entrance of shown) {
          const key = `${entrance.point.lat},${entrance.point.lng}`;
          const isChosen = chosen.has(key) || entrances.get(key)?.chosen === true;
          entrances.set(key, { point: entrance.point, kind: 'entrance', color, label: entrance.label, ...(isChosen ? { chosen: true } : {}) });
        }
      }
    }
  });
  const start = itinerary?.steps[0]?.path[0] ?? origin ?? undefined;
  const end = itinerary?.steps.at(-1)?.path.at(-1) ?? destination ?? undefined;
  if (start) stops.unshift({ point: start, kind: 'start', label: 'Start' });
  if (end) stops.push({ point: end, kind: 'end', label: 'Destination' });
  const bounds = [...legs.flatMap((leg) => leg.path), ...stops.map((stop) => stop.point)];
  // After the bounds: entrances don't change how the trip is framed.
  return { legs, stops: [...stops, ...entrances.values()], bounds };
}

/** The marker drawn for a stop the rider asked to see (from the stop list): the one at that point. */
export function stopIndexAt(stops: readonly TripMapStop[], point: LatLng): number {
  return stops.findIndex((stop) => stop.point.lat === point.lat && stop.point.lng === point.lng);
}

/**
 * Per transit leg, the zoom from which its stops in between are drawn (stopDeclutter.ts): each
 * leg's own stops decide, so a crowded spot elsewhere on the trip (two platforms at a transfer)
 * doesn't hold back a leg whose stops are well spaced.
 */
export function viaRevealZooms(stops: readonly TripMapStop[]): Map<number, number> {
  const byLeg = new Map<number, LatLng[]>();
  for (const stop of stops) {
    if (stop.leg === undefined || (stop.kind !== 'via' && stop.kind !== 'stop')) continue;
    const points = byLeg.get(stop.leg);
    if (points) points.push(stop.point);
    else byLeg.set(stop.leg, [stop.point]);
  }
  return new Map([...byLeg].map(([leg, points]) => [leg, stopRevealZoom(points)]));
}
