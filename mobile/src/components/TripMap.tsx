import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { toMapPoints, useLineDetours } from '../data/lineDetours';
import { themedRouteColor } from '../data/routeColors';
import { distanceMeters } from '../data/enrouteNavigation';
import { metersPerPixel, withAlpha } from '../data/routeDirection';
import { overlappingVehicles } from '../data/vehicleProgress';
import { tripMapPoints, withIndoorWalks, ENTRANCE_REVEAL_ZOOM, viaRevealZooms, type TripMapProps, type TripMapStop } from '../data/tripMap';
import { zoomForRegion } from '../data/stopDeclutter';
import { MapCanvas, MapCircles, MapMarker, MapPolyline } from '../map/MapCanvas';
import { useSheetInset } from '../map/mapSheetInset';
import { mapLandColor } from '../map/mapStyle';
import { fadedOver, type MapCameraChange, type MapCanvasRef, type MapCircle, type MapPoint } from '../map/mapTypes';
import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { fontFamilies } from '../theme/typography';
import { DestinationPinMarker } from './DestinationPinMarker';
import { RiderLocationMarker } from './RiderLocationMarker';
import { EntranceMarker } from './EntranceMarker';
import { PressableScale } from './PressableScale';
import { RouteBadge } from './RouteBadge';
import { SavedPlaceMarkers } from './SavedPlaceMarkers';
import { MapExtraLayers, useMapExtras, useTappedStop } from './MapExtras';
import { LiveVehicleMarker, zoomToFrame } from './RouteMap';

const FIT_PADDING = { top: 90, right: 40, bottom: 60, left: 40 };
const TRANSIT_WIDTH = 6;
const CURRENT_WIDTH = 8;
const COMPLETED_WIDTH = 4;
// Passed parts fade as Route View's line behind the rider's stop does.
const COMPLETED_OPACITY = 0.35;
const APPROACH_ALPHA = 0.35;
/** A line the ride could be taken on instead: behind the one taken. */
const ALTERNATE_ALPHA = 0.4;
// A trip line's live detour: where its trains run now, nearly full strength; the usual stretch they skip, faint.
const DETOUR_ALPHA = 0.85;
const DETOUR_SKIPPED_ALPHA = 0.3;
/** A stop live vehicles are skipping: its ring this faint over the land. */
const SKIPPED_STOP_ALPHA = 0.4;
// Walks are plain round gray dots, wide enough to read from far out.
const WALK_WIDTH = 6;
/** A walk inside a station (to its platform from the entrance, or out to the exit): thin, it isn't on the street yet. */
const INDOOR_WALK_WIDTH = 3;
// The trip's start and destination: big light-gray dots with a darker gray ring, easy to spot zoomed out.
const ENDPOINT_FILL = '#D5D9DE';
const ENDPOINT_RING = '#80868B';
const FOCUS_ZOOM = 15;
const FOCUS_DURATION_MS = 350;
/** Easing out or in to a trip whose end just moved. */
const REFRAME_DURATION_MS = 1_100;
/** Framing waits this long for the sheet to start sliding down, then until it's been still this long. */
const SHEET_START_MS = 250;
const SHEET_SETTLE_MS = 120;
/** How long after a stop change the trip to the new stop is waited for, to frame it when it comes. */
const REFRAME_WAIT_MS = 10_000;
/** Framing a short trip stops here, at a few blocks, rather than at one street corner. */
const FRAME_MAX_ZOOM = 17;
/** A part of the trip looked at (a station's entrance with the walk to it) is seen from a little farther. */
const AREA_MAX_ZOOM = 16;
/** The next point of the trip is framed with the rider while it's this close; one farther off would zoom the map out past both. */
const FOLLOW_TARGET_METERS = 1_500;
/** A rider farther than this from the whole trip (looking at one elsewhere) isn't followed: the trip is framed instead. */
const RIDER_AT_TRIP_METERS = 4_000;
/** Where the map waits, before a trip is known, over the region. */
const FALLBACK_CAMERA = { center: { latitude: 40.75, longitude: -73.95 }, zoom: 11 };
/** The destination pin's tip sits this far above the destination dot's center: on its top edge. */
const PIN_TIP_ABOVE_DOT = 8;

type ProgressState = 'completed' | 'current' | 'upcoming';

const toPoint = (point: { lat: number; lng: number }): MapPoint => ({ latitude: point.lat, longitude: point.lng });

/**
 * The camera center that puts `point` in the middle of the map's uncovered part (`shiftX`/`shiftY`
 * px off the full map's middle, toward the larger padding) at FOCUS_ZOOM. Centered on the point
 * itself, it would sit under the results sheet, below what's visible.
 */
function centerInView(point: MapPoint, shiftX: number, shiftY: number, bearing: number): MapPoint {
  const degreesPerPixel = 360 / (256 * 2 ** FOCUS_ZOOM);
  // Right and down on the screen, as east and north on a map turned by `bearing`.
  const turn = (bearing * Math.PI) / 180;
  const east = shiftX * Math.cos(turn) - shiftY * Math.sin(turn);
  const north = -shiftX * Math.sin(turn) - shiftY * Math.cos(turn);
  return {
    latitude: point.latitude + north * degreesPerPixel * Math.cos((point.latitude * Math.PI) / 180),
    longitude: point.longitude + east * degreesPerPixel,
  };
}

/** About where the trip is framed, to open there rather than somewhere else first. */
function openingCamera(points: readonly { lat: number; lng: number }[]): { center: MapPoint; zoom: number } {
  if (points.length === 0) return FALLBACK_CAMERA;
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  return {
    center: { latitude: (Math.min(...lats) + Math.max(...lats)) / 2, longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2 },
    zoom: zoomToFrame(points.map((point) => ({ lat: point.lat, lon: point.lng }))),
  };
}

/**
 * A planned trip on a real map: each leg in its line's color, walking dotted, a marker at every
 * stop. Interactive maps pan and zoom, label a tapped stop, and offer to re-frame the whole trip.
 */
const NO_LINES: NonNullable<TripMapProps['alternateLines']> = [];

export function TripMap({ alternateLines = NO_LINES, centerOnUserRequest = 0, destination, focusStop, followLocation, frameRequest = 0, followUser, holdCamera, interactive = false, itinerary, navigationProgress, onAlternatePress, onFollowModeChange, onUserCameraChange, onUserPan, onVehiclePress, origin, underNames = false, padding = FIT_PADDING, testID = 'trip-map', userLocation, userLocationStale = false, vehicles = [], approachLines = [] }: TripMapProps) {
  const mapRef = useRef<MapCanvasRef>(null);
  // A held camera is where the rider had left this map; it opens there instead of on the trip.
  const holding = holdCamera != null;
  // Set once the rider moves the map (a held camera was theirs too), so automatic framing isn't reported.
  const userMovedCamera = useRef(holding);
  // Once the rider sees the map, framing glides.
  const shown = useRef(false);
  const mapBearing = useRef(holdCamera?.bearing ?? 0);
  const styles = useThemedStyles(createStyles);
  const { colors, isDark, mapTheme } = useTheme();
  const land = mapLandColor(isDark, mapTheme);
  const { destinationPin } = useAppSettings();
  const trip = useMemo(() => tripMapPoints(itinerary, origin, destination), [destination, itinerary, origin]);
  // The trip's own lines: a switched-on copy of one would draw over the trip's own (and its faded part).
  const tripLineKeys = useMemo(() => (itinerary?.steps ?? []).flatMap((step) => (step.kind === 'transit' && step.liveRoute ? [`${step.liveRoute.agencyId}:${step.liveRoute.routeId}`] : [])), [itinerary]);
  // The trip's lines running off their usual route today (the subway's weekend work, a bus around a
  // blocked street): where they really go is drawn beside the ride, the usual stretch they skip
  // faint (the trip's own alert says why). Stops passed on the usual track draw nothing more.
  const lineDetours = useLineDetours(tripLineKeys);
  const tripDetours = useMemo(() => [...new Set(tripLineKeys)].flatMap((key) => (lineDetours.get(key) ?? []).filter((detour) => detour.kind !== 'skipped').map((detour, index) => {
    const step = itinerary?.steps.find((each) => each.kind === 'transit' && each.liveRoute && `${each.liveRoute.agencyId}:${each.liveRoute.routeId}` === key);
    const color = step && step.kind === 'transit' ? step.line.color : undefined;
    return { key: `${key}-${index}`, color, path: toMapPoints(detour.path), skippedPath: toMapPoints(detour.skippedPath) };
  })), [itinerary, lineDetours, tripLineKeys]);
  const [initialCamera] = useState(() => (holdCamera
    ? { center: { latitude: holdCamera.latitude, longitude: holdCamera.longitude }, zoom: holdCamera.zoom ?? (holdCamera.longitudeDelta ? zoomForRegion(holdCamera.longitudeDelta, 390) : FALLBACK_CAMERA.zoom), ...(holdCamera.bearing ? { bearing: holdCamera.bearing } : {}) }
    : openingCamera(trip.bounds)));
  const progressSegments = navigationProgress?.segments;
  const legs = useMemo(() => (progressSegments ? withIndoorWalks(progressSegments, itinerary?.steps ?? []) : trip.legs), [itinerary, progressSegments, trip.legs]);
  const progressStops = navigationProgress?.stops;
  const stops = useMemo(() => progressStops ? [...progressStops.filter((stop) => stop.visible), ...trip.stops.filter((stop) => stop.kind === 'entrance')] : trip.stops, [progressStops, trip.stops]);
  const destinationStop = stops.find((stop) => stop.kind === 'end');
  // With the other lines, so taking one doesn't frame the trip differently.
  const bounds = useMemo(() => (alternateLines.length > 0 ? [...trip.bounds, ...alternateLines.flatMap((line) => line.path)] : trip.bounds), [alternateLines, trip.bounds]);
  const coordinates = useMemo(() => bounds.map(toPoint), [bounds]);
  const coordinatesKey = useMemo(() => coordinates.map((point) => `${point.latitude},${point.longitude}`).join(';'), [coordinates]);
  const hasNavigationProgress = navigationProgress != null;
  const [selected, setSelected] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [internalFollow, setInternalFollow] = useState(() => navigationProgress != null);
  const following = followUser ?? internalFollow;
  const setFollowing = useCallback((next: boolean) => {
    if (followUser === undefined) setInternalFollow(next);
    onFollowModeChange?.(next);
  }, [followUser, onFollowModeChange]);
  // Stops passed in between are drawn only once they're zoomed apart (stopDeclutter.ts).
  const [zoom, setZoom] = useState(initialCamera.zoom);
  const [center, setCenter] = useState<MapPoint>(initialCamera.center);
  // What every map offers (MapExtras.tsx), besides the trip.
  const extras = useMapExtras();
  const { clearStop, onStopPress, stop: tappedStop } = useTappedStop();
  const revealZooms = useMemo(() => viaRevealZooms(stops), [stops]);
  const viaShown = (stop: TripMapStop) => zoom >= (revealZooms.get(stop.leg ?? -1) ?? 0);
  const entrancesShown = zoom >= ENTRANCE_REVEAL_ZOOM;

  const onCameraIdle = ({ bearing, center, zoom: restingZoom, userInteraction }: MapCameraChange) => {
    setZoom(restingZoom);
    setCenter(center);
    mapBearing.current = bearing ?? 0;
    if (interactive && userInteraction) userMovedCamera.current = true;
    if (userMovedCamera.current) onUserCameraChange?.({ latitude: center.latitude, longitude: center.longitude, zoom: restingZoom, ...(bearing ? { bearing } : {}) });
  };

  const frame = useCallback(() => {
    if (coordinates.length > 0) mapRef.current?.fitPoints(coordinates, { padding, maxZoom: FRAME_MAX_ZOOM, durationMs: shown.current ? FOCUS_DURATION_MS : 0 });
    // `coordinates` and `padding` intentionally key this callback by their scalar contents below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordinatesKey, padding.top, padding.right, padding.bottom, padding.left]);

  const cameraLocation = followLocation === undefined ? userLocation : followLocation;
  const userLatitude = cameraLocation?.lat;
  const userLongitude = cameraLocation?.lng;
  // Whether there's a rider on or near the trip to follow. One far from it (looking at a trip across
  // the region) stays off the map rather than stretching it to hold both.
  const riderAtTrip = useMemo(() => userLatitude === undefined || userLongitude === undefined || bounds.length === 0
    || Math.min(...bounds.map((point) => distanceMeters(point, { lat: userLatitude, lng: userLongitude }))) <= RIDER_AT_TRIP_METERS, [bounds, userLatitude, userLongitude]);
  const followLatitude = navigationProgress?.followTarget?.lat;
  const followLongitude = navigationProgress?.followTarget?.lng;
  const shiftX = (padding.right - padding.left) / 2;
  const shiftY = (padding.bottom - padding.top) / 2;
  const inView = useCallback((point: MapPoint) => centerInView(point, shiftX, shiftY, mapBearing.current), [shiftX, shiftY]);
  const followCamera = useCallback((animated: boolean) => {
    if (userLatitude === undefined || userLongitude === undefined) return;
    const rider = { latitude: userLatitude, longitude: userLongitude };
    if (riderAtTrip && followLatitude !== undefined && followLongitude !== undefined
      && distanceMeters({ lat: userLatitude, lng: userLongitude }, { lat: followLatitude, lng: followLongitude }) <= FOLLOW_TARGET_METERS
      && (followLatitude !== userLatitude || followLongitude !== userLongitude)) {
      mapRef.current?.fitPoints(
        [rider, { latitude: followLatitude, longitude: followLongitude }],
        {
          padding: {
            top: Math.max(padding.top, 120),
            right: Math.max(padding.right, 56),
            bottom: Math.max(padding.bottom, 180),
            left: Math.max(padding.left, 56),
          },
          durationMs: animated ? FOCUS_DURATION_MS : 0,
          maxZoom: FRAME_MAX_ZOOM,
        },
      );
      return;
    }
    mapRef.current?.easeTo({ center: inView(rider), zoom: FOCUS_ZOOM, durationMs: animated ? FOCUS_DURATION_MS : 0 });
  }, [followLatitude, followLongitude, riderAtTrip, inView, padding.bottom, padding.left, padding.right, padding.top, userLatitude, userLongitude]);

  // Frames the whole trip (or both endpoints while it loads) whenever it changes, unless the
  // camera is held where the rider left it; releasing the hold frames the trip again.
  // Keyed by the route's shape: a refreshed or retimed plan of the same route isn't a new one.
  const frameKey = coordinatesKey;
  const framedKey = useRef<string | null>(null);
  // The rider's stop changed: the map eases to their whole trip (not the other lines beside it),
  // close enough to read at a glance, and again once the trip to the new stop comes in.
  const tripPoints = useMemo(() => trip.bounds.map(toPoint), [trip.bounds]);
  const tripKey = tripPoints.map((point) => `${point.latitude},${point.longitude}`).join(';');
  const handledFrameRequest = useRef(frameRequest);
  const reframeUntil = useRef(0);
  // Just the rider (when they're at the trip) and the trip they'll take, clear of the map's buttons.
  const reframe = () => {
    userMovedCamera.current = true;
    framedKey.current = frameKey;
    const rider = riderAtTrip && userLatitude !== undefined && userLongitude !== undefined ? [{ latitude: userLatitude, longitude: userLongitude }] : [];
    if (tripPoints.length > 0) mapRef.current?.fitPoints([...tripPoints, ...rider], { padding, maxZoom: FRAME_MAX_ZOOM, durationMs: REFRAME_DURATION_MS });
  };
  const latestReframe = useRef(reframe);
  useLayoutEffect(() => {
    latestReframe.current = reframe;
  });
  // The stop is picked with the sheet pulled up over the map, which then slides back down: framed
  // once it has, for the map it leaves showing (framed sooner, the trip would be squeezed into the
  // sliver of map above the sheet, far zoomed out).
  const sheetInset = useSheetInset();
  const settling = useRef<(() => void) | null>(null);
  const latestFocus = useRef<() => void>(() => undefined);
  // Runs the camera move once the sheet stops moving (or now, with no sheet), with what's latest then.
  const onceSettled = (move: typeof latestReframe) => {
    settling.current?.();
    if (!sheetInset) {
      move.current();
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      stop();
      move.current();
    };
    const unsubscribe = sheetInset.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(done, SHEET_SETTLE_MS);
    });
    const stop = () => {
      clearTimeout(timer);
      unsubscribe();
      settling.current = null;
    };
    settling.current = stop;
    timer = setTimeout(done, SHEET_START_MS);
  };
  const reframeOnceSettled = () => onceSettled(latestReframe);
  useEffect(() => () => settling.current?.(), []);
  useEffect(() => {
    if (!mapReady || frameRequest === handledFrameRequest.current) return;
    handledFrameRequest.current = frameRequest;
    reframeUntil.current = Date.now() + REFRAME_WAIT_MS;
    reframeOnceSettled();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request; the trip is read then
  }, [frameRequest, mapReady]);
  useEffect(() => {
    if (!mapReady || Date.now() > reframeUntil.current) return;
    reframeOnceSettled();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the trip that came in
  }, [tripKey]);
  useEffect(() => {
    if (!mapReady || holding) return;
    // Follow mode cannot drive a camera until a trustworthy rider fix exists. Frame the planned
    // route in that interim instead of leaving the map where it opened.
    if (hasNavigationProgress && userLatitude !== undefined && userLongitude !== undefined) return;
    // Once the rider has moved the map (or centered it on themselves), a GPS fix or a refresh
    // mustn't snap it back out to the whole trip; only a different route frames it again.
    if (userMovedCamera.current && framedKey.current === frameKey) return;
    framedKey.current = frameKey;
    frame();
  }, [frame, frameKey, hasNavigationProgress, holding, mapReady, userLatitude, userLongitude]);

  // In active navigation, accepted location changes keep the rider and immediate next route
  // target in view. Panning/zooming turns this off until the locate action resumes it.
  useEffect(() => {
    if (!mapReady || !hasNavigationProgress || !following || userLatitude === undefined || userLongitude === undefined) return;
    if (!riderAtTrip) {
      // Far from the trip: the trip itself is what's worth seeing, until the rider moves the map.
      if (userMovedCamera.current && framedKey.current === frameKey) return;
      framedKey.current = frameKey;
      frame();
      return;
    }
    followCamera(true);
  }, [followCamera, following, frame, frameKey, hasNavigationProgress, mapReady, riderAtTrip, userLatitude, userLongitude]);

  // A card or stop pressed in the trip's details: the map moves to what it's about, without opening
  // a stop's popup, once the sheet has slid down to show it.
  useLayoutEffect(() => {
    latestFocus.current = () => {
      if (!focusStop) return;
      // Looked at on purpose: later updates leave the map there.
      userMovedCamera.current = true;
      if (focusStop.area && focusStop.area.length > 1) mapRef.current?.fitPoints(focusStop.area.map(toPoint), { padding, maxZoom: AREA_MAX_ZOOM, durationMs: FOCUS_DURATION_MS });
      else mapRef.current?.easeTo({ center: inView(toPoint(focusStop.point)), zoom: FOCUS_ZOOM, durationMs: FOCUS_DURATION_MS });
    };
  });
  useEffect(() => {
    if (!focusStop || !mapReady) return;
    userMovedCamera.current = true;
    onceSettled(latestFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request; the rest is read then
  }, [focusStop?.key, mapReady]);

  // The location button: centered on the rider, with the re-frame button offered to come back.
  const [handledCenterRequest, setHandledCenterRequest] = useState(centerOnUserRequest);
  if (centerOnUserRequest !== handledCenterRequest) {
    setHandledCenterRequest(centerOnUserRequest);
    if (navigationProgress && followUser === undefined) setInternalFollow(true);
  }
  const centerRequestForEffect = useRef(centerOnUserRequest);
  useEffect(() => {
    if (centerOnUserRequest === centerRequestForEffect.current) return;
    centerRequestForEffect.current = centerOnUserRequest;
    if (navigationProgress) onFollowModeChange?.(true);
    if (!userLocation) return;
    userMovedCamera.current = true;
    framedKey.current = coordinatesKey;
    if (navigationProgress && userLatitude !== undefined && userLongitude !== undefined) followCamera(true);
    else mapRef.current?.easeTo({ center: inView(toPoint(userLocation)), zoom: Math.max(zoom, FOCUS_ZOOM), durationMs: FOCUS_DURATION_MS });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request; the zoom is read then
  }, [centerOnUserRequest, followCamera, inView, navigationProgress, onFollowModeChange, userLatitude, userLocation, userLongitude]);

  const selectedStop = selected !== null ? stops[selected] : undefined;

  // Stops as dots on the map itself; a subway entrance (a square with an arrow) is a marker.
  const circles = useMemo(() => stops.flatMap((stop, index): MapCircle[] => {
    if (stop.kind === 'entrance') return [];
    if (stop.kind === 'via' && !viaShown(stop) && index !== selected && !stop.skipped) return [];
    const completed = 'state' in stop && (stop as { state?: ProgressState }).state === 'completed';
    const lineColor = themedRouteColor(stop.color ?? colors.primary, isDark);
    const base = { key: String(index), coordinate: toPoint(stop.point), testID: `trip-map-${stop.kind}-${index}` };
    if (stop.kind === 'start' || stop.kind === 'end') {
      // A passed endpoint fades like the line behind the rider, in solid colors (see-through ones stack darker over the line).
      return [{ ...base, radius: 9, color: completed ? fadedOver(ENDPOINT_FILL, land, COMPLETED_OPACITY) : ENDPOINT_FILL, strokeColor: completed ? fadedOver(ENDPOINT_RING, land, COMPLETED_OPACITY) : ENDPOINT_RING, strokeWidth: 3, sortKey: 4 }];
    }
    const via = stop.kind === 'via';
    if (stop.skipped && !completed) {
      // Not stopping here right now: the dot fades to the land around it, ringed faintly in the line's color.
      return [{ ...base, testID: `trip-map-skipped-${index}`, radius: via ? 4.5 : 7, color: land, strokeColor: fadedOver(lineColor, land, SKIPPED_STOP_ALPHA), strokeWidth: via ? 2 : 3, sortKey: via ? 2 : 3 }];
    }
    return [{
      ...base,
      radius: via ? 4.5 : 7,
      color: completed ? fadedOver(colors.white, land, COMPLETED_OPACITY) : colors.white,
      // A stop already passed is ringed in the faded gray of the line behind the rider: one solid
      // color, since a see-through ring over the see-through line would stack darker.
      strokeColor: completed ? fadedOver(colors.mutedInk, land, COMPLETED_OPACITY) : lineColor,
      strokeWidth: via ? 2 : 3,
      sortKey: via ? 2 : 3,
    }];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viaShown reads zoom and revealZooms
  }), [colors.mutedInk, colors.primary, colors.white, isDark, land, revealZooms, selected, stops, zoom]);
  // The stops only the other lines make, faded like them, once zoomed in to the trip's own.
  const alternateCircles = useMemo(() => alternateLines.flatMap((line): MapCircle[] => {
    if (line.stops.length === 0 || zoom < (revealZooms.get(line.legIndex) ?? 0)) return [];
    const color = fadedOver(themedRouteColor(line.color ?? colors.primary, isDark), land, ALTERNATE_ALPHA);
    return line.stops.map((stop, index) => ({ key: `${line.key}-${index}`, coordinate: toPoint(stop.point), radius: 4.5, color: land, strokeColor: color, strokeWidth: 2, sortKey: 1, testID: `trip-map-alternate-stop-${line.key}-${index}` }));
  }), [alternateLines, colors.primary, isDark, land, revealZooms, zoom]);
  // Vehicles piled up from far out wait for the rider to zoom in; the one they're on always shows.
  const overlapping = useMemo(() => {
    const apart = new Set(overlappingVehicles(vehicles, metersPerPixel(zoom, center.latitude)));
    for (const vehicle of vehicles) if (vehicle.riders?.avatars?.length) apart.delete(vehicle.tripId);
    return apart;
  }, [center.latitude, vehicles, zoom]);
  // Every entrance stays mounted so it can fade in and out as the map zooms.
  const entrances = stops.flatMap((stop, index) => (stop.kind === 'entrance' ? [{ stop, index, shown: entrancesShown || index === selected }] : []));

  return (
    <View style={StyleSheet.absoluteFill}>
      <MapCanvas
        initialCamera={initialCamera}
        interactive={interactive}
        onCameraIdle={onCameraIdle}
        // Tapping the map (not a stop) dismisses a stop's label.
        onPress={interactive ? () => {
          setSelected(null);
          clearStop();
        } : undefined}
        onStopPress={interactive ? onStopPress : undefined}
        onReady={() => setMapReady(true)}
        onShown={() => {
          shown.current = true;
        }}
        onUserGesture={interactive ? () => {
          userMovedCamera.current = true;
          setFollowing(false);
          onUserPan?.();
        } : undefined}
        ref={mapRef}
        // A trip still being planned: a quick answer is what the map opens on.
        settling={!itinerary && !holding}
        testID={testID}
      >
        {/* The lines the rider switched on, under the trip. */}
        <MapExtraLayers except={tripLineKeys} faint={true} stop={interactive ? tappedStop : null} />
        {/* A ride's line before the rider boards is faint, like Route View's line behind the rider's stop. */}
        {approachLines.map((line) => (
          <MapPolyline
            color={withAlpha(themedRouteColor(line.color, isDark), APPROACH_ALPHA)}
            coordinates={line.path.map(toPoint)}
            id={`trip-approach-${line.key}`}
            key={`approach-${line.key}`}
            testID={`trip-map-approach-${line.key}`}
            width={TRANSIT_WIDTH}
            zIndex={underNames ? -4 : 0}
          />
        ))}
        {tripDetours.flatMap((detour) => [
          detour.skippedPath.length >= 2 ? (
            <MapPolyline
              color={withAlpha(themedRouteColor(detour.color ?? colors.primary, isDark), DETOUR_SKIPPED_ALPHA)}
              coordinates={detour.skippedPath}
              dotted={true}
              id={`trip-detour-skipped-${detour.key}`}
              key={`detour-skipped-${detour.key}`}
              testID={`trip-map-detour-skipped-${detour.key}`}
              width={TRANSIT_WIDTH - 2}
              zIndex={underNames ? -4 : 0}
            />
          ) : null,
          detour.path.length >= 2 ? (
            <MapPolyline
              color={withAlpha(themedRouteColor(detour.color ?? colors.primary, isDark), DETOUR_ALPHA)}
              coordinates={detour.path}
              id={`trip-detour-${detour.key}`}
              key={`detour-${detour.key}`}
              testID={`trip-map-detour-${detour.key}`}
              width={TRANSIT_WIDTH - 2}
              zIndex={underNames ? -4 : 0}
            />
          ) : null,
        ])}
        {alternateLines.map((line) => (
          <MapPolyline
            color={withAlpha(themedRouteColor(line.color ?? colors.primary, isDark), ALTERNATE_ALPHA)}
            coordinates={line.path.map(toPoint)}
            id={`trip-alternate-${line.key}`}
            key={`alternate-${line.key}`}
            testID={`trip-map-alternate-${line.key}`}
            width={TRANSIT_WIDTH}
            zIndex={underNames ? -4 : 0}
          />
        ))}
        {legs.map((leg, index) => {
          const progressState = 'state' in leg ? leg.state as ProgressState : undefined;
          const completed = progressState === 'completed';
          const current = progressState === 'current';
          return (
            <MapPolyline
              // Passed: the ride's own color, see-through, like Route View's line behind the rider.
              color={completed ? withAlpha(leg.walk ? colors.mutedInk : themedRouteColor(leg.color ?? colors.primary, isDark), COMPLETED_OPACITY) : leg.walk ? colors.mutedInk : themedRouteColor(leg.color ?? colors.primary, isDark)}
              coordinates={leg.path.map(toPoint)}
              dotted={leg.walk}
              id={`trip-leg-${index}-${leg.walk ? 'walk' : 'ride'}`}
              // Redrawn when a piece turns from walk to ride (a moved trip re-splits its route).
              key={`leg-${index}-${leg.walk ? 'walk' : 'ride'}`}
              testID={progressState ? `${testID}-progress-${progressState}-${index}` : leg.walk ? `trip-map-walk-${index}` : `trip-map-transit-${index}`}
              // Inside a station, a walk is thin, as Route View draws it.
              width={leg.walk && leg.indoor ? INDOOR_WALK_WIDTH : completed && leg.walk ? COMPLETED_WIDTH : current ? CURRENT_WIDTH : leg.walk ? WALK_WIDTH : TRANSIT_WIDTH}
              // Under the map's names where they must stay readable (Route Results).
              zIndex={(current ? 3 : leg.walk ? 1 : 2) - (underNames ? 4 : 0)}
            />
          );
        })}
        <MapCircles
          circles={circles}
          id="trip-stops"
          onPress={interactive ? (key) => setSelected(Number(key)) : undefined}
          testID="trip-map-stops"
          zIndex={4}
        />
        <MapCircles circles={alternateCircles} id="trip-alternate-stops" testID="trip-map-alternate-stops" zIndex={1} />
        {alternateLines.map((line) => (line.badgeAt ? (
          // Names the faded line where it's apart from the one taken; tapped, it's taken.
          <MapMarker coordinate={toPoint(line.badgeAt)} key={`alternate-badge-${line.key}`} testID={`trip-map-alternate-badge-${line.key}`} zIndex={1}>
            <PressableScale accessibilityLabel={`Take the ${line.shortName}`} accessibilityRole="button" disabled={!onAlternatePress} onPress={() => onAlternatePress?.(line)} style={styles.alternateBadge}>
              <RouteBadge agency={line.agency} color={themedRouteColor(line.color ?? colors.primary, isDark)} mode={line.mode} shortName={line.shortName} size="small" textColor={line.textColor} />
            </PressableScale>
          </MapMarker>
        ) : null))}
        {/* The rider's saved places, under the trip's own markers. */}
        <SavedPlaceMarkers onPress={interactive ? extras?.openSavedPlace : undefined} zIndex={0} zoom={zoom} />
        {entrances.map(({ stop, index, shown }) => (
          <EntranceMarker color={themedRouteColor(stop.color ?? colors.primary, isDark)} coordinate={toPoint(stop.point)} key={`entrance-${stop.point.lat},${stop.point.lng}`} onPress={interactive ? () => setSelected(index) : undefined} chosen={stop.chosen} shown={shown} testID={`trip-map-entrance-${index}`} />
        ))}
        {/* The rides' live vehicles, like Route View's, once they're zoomed apart. */}
        {vehicles.map((vehicle, index) => <LiveVehicleMarker key={`${vehicle.mode}-${vehicle.tripId}`} color={themedRouteColor(vehicle.color, isDark)} mode={vehicle.mode} onPress={onVehiclePress} order={index} shown={!overlapping.has(vehicle.tripId)} vehicle={vehicle} zIndex={3} />)}
        {selectedStop?.label ? (
          // A themed label above the stop.
          <MapMarker anchor="bottom" coordinate={toPoint(selectedStop.point)} offset={[0, -14]} testID="trip-map-stop-label" zIndex={4}>
            <View style={styles.label}><Text numberOfLines={1} style={styles.labelText}>{selectedStop.label}</Text></View>
          </MapMarker>
        ) : null}
        {/* The rider's pin (Settings, Appearance) stands on the destination's gray dot, so it reads apart from the start. */}
        {destinationStop ? (
          <MapMarker
            anchor="bottom"
            coordinate={toPoint(destinationStop.point)}
            key={`destination-${destinationPin.color}-${destinationPin.eyes ?? 'pathling'}-${destinationPin.mouth ?? 'pathling'}`}
            offset={[0, -PIN_TIP_ABOVE_DOT]}
            testID="trip-map-destination-pin"
            zIndex={5}
          >
            <View pointerEvents="none"><DestinationPinMarker /></View>
          </MapMarker>
        ) : null}
        {userLocation ? <RiderLocationMarker coordinate={toPoint(userLocation)} stale={userLocationStale} testID={`${testID}-user-location`} zIndex={6} /> : null}
      </MapCanvas>
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  alternateBadge: { opacity: 0.85 },
  label: { maxWidth: 240, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4 },
  labelText: { color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 13 },
});
