import { departureDisplay } from '../data/transit';
import { directionSign } from '../data/directionSigns';
import { useMemo, useState, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { distanceMeters, type NavigationCursor } from '../data/enrouteNavigation';
import { tripAlternateLines } from '../data/tripAlternates';
import { legNotes } from '../data/tripLive';
import { formatWalkDistance, type Units } from '../data/units';
import { entranceName, legEntrances, type StationEntrance } from '../data/stationEntrances';
import { byLineName, departureChoiceKey, legDepartureOptions, firstToArrive, quickDepartureOptions, retimeItinerary, rideLineKey, rideLines, stopsApart, type DepartureChoices, type DeparturesUnderWay, type LegDepartureOption } from '../data/tripDepartures';

import {
  badgeMode,
  itineraryFareLabel,
  formatTripClock,
  legHeadsign,
  lineBadge,
  tripMinutes,
  type FareType,
  type Itinerary,
  type LatLng,
  type TransitStep,
  type WalkStep,
} from '../data/tripPlanning';
import type { Coordinates } from '../hooks/useCurrentLocation';
import { useUserPreferences } from '../data/userPreferences';
import { useClock } from '../hooks/useClock';
import { useTripLiveStatus } from '../hooks/useTripLiveStatus';
import { projectTripTiming, tripTimingNote, type TripTimingProjection } from '../data/tripTiming';
import type { TripDisruption } from '../data/tripDisruptions';
import { useTheme } from '../theme/AppSettings';
import { SharedTripDetailView, tripDetailMapPadding, type TripDetailCurrent, type TripDetailDeparture, type TripDetailEntrance, type TripDetailLeg, type TripDetailLine, type TripDetailModel, type TripDetailStop, type TripDetailWalk } from './SharedTripDetailView';
import { TripMap } from './TripMap';
import { TripVehicleSheet } from './TripVehicleSheet';
import { useTripVehicles } from '../hooks/useTripVehicles';
import type { TripMapFocus, TripMapProgress, TripVehicle } from '../data/tripMap';
import { useAuth } from '../auth/AuthContext';
import { normalizeBeanAvatar } from '../avatars/beanAvatar';
import type { RideFix } from '../data/rideDetection';
import { withOwnAvatar, type RideTracking } from '../data/rideTracking';
import { lineInWords } from '../data/subwayExpress';
import { useNotStepFreeTrips } from '../data/accessibleStops';
import { useOnBoardVehicle } from '../hooks/useTripRide';
import { ActiveTripNotices } from './ActiveTripNotices';
import { useAutoStartFollow } from '../hooks/useAutoStartFollow';
import { TripDisruptionNotice } from './TripDisruptionNotice';

/**
 * A trip under way, as Trip Details follows it: the map keeps the rider and their next point in
 * view (until they pan; the location button resumes it), done parts of the route go gray, and the
 * page says what needs saying above the steps (hurry up, a shared ride).
 */
export type LiveTripFollow = {
  /** Where the rider is in the trip. */
  cursor?: NavigationCursor;
  /** navigationMapProgress for the trip's cursor: the route's done, current, and upcoming parts. */
  progress: TripMapProgress;
  /** The rider's last on-route fix, which the camera follows; null until one is accepted. */
  followLocation: LatLng | null;
  /** The rider's dot, drawn faded when stale. */
  userLocation: LatLng | null;
  userLocationStale: boolean;
  hurry: { title: string; body: string } | null;
  ride?: RideTracking;
  rideFix: RideFix | null;
  /** The ride the rider is on or waiting for, for ride reports. */
  currentRoute?: { agencyId: string; routeId: string; boardStopId: string };
  /** Asks for the trip's live times now. */
  refreshTimes?: () => Promise<void>;
  /** When to set off for the first ride (ISO); null once the rider has. */
  leavesAt?: string | null;
  /** Admin only: the trip's checkpoint stepper (TripDemoControls), on the map. */
  adminPanel?: ReactNode;
  /** The trip started itself because the rider was already on their way (useAutoStartFollow). */
  startedAutomatically?: boolean;
};

/** The map's follow mode for a live trip page: on from the start, off when the rider pans. */
export function useLiveFollow(live: boolean) {
  const [following, setFollowing] = useState(true);
  const [centerRequest, setCenterRequest] = useState(0);
  return {
    following: live && following,
    setFollowing,
    resume: () => {
      setFollowing(true);
      setCenterRequest((count) => count + 1);
    },
    centerRequest,
  };
}

/** The trip's vehicles, the one the rider is on carrying their own Pathling, and which one that is. */
export function useLiveVehicles<T extends TripVehicle>(vehicles: readonly T[], live: LiveTripFollow | null | undefined) {
  const onBoard = useOnBoardVehicle(live ? vehicles : NO_VEHICLES, live?.rideFix ?? null);
  const { avatar } = useAuth();
  const ridingTripId = live?.ride?.ridingTripId ?? null;
  const shown = useMemo(
    () => (live ? vehicles.map((vehicle) => (vehicle.tripId === onBoard || vehicle.tripId === ridingTripId ? withOwnAvatar(vehicle, normalizeBeanAvatar(avatar ?? null)) : vehicle)) : vehicles),
    [avatar, live, onBoard, ridingTripId, vehicles],
  );
  return { shown, reportTripId: live ? ridingTripId ?? onBoard : null };
}
const NO_VEHICLES: readonly TripVehicle[] = [];

type PlannedTripDetailViewProps = {
  destination: string;
  /** The destination's address, for the closing card. */
  destinationAddress?: string;
  /** The destination stop's lines, for the closing card's badges. */
  destinationLines?: TripDetailModel['destinationLines'];
  /** The live times are recent; when stale (or offline) the live signals are hidden. */
  liveFresh?: boolean;
  isActive: boolean;
  isFavorite: boolean;
  itinerary: Itinerary;
  onBack: () => void;
  onEnd: () => void;
  /** Starts the trip as shown, with any departures the rider picked. */
  onStart: (itinerary: Itinerary) => void;
  onToggleFavorite: () => void;
  origin: string;
  /** The rider's real position, for the map's location button; null when unknown. */
  riderLocation?: Coordinates | null;
  /** The trip is under way (isActive): the page follows it. */
  live?: LiveTripFollow | null;
  timing?: TripTimingProjection | null;
  /** Under way: what's left of the current walk, for which departures can still be made. */
  remainingWalkSeconds?: number;
  /** Changes the trip under way to the departures picked. */
  onChangeDepartures?: (itinerary: Itinerary) => void;
  disruption?: TripDisruption | null;
  onDismissDisruption?: () => void;
  /** The save-destination button (default on); off when the destination isn't a saveable place. */
  showFavorite?: boolean;
  /**
   * Before GO: the rider's real GPS evidence, and what to do once it shows they're already taking
   * this trip (walking its first walk away from the start, or on one of its vehicles). Unset, the
   * trip only starts with GO.
   */
  followFix?: RideFix | null;
  onAutoStart?: (itinerary: Itinerary) => void;
};

function walkRow(step: WalkStep, units: Units): TripDetailWalk {
  return { minutes: tripMinutes(step.durationSeconds), distance: formatWalkDistance(step.distanceMeters, units), toName: step.toName, ...(step.path.length > 0 ? { area: step.path } : {}) };
}

/** The planner's walking pace and street detour (backend transitNetwork.ts), for the walk inside a station. */
const STATION_WALK_METERS_PER_SECOND = 1.3;
const STATION_WALK_DETOUR = 1.3;
/** Stairs between the street and a subway platform (backend STATION_ACCESS_SECONDS). */
const SUBWAY_ACCESS_SECONDS = 60;

/**
 * A way into or out of the ride's station, with about how long it takes between it and the
 * platform: the walk from the entrance to the stop's point, and the subway's stairs.
 */
function entranceRow(entrance: StationEntrance, use: 'enter' | 'exit', step: TransitStep, walk: WalkStep | undefined): TripDetailEntrance {
  const point = { lat: entrance.lat, lng: entrance.lon };
  const platform = use === 'enter' ? step.from.location : step.to.location;
  const seconds = (distanceMeters(point, platform) * STATION_WALK_DETOUR) / STATION_WALK_METERS_PER_SECOND + (step.mode === 'subway' ? SUBWAY_ACCESS_SECONDS : 0);
  return { text: entranceName(entrance), point, area: [point, platform, ...(walk?.path ?? [])], minutes: Math.max(1, Math.round(seconds / 60)) };
}

/** Where a train is boarded or got off, from its railroad's live track: the LIRR's small stations name platforms, the rest tracks. */
function trackRow(track: string, use: 'enter' | 'exit', step: TransitStep, walk: WalkStep | undefined): TripDetailEntrance {
  const kind = /^[A-Za-z]$/.test(track) ? 'Platform' : 'Track';
  const point = use === 'enter' ? step.from.location : step.to.location;
  return { title: use === 'enter' ? 'Best Entrance' : `Arrival ${kind}`, text: `${kind} ${track.toUpperCase()}`, point, area: [point, ...(walk?.path ?? [])] };
}

function lineOf(step: TransitStep, primary: string): TripDetailLine {
  return {
    key: rideLineKey(step),
    agency: step.agency.name,
    color: step.line.color ?? primary,
    mode: badgeMode(step),
    shortName: lineBadge(step),
    ...(step.line.textColor ? { textColor: step.line.textColor } : {}),
  };
}

/**
 * A leg's departures. With several lines going its way they're all in one list, each with its line
 * and when it arrives, since the next to leave (a local) isn't always the first there.
 */
function departureFields(options: readonly LegDepartureOption[], step: TransitStep | undefined, primary: string, now?: number): Pick<TripDetailLeg, 'departures' | 'quickDepartures' | 'lines'> {
  const lines = step && step.alternatives?.length
    ? rideLines(step).map((line) => lineOf(line, primary)).sort((a, b) => a.shortName.localeCompare(b.shortName, undefined, { numeric: true }))
    : [];
  const firstThere = lines.length > 1 ? firstToArrive(options) : undefined;
  const row = (option: LegDepartureOption): TripDetailDeparture => {
    const line = lines.length > 1 ? lines.find(({ key }) => key === option.lineKey) : undefined;
    // How soon each leaves, like Home's cards; one leaving an hour or more away reads as its clock time.
    const wait = now !== undefined ? departureDisplay((Date.parse(option.departs) - now) / 60_000, new Date(now)) : null;
    return {
      key: departureChoiceKey(option),
      time: formatTripClock(option.departs),
      arriveTime: formatTripClock(option.arrives),
      selected: option.selected,
      reachable: option.reachable,
      ...(line ? { line } : {}),
      ...(option === firstThere ? { firstThere: true } : {}),
      ...(wait ? { countdown: { text: wait.unit.startsWith('minute') ? `${wait.value} min` : `${wait.value} ${wait.unit}`, accessibility: wait.accessibility } } : {}),
    };
  };
  return {
    ...(options.length > 1 ? { departures: options.map(row), quickDepartures: quickDepartureOptions(options).map(row) } : {}),
    ...(lines.length > 1 ? { lines } : {}),
  };
}

/** What a subway platform's signs call the leg's way ("Uptown & The Bronx"); null elsewhere. */
function legSign(step: TransitStep): string | null {
  const live = step.liveRoute;
  if (!live) return null;
  // A platform without its N or S (a station's id) takes it from the way the trip runs (0 is north).
  const platform = /[NS]$/.test(live.boardStopId) || live.directionId === undefined ? live.boardStopId : `${live.boardStopId}${live.directionId === 0 ? 'N' : 'S'}`;
  return directionSign(live, platform);
}

/** The leg's stops in between, with the lines that make the ones not all of its lines do. */
function stopRows(step: TransitStep): TripDetailStop[] {
  const others = step.alternatives ?? [];
  const apart = new Map(stopsApart(step, others).map((stop) => [stop.index, stop]));
  return (step.stops ?? []).map((stop, index) => {
    const own = apart.get(index);
    const makers = own ? byLineName([step, ...others.filter((other) => !stopsApart(step, [other]).some((each) => each.index === index))]) : [];
    return { name: stop.name, time: formatTripClock(stop.time), point: stop.location,
      ...(step.skipped?.stops?.includes(index) ? { skipped: true as const } : {}),
      ...(own ? { lines: own.only ? `${lineBadge(step)} only` : makers.map(lineBadge).join(' and ') } : {}) };
  });
}

/**
 * A real itinerary in the shared trip-detail shape: walks, legs, and the waits between them.
 * `departures` are each transit leg's departure choices (legDepartureOptions), by leg.
 */
export function toTripDetailModel(itinerary: Itinerary, origin: string, destination: string, isActive: boolean, primary: string, departures: readonly LegDepartureOption[][] = [], fareType: FareType = 'full', units: Units = 'us'): TripDetailModel {
  const legs: TripDetailLeg[] = [];
  let pendingWalk: WalkStep | null = null;
  let previous: TransitStep | null = null;
  let walkAfter: TripDetailWalk | undefined;

  for (const [stepIndex, step] of itinerary.steps.entries()) {
    if (step.kind === 'walk') {
      pendingWalk = step;
      continue;
    }
    const { enter, exit } = legEntrances(itinerary.steps, stepIndex);
    // The walk to or from the station, shown with its entrance on the map.
    const walkBeside = (by: -1 | 1) => {
      const beside = itinerary.steps[stepIndex + by];
      return beside?.kind === 'walk' ? beside : undefined;
    };
    const walkBefore = pendingWalk ? walkRow(pendingWalk, units) : undefined;
    const waitSeconds = previous
      ? (Date.parse(step.from.time) - Date.parse(previous.to.time)) / 1000 - (pendingWalk?.durationSeconds ?? 0)
      : undefined;
    const options = departures[legs.length] ?? [];
    // A delay shows in the times themselves; a ride that won't come, or stops it won't make, is called out.
    const notes = legNotes(step).filter((note) => note.tone === 'danger' || note.kind === 'skips-between');
    legs.push({
      agency: step.agency.name,
      ...departureFields(options, step, primary),
      routeId: step.line.name,
      color: step.line.color ?? primary,
      ...(step.line.textColor ? { textColor: step.line.textColor } : {}),
      mode: badgeMode(step),
      direction: legHeadsign(step) ? `Toward ${legHeadsign(step)}` : lineInWords(step.line.name),
      ...(legHeadsign(step) ? { headsign: legHeadsign(step) } : {}),
      ...(legSign(step) ? { sign: legSign(step)! } : {}),
      ...(step.path.length > 0 ? { area: step.path } : {}),
      stopCount: step.stopCount,
      ...(step.stops && step.stops.length > 0 ? { stops: stopRows(step) } : {}),
      durationMinutes: tripMinutes(step.durationSeconds),
      routeName: step.line.name,
      shortName: lineBadge(step),
      startName: step.from.name,
      startTime: formatTripClock(step.from.time),
      endName: step.to.name,
      endTime: formatTripClock(step.to.time),
      ...(walkBefore ? { walkBefore } : {}),
      ...(waitSeconds !== undefined ? { waitBeforeMinutes: Math.max(0, Math.round(waitSeconds / 60)) } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      ...(step.live?.status === 'tracked' ? { live: true } : {}),
      ...(step.alerts && step.alerts.length > 0 ? { alerts: step.alerts } : {}),
      ...(enter ? { enter: entranceRow(enter, 'enter', step, walkBeside(-1)) } : step.boardTrack ? { enter: trackRow(step.boardTrack, 'enter', step, walkBeside(-1)) } : {}),
      ...(exit ? { exit: entranceRow(exit, 'exit', step, walkBeside(1)) } : step.alightTrack ? { exit: trackRow(step.alightTrack, 'exit', step, walkBeside(1)) } : {}),
    });
    pendingWalk = null;
    previous = step;
  }
  if (pendingWalk) walkAfter = walkRow(pendingWalk, units);

  return {
    id: itinerary.id,
    destination,
    origin,
    fare: itineraryFareLabel(itinerary, fareType),
    fareDetail: itinerary.fare ? { fare: itinerary.fare, fareType } : undefined,
    durationMinutes: tripMinutes(itinerary.durationSeconds),
    transferCount: itinerary.transfers,
    leaveTime: formatTripClock(itinerary.departureTime),
    leavesAt: isActive ? undefined : itinerary.departureTime,
    arriveTime: formatTripClock(itinerary.arrivalTime),
    contextLabel: isActive ? 'Active trip' : 'Planned trip',
    statusLabel: isActive ? 'In progress' : 'Ready',
    legs,
    ...(walkAfter ? { walkAfter } : {}),
  };
}

/** Vehicle positions alone cannot establish that the selected run's times are predicted. */
export function withMapLive(model: TripDetailModel, _itinerary: Itinerary, _vehicles: readonly TripVehicle[], _now: number): TripDetailModel { return model; }

/** Marks the stops a ride boards or leaves at that aren't step-free. */
export function withStepFree(model: TripDetailModel, notStepFree: readonly string[] | undefined): TripDetailModel {
  if (!notStepFree?.length) return model;
  return { ...model, legs: model.legs.map((leg) => ({
    ...leg,
    ...(notStepFree.includes(leg.startName) ? { startNotStepFree: true } : {}),
    ...(notStepFree.includes(leg.endName) ? { endNotStepFree: true } : {}),
  })) };
}

/**
 * Until the trip's own live times first arrive (they can take a few seconds, or a retry), its rides
 * keep the live signal they had in the route results, so a live ride doesn't look scheduled meanwhile.
 */
export function withPlannedLive(projection: TripTimingProjection, itinerary: Itinerary, waiting: boolean): TripTimingProjection {
  if (!waiting || !itinerary.steps.some((step) => step.kind === 'transit' && step.live?.status === 'tracked')) return projection;
  const steps = projection.projectedItinerary.steps.map((step, index) => {
    const planned = itinerary.steps[index];
    return step.kind === 'transit' && !step.live && planned?.kind === 'transit' && planned.live?.status === 'tracked' ? { ...step, live: planned.live } : step;
  });
  return { ...projection, projectedItinerary: { ...projection.projectedItinerary, steps } };
}

/** Drops the rides' live flags once the live times are stale, so no signal claims they're current. */
function withoutStaleLive(model: TripDetailModel, liveFresh: boolean): TripDetailModel {
  return liveFresh ? model : { ...model, legs: model.legs.map(({ live: _live, ...leg }) => leg) };
}

/** The card the rider is tracked on: none while waiting for a ride, or once arrived. */
export function currentCard(itinerary: Itinerary, cursor: NavigationCursor): TripDetailCurrent | null {
  const step = itinerary.steps[cursor.stepIndex];
  if (!step || cursor.phase === 'arrived' || cursor.phase === 'waiting-to-board') return null;
  if (step.kind === 'transit' && cursor.phase !== 'riding') return null;
  const legIndex = itinerary.steps.slice(0, cursor.stepIndex).filter(({ kind }) => kind === 'transit').length;
  return { part: step.kind === 'transit' ? 'ride' : 'walk', legIndex };
}

const NO_CHOICES: DepartureChoices = new Map();

/** What a trip under way has left to pick: the rides after the one finished or boarded last. */
export function departuresUnderWay(itinerary: Itinerary, projectedSteps: Itinerary['steps'], cursor: NavigationCursor, remainingWalkSeconds?: number): DeparturesUnderWay {
  const lockedSteps = itinerary.steps.flatMap((step, index) => (step.kind === 'transit'
    && (cursor.phase === 'arrived' || index < cursor.stepIndex || (index === cursor.stepIndex && cursor.phase === 'riding')) ? [index] : []));
  const last = lockedSteps.at(-1);
  const arriving = last === undefined ? undefined : projectedSteps[last];
  const walkSeconds = cursor.phase === 'waiting-to-board' ? 0 : cursor.phase === 'walking' || cursor.phase === 'transferring' ? remainingWalkSeconds : undefined;
  return {
    lockedLegs: lockedSteps.length,
    ...(arriving?.kind === 'transit' ? { lockedArrival: arriving.to.time } : {}),
    ...(walkSeconds !== undefined ? { walkSeconds } : {}),
  };
}

export function PlannedTripDetailView({ destination, destinationAddress, destinationLines, followFix = null, onChangeDepartures, remainingWalkSeconds, isActive, liveFresh = true, isFavorite, itinerary: planned, live = null, timing = null, disruption = null, onDismissDisruption, onAutoStart, onBack, onEnd, onStart, onToggleFavorite, origin, riderLocation, showFavorite = true }: PlannedTripDetailViewProps) {
  const insets = useSafeAreaInsets();
  const { preferences } = useUserPreferences();
  const { colors } = useTheme();
  // A stop pressed in a leg's stop list; the counter repeats a focus on the same stop.
  const [focusStop, setFocusStop] = useState<TripMapFocus | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  // The location button: each press centers the map on the rider, until they drag it.
  const [centerRequest, setCenterRequest] = useState(0);
  const [centered, setCentered] = useState(false);
  // Under way, the map follows the rider from the start.
  const follow = useLiveFollow(live != null);
  const userLocation = live ? live.userLocation : riderLocation ? { lat: riderLocation.latitude, lng: riderLocation.longitude } : null;
  // Departures the rider picked from the legs' boxes; the trip's times follow them. Under way, a
  // pick changes the trip itself, from the next ride on.
  const [choices, setChoices] = useState<DepartureChoices>(new Map());
  // Which departures can still be made moves with the (admin-mockable) clock.
  const now = useClock(30_000);
  const itinerary = useMemo(() => (isActive ? planned : retimeItinerary(planned, choices, now)), [choices, isActive, now, planned]);
  // The rides' live vehicles on the map, so the rider can watch theirs come in.
  const { vehicles, approachLines, refresh: refreshVehicles } = useTripVehicles(itinerary, colors.primary);
  const { shown: shownVehicles, reportTripId } = useLiveVehicles(vehicles, live);
  const { user } = useAuth();
  const selectedStatus = useTripLiveStatus({ uid: user?.uid, itinerary, enabled: !isActive });
  const projection = useMemo(() => timing ?? withPlannedLive(projectTripTiming(itinerary, selectedStatus.statuses, selectedStatus.now), itinerary, selectedStatus.statuses == null),
    [itinerary, selectedStatus.now, selectedStatus.statuses, timing]);
  const stepFreeTrips = useMemo(() => [planned], [planned]);
  const notStepFree = useNotStepFreeTrips(stepFreeTrips, preferences.stepFree).get(planned.id);
  const model = withoutStaleLive({ ...withStepFree(toTripDetailModel(projection.projectedItinerary, origin, destination, isActive, colors.primary, [], preferences.travel.fareType, preferences.units), notStepFree),
    ...(destinationAddress ? { destinationAddress } : {}), ...(destinationLines?.length ? { destinationLines } : {}),
    arriveTime: projection.arrivalTime ? formatTripClock(projection.arrivalTime) : 'Updating…',
    detailNote: tripTimingNote(projection),
    ...(live?.leavesAt ? { leavesAt: live.leavesAt } : {}),
  }, liveFresh);
  const cursor = live?.cursor;
  const projectedSteps = projection.projectedItinerary.steps;
  const underWay = useMemo(() => (isActive && cursor && onChangeDepartures ? departuresUnderWay(planned, projectedSteps, cursor, remainingWalkSeconds) : null),
    [cursor, isActive, onChangeDepartures, planned, projectedSteps, remainingWalkSeconds]);
  const departures = useMemo(() => (!isActive ? legDepartureOptions(planned, choices, now)
    : underWay ? legDepartureOptions(planned, NO_CHOICES, now, underWay) : []), [choices, isActive, now, planned, underWay]);
  const lockedLegs = underWay?.lockedLegs ?? (isActive ? Infinity : 0);
  const alternateLines = useMemo(() => tripAlternateLines(itinerary, lockedLegs), [itinerary, lockedLegs]);
  const projectedRides = projectedSteps.filter((step): step is TransitStep => step.kind === 'transit');
  const selectDeparture = isActive
    ? underWay && onChangeDepartures ? (legIndex: number, key: string) => {
      const changed = retimeItinerary(planned, new Map([[legIndex, key]]), now, underWay);
      if (changed !== planned) onChangeDepartures(changed);
    } : undefined
    : (legIndex: number, key: string) => setChoices((current) => new Map(current).set(legIndex, key));
  // Already on the way: the trip starts following by itself, the departure picked included.
  useAutoStartFollow({ enabled: !isActive && onAutoStart != null, fix: followFix, itinerary, onDetected: () => onAutoStart?.(itinerary), vehicles });
  return (
    <>
    <SharedTripDetailView
      hurry={live?.hurry ?? null}
      interactiveMap={true}
      actionLabel={isActive ? 'End current trip' : `Start trip to ${destination}`}
      backLabel={isActive ? 'Back to Home; the trip will stay active' : 'Back to route results'}
      beforeSteps={<>{isActive && disruption && onDismissDisruption ? <TripDisruptionNotice notice={disruption} onDismiss={onDismissDisruption} /> : null}{live ? <><ActiveTripNotices reportRoute={live.currentRoute} reportTripId={reportTripId} ride={live.ride} rideFix={live.rideFix} startedAutomatically={live.startedAutomatically} /></> : null}</>}
      current={cursor ? currentCard(planned, cursor) : null}
      isFavorite={isFavorite}
      mapPanel={live?.adminPanel}
      locationSelected={live ? follow.following : centered}
      map={(
        <TripMap
          centerOnUserRequest={live ? follow.centerRequest : centerRequest}
          focusStop={focusStop}
          {...(live ? {
            followLocation: live.followLocation,
            followUser: follow.following,
            navigationProgress: live.progress,
            onFollowModeChange: follow.setFollowing,
            userLocationStale: live.userLocationStale,
          } : {})}
          interactive={true}
          itinerary={itinerary}
          onUserPan={() => (live ? follow.setFollowing(false) : setCentered(false))}
          onVehiclePress={setVehicleId}
          padding={tripDetailMapPadding(insets.top)}
          testID="search-trip-route-map"
          userLocation={userLocation}
          alternateLines={alternateLines}
          approachLines={approachLines}
          onAlternatePress={selectDeparture ? (line) => {
            // The line's next departure that can still be made.
            const next = departures[line.legIndex]?.find((option) => option.lineKey === line.lineKey && option.reachable);
            if (next) selectDeparture(line.legIndex, departureChoiceKey(next));
          } : undefined}
          vehicles={shownVehicles}
        />
      )}
      model={{ ...model, legs: model.legs.map((leg, index) => ({
        ...leg,
        // Boarded (or done), there's nothing left to choose.
        ...(underWay && index < underWay.lockedLegs ? { lines: undefined } : departureFields(departures[index] ?? [], projectedRides[index], colors.primary, now)),
      })) }}
      onAction={isActive ? onEnd : () => onStart(itinerary)}
      onBack={onBack}
      onCenterOnLocation={() => {
        if (live) {
          follow.resume();
          return;
        }
        setCenterRequest((count) => count + 1);
        setCentered(true);
      }}
      onRefresh={() => Promise.all([live ? live.refreshTimes?.() : selectedStatus.refresh(), refreshVehicles()])}
      onSelectDeparture={selectDeparture}
      onFocusStop={(stop) => {
        // A stop picked from the list is looked at, so the map stops following until Locate.
        if (live) follow.setFollowing(false);
        setFocusStop((current) => ({ point: stop.point, area: stop.area, key: (current?.key ?? 0) + 1 }));
      }}
      onToggleFavorite={onToggleFavorite}
      rootTestID={isActive ? 'active-trip-detail' : `search-trip-detail-${itinerary.id}`}
      showFavorite={showFavorite}
      showServiceAlerts={false}
      testPrefix="search-trip"
    />
    <TripVehicleSheet itinerary={itinerary} onClose={() => setVehicleId(null)} vehicle={shownVehicles.find((vehicle) => vehicle.tripId === vehicleId) ?? null} />
    </>
  );
}
