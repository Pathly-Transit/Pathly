import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { BeanAvatar } from '../avatars/BeanAvatarImage';
import { formatAge, visibleTrains } from '../data/liveTrains';
import { approachingVehicle, ARROW_VIEW_INSET_PX, ARROW_ZOOM_SLACK, distanceMeters, focusStopIndex, inMapView, metersPerPixel, riderNearStop, snapStopsToPath, splitPathAtStop, streetWalkToDraw, visibleDirectionArrowAt, walkConnectors, walkToStreetStop, withAlpha, type DirectionArrowSpot, type MapView } from '../data/routeDirection';
import { entranceLabel, type StationEntrance } from '../data/stationEntrances';
import { stopRevealZoom, zoomForRegion } from '../data/stopDeclutter';
import type { RouteLiveVehicle } from '../data/transitLive';
import { inLineOrder } from '../data/vehicleProgress';
import type { Coordinates } from '../hooks/useCurrentLocation';
import { useFade } from '../hooks/useFade';
import { useGlide } from '../hooks/useGlide';
import { useNow } from '../hooks/useNow';
import { SELECTED_SCALE, useSelectionScale } from '../hooks/useSelectionScale';
import { MapCanvas, MapCircles, MapMarker, MapPolyline } from '../map/MapCanvas';
import { mapLandColor } from '../map/mapStyle';
import { sheetPaddingExtra, useSheetInset } from '../map/mapSheetInset';
import { fadedOver, type MapCamera, type MapCameraChange, type MapCanvasRef, type MapCircle, type MapPoint } from '../map/mapTypes';
import { useAppSettings, useTheme } from '../theme/AppSettings';
import { fontFamilies } from '../theme/typography';
import { MapExtraLayers, useMapExtras, useTappedStop } from './MapExtras';
import { DIRECTION_ARROW_BOX, DirectionArrow } from './DirectionArrow';
import { RiderLocationMarker } from './RiderLocationMarker';
import { EntranceMarker } from './EntranceMarker';
import { Icon } from './Icon';
import { SavedPlaceMarkers } from './SavedPlaceMarkers';
import type { TransitMode } from './RouteBadge';
import type { VehicleScreenPoint } from './SelectedVehicleOverlay';

type GeometryStop = { stopId?: string; name: string; lat: number; lon: number; entrances?: readonly StationEntrance[]; skipped?: true };

/** Street-level scale around a focused stop or the rider. */
const FOCUS_ZOOM = 13;
const FOCUS_MS = 400;
/** A vehicle farther than this (straight line) isn't framed with the rider's stop: the map would open zoomed out past both. */
const FRAME_VEHICLE_METERS = 4_000;
/** Switching direction frames the rider with the stop when they're within this of it. */
const DIRECTION_RIDER_METERS = 2_500;
/** After a direction switch, a vehicle reported this soon is still framed with the stop. */
const DIRECTION_VEHICLE_WAIT_MS = 8_000;
/** A direction switch's pan, a little slower than a tap's so it reads as one glide. */
const DIRECTION_PAN_MS = 650;
const ROUTE_FIT_PADDING = { top: 90, right: 40, bottom: 60, left: 40 };
/** The closest a framing may zoom (~1.3 km across), so a bus right by the stop isn't framed at street level. */
const FRAME_MAX_ZOOM = 15.5;
/** The direction arrow is its own size from this zoom in, and grows by ARROW_SCALE_PER_ZOOM a zoom level out, up to ARROW_MAX_SCALE. */
const ARROW_FULL_ZOOM = 14;
const ARROW_SCALE_PER_ZOOM = 0.18;
const ARROW_MAX_SCALE = 1.7;
const ARROW_GROW_MS = 250;
/** From this zoom the rider's station shows its entrances (street corners apart). */
const NEAREST_ENTRANCES_ZOOM = 15;
/** A station's entrances are framed no closer than this, so its street corners still show. */
const ENTRANCE_MAX_ZOOM = 18;
// The line behind the rider's stop (already travelled in this direction) is drawn faint.
const BEHIND_LINE_ALPHA = 0.35;
/** A stop live vehicles are passing by, against the map. */
const SKIPPED_STOP_ALPHA = 0.4;
// Stop dots are exactly as wide as the line, so they sit inside it like beads instead of bulging
// out of it. Only the rider's own stop is drawn larger, so it stands out.
const LINE_WIDTH = 8;
const STOP_RING = 1.5;
const FOCUSED_STOP_RADIUS = 10;
const FOCUSED_STOP_RING = 4;
// The walk to the stop: plain round gray dots, which read from far out over any street.
const WALK_WIDTH = 6;
// The joins from the walk to the rider's and stop's dots: smaller dots.
const CONNECTOR_WIDTH = 3;

// Vehicle marker geometry: the circle sits bottom-left of a larger box so the age badge can
// overhang its top-right corner; room around it for its shadow.
const VEHICLE_SIZE = 42;
const VEHICLE_BOX = 54;
const SHADOW_ROOM = 6;
const VEHICLE_BOX_HEIGHT = VEHICLE_BOX + SHADOW_ROOM;
// Riders' avatars replace the age badge, stacked; the box widens to hold them.
const RIDER_AVATAR = 24;
const RIDER_AVATAR_STEP = 13;
const RIDER_AVATAR_LEFT = 30;
const RIDER_DISC_INSET = 2;
// The tapped vehicle, while its popup is open: larger (SELECTED_SCALE), and above every marker.
const SELECTED_Z_INDEX = 10;

type RouteMapProps = {
  /** Incremented by the location button; each change centers the map on `userLocation` and follows it until a pan. */
  centerOnUserRequest?: number;
  /** Incremented by the route-overview button; each change fits the map to the whole line. */
  showRouteRequest?: number;
  color: string;
  /** GTFS direction_id to show vehicles for; all directions when omitted. */
  directionId?: number;
  /** Stop to open zoomed on and emphasize (the rider's nearest), matched by stopId. */
  focusStopId?: string;
  /** A station whose entrances to mark and zoom to, from its stop row; `key` repeats the request. */
  entranceFocus?: { stopId: string; key: number };
  /** Matches the rider's stop by name when its id isn't in `stops` (see focusStopIndex). */
  focusStopName?: string;
  /** This line's lineLayerRouteKey: it's already drawn, so Map routes doesn't draw it again. */
  lineKey?: string;
  /** Vehicle glyph and label (train vs bus). */
  mode?: TransitMode;
  /** Tapping a live vehicle opens its details. */
  onVehiclePress?: (tripId: string) => void;
  /** Where the selected vehicle is on the screen, for its popup's copy drawn over the sheet's backdrop. */
  onSelectedVehiclePosition?: (point: VehicleScreenPoint | null) => void;
  /** The vehicle whose popup is open: drawn larger, above every other vehicle. */
  selectedVehicleId?: string | null;
  /** Tapping a stop's name (shown once its dot is tapped) opens the line at that stop. */
  onOpenStop?: (stop: GeometryStop) => void;
  /** Called when the rider moves the map, so the location button can drop its selected state. */
  onUserPan?: () => void;
  /** Detailed track geometry when known (e.g. GTFS shapes); otherwise the line joins the stops. */
  path?: readonly { lat: number; lon: number }[];
  /** The usual stretch today's trains skip for a detour (lineDetour.ts): drawn faint and dotted under the line. */
  skippedPath?: readonly { lat: number; lon: number }[];
  /** Live vehicles are still loading: the map waits a moment to open on the one coming. */
  settling?: boolean;
  stops: readonly GeometryStop[];
  testID?: string;
  /** Rider's real location; omitted while only the fallback is known. */
  userLocation?: Coordinates;
  /**
   * The home map's purple explore dot, when the rider was exploring from it: drawn beside the
   * rider's own dot, and framed with the stop and vehicle in its place (the walk starts there).
   * The location button still goes to the rider.
   */
  exploreFrom?: Coordinates;
  /** Room (pt) to keep around framed points, clear of the controls drawn over the map. */
  fitPadding?: { top: number; right: number; bottom: number; left: number };
  vehicles: readonly RouteLiveVehicle[];
  /** The walk along the streets from the rider to the focused stop, drawn dotted (as on the trip map). */
  walkPath?: readonly { lat: number; lon: number }[];
};

const stopKey = (stop: GeometryStop): string => stop.stopId ?? stop.name;
const toPoint = (point: { lat: number; lon: number }): MapPoint => ({ latitude: point.lat, longitude: point.lon });

/**
 * About the zoom that frames the whole line (with some room around it) on a phone-width map: where
 * a line looked up by name opens, and what its direction arrow is placed for until the map has
 * framed the line itself.
 */
export function zoomToFrame(points: readonly { lat: number; lon: number }[]): number {
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  const middleLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const span = Math.max(Math.max(...lons) - Math.min(...lons), (Math.max(...lats) - Math.min(...lats)) / Math.cos((middleLat * Math.PI) / 180));
  return zoomForRegion(Math.max(span * 1.3, 0.05), 390);
}

/**
 * A live vehicle (Route View and the trip map): a white circle with the line's mode glyph and its
 * position's age (or the riders aboard), gliding to each refreshed spot rather than jumping there.
 */
export function LiveVehicleMarker({ color, mode, onPosition, onPress, order, project, projectionRevision, selected = false, shown = true, vehicle, zIndex }: {
  color: string;
  mode: TransitMode;
  /** Told where the vehicle is on the screen as it moves (the selected one only), and null once it's gone. */
  onPosition?: RouteMapProps['onSelectedVehiclePosition'];
  onPress?: (tripId: string) => void;
  /** The map's screen position for a point (MapCanvasRef.pointForCoordinate). */
  project?: (point: MapPoint) => Promise<{ x: number; y: number } | null>;
  /** Changed when the map moves, so the screen position is found again. */
  projectionRevision?: number;
  selected?: boolean;
  /** Fades in as this turns true, and out as it turns false. */
  shown?: boolean;
  vehicle: RouteLiveVehicle;
  /** Among the map's vehicles, higher draws over lower. */
  order?: number;
  zIndex: number;
}) {
  const { lat, lon } = useGlide(vehicle);
  const { tripId } = vehicle;
  // An answer is kept only if it's the latest asked for, and the vehicle is still the one picked.
  const projection = useRef({ selection: 0, requested: 0, reported: 0 });
  useEffect(() => {
    const updates = projection.current;
    return () => {
      updates.selection += 1;
      onPosition?.(null);
    };
  }, [onPosition]);
  useEffect(() => {
    if (!onPosition || !project) return;
    const updates = projection.current;
    const selection = updates.selection;
    const request = ++updates.requested;
    void project({ latitude: lat, longitude: lon }).then((point) => {
      if (!point || updates.selection !== selection || request <= updates.reported) return;
      updates.reported = request;
      onPosition({ tripId, ...point });
    }, () => undefined);
  }, [lat, lon, onPosition, project, projectionRevision, tripId]);
  // 0 plain, 1 while its popup is open, easing between (useSelectionScale).
  const selection = useSelectionScale(selected);
  const scale = 1 + (SELECTED_SCALE - 1) * selection;
  const opacity = useFade(shown);
  const avatars = vehicle.riders?.avatars ?? [];
  // The position's age ("12s") ticks each second.
  const now = useNow(1000);
  const age = vehicle.updatedAt != null ? formatAge(now - vehicle.updatedAt) : '';
  const boxWidth = SHADOW_ROOM + (avatars.length > 0 ? RIDER_AVATAR_LEFT + RIDER_AVATAR + (avatars.length - 1) * RIDER_AVATAR_STEP : VEHICLE_BOX);
  // The box is centered on the vehicle, then moved so the circle's center is what sits there.
  const circleX = SHADOW_ROOM + VEHICLE_SIZE / 2;
  const circleY = VEHICLE_BOX_HEIGHT - SHADOW_ROOM - VEHICLE_SIZE / 2;
  const offset: [number, number] = [boxWidth / 2 - circleX, VEHICLE_BOX_HEIGHT / 2 - circleY];
  // Grows about the circle's center, not the box's.
  const shiftX = circleX - boxWidth / 2;
  const shiftY = circleY - VEHICLE_BOX_HEIGHT / 2;
  if (!shown && opacity === 0) return null;
  return (
    <MapMarker
      accessibilityLabel={mode === 'bus' ? 'Bus' : 'Train'}
      coordinate={{ latitude: lat, longitude: lon }}
      offset={offset}
      onPress={onPress && shown ? () => onPress(tripId) : undefined}
      order={order}
      testID={`route-vehicle-${tripId}`}
      zIndex={selected || selection > 0 ? SELECTED_Z_INDEX : zIndex}
    >
        <View
          pointerEvents={onPress ? 'auto' : 'none'}
          style={[styles.vehicleBox, { width: boxWidth }, opacity < 1 && { opacity }, selection !== 0 && { transform: [{ translateX: shiftX }, { translateY: shiftY }, { scale }, { translateX: -shiftX }, { translateY: -shiftY }] }]}
          testID={`route-vehicle-drawing-${tripId}`}
        >
          <View style={styles.vehicleBadge} testID={`route-vehicle-badge-${vehicle.tripId}`}>
            <Icon color={color} name={mode === 'bus' ? 'bus' : mode === 'subway' ? 'subway' : mode === 'ferry' ? 'ferry' : 'rail'} size={22} />
          </View>
          {avatars.length > 0 ? avatars.map((avatar, index) => (
            // The first (the rider's own) on top; the white disc keeps each apart from its neighbor.
            <View key={index} style={[styles.riderAvatar, { left: SHADOW_ROOM + RIDER_AVATAR_LEFT + index * RIDER_AVATAR_STEP, zIndex: avatars.length - index }]}>
              <BeanAvatar config={avatar} size={RIDER_AVATAR - RIDER_DISC_INSET * 2} testID={`route-vehicle-rider-${vehicle.tripId}-${index}`} />
            </View>
          )) : vehicle.updatedAt != null ? (
            <View style={[styles.ageBadge, { backgroundColor: color }]} testID={`route-vehicle-age-badge-${vehicle.tripId}`}>
              <Text style={styles.ageText} testID={`route-vehicle-age-${vehicle.tripId}`}>{age}</Text>
            </View>
          ) : null}
        </View>
    </MapMarker>
  );
}

/** Real route map: actual stop positions, the real line, and live vehicles — for any route with a live feed. */
export function RouteMap({ centerOnUserRequest = 0, color, directionId, entranceFocus, exploreFrom, fitPadding = ROUTE_FIT_PADDING, focusStopId, focusStopName, lineKey, mode = 'rail', onOpenStop, onSelectedVehiclePosition, onUserPan, onVehiclePress, path, selectedVehicleId = null, settling = false, skippedPath, showRouteRequest = 0, stops, testID = 'route-map', userLocation, vehicles, walkPath }: RouteMapProps) {
  const mapRef = useRef<MapCanvasRef>(null);
  // Where the selected vehicle is on the screen, found again whenever the map comes to rest.
  const projectVehicle = useCallback((point: MapPoint) => mapRef.current?.pointForCoordinate(point) ?? Promise.resolve(null), []);
  const [projectionRevision, setProjectionRevision] = useState(0);
  const refreshProjection = selectedVehicleId && onSelectedVehiclePosition ? () => setProjectionRevision((revision) => revision + 1) : undefined;
  // Where the walk starts: the purple dot when exploring, else the rider.
  const walkOrigin = exploreFrom ?? userLocation;
  const { colors, isDark, mapTheme } = useTheme();
  const { reducedMotionActive } = useAppSettings();
  const land = mapLandColor(isDark, mapTheme);
  const riderMovedMap = useRef(false);
  // True from a location-button press until the rider pans (or asks for the whole route): keeps
  // following fresh GPS fixes.
  const followRider = useRef(false);
  const focusStop = stops[focusStopIndex(stops, focusStopId, focusStopName)];
  const wholeLine = useMemo(() => (path ?? stops).map(toPoint), [path, stops]);
  // Opens on the rider's stop; a line looked up by name opens about framed on its middle, then is framed exactly.
  const [initialCamera] = useState(() => {
    if (focusStop) return { center: toPoint(focusStop), zoom: FOCUS_ZOOM };
    const points = path ?? stops;
    const middle = points[Math.floor(points.length / 2)];
    return { center: middle ? toPoint(middle) : { latitude: 40.75, longitude: -73.95 }, zoom: points.length > 0 ? zoomToFrame(points) : 10 };
  });
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(initialCamera.zoom);
  const [selectedStop, setSelectedStop] = useState<GeometryStop | null>(null);
  // A tapped entrance shows its name above it, as on the trip map during GO.
  const [selectedEntrance, setSelectedEntrance] = useState<StationEntrance | null>(null);
  // Stop dots are drawn only once they're zoomed apart (stopDeclutter.ts); the rider's stop always is.
  const revealZoom = useMemo(() => stopRevealZoom(stops.map((stop) => ({ lat: stop.lat, lng: stop.lon }))), [stops]);
  // Only for dropping vehicles not heard from in 5 minutes; each marker ticks its own age.
  const now = useNow(30_000);
  // The ones farther along last, so they're drawn over the ones behind.
  const running = visibleTrains(vehicles, directionId, now);
  const shownVehicles = inLineOrder(path ?? stops, running);
  // Dots sit on the drawn line, not at the stop's own (platform) coordinates beside it.
  const dotSpots = useMemo(() => snapStopsToPath(path, stops), [path, stops]);
  const focusDot = focusStop ? dotSpots[stops.indexOf(focusStop)] : undefined;

  // Split at the rider's stop: faint behind it, full strength ahead.
  const line = useMemo(() => {
    const points = path ?? stops;
    const focusIndex = focusStop ? stops.indexOf(focusStop) : -1;
    if (focusIndex < 0) return { behind: [] as MapPoint[], ahead: points.map(toPoint), aheadPoints: [], behindPoints: [], wholePoints: points, focusIndex };
    const { behind, ahead } = splitPathAtStop(points, stops, focusIndex);
    return { behind: behind.map(toPoint), ahead: ahead.map(toPoint), aheadPoints: ahead, behindPoints: behind, wholePoints: null, focusIndex };
  }, [focusStop, path, stops]);

  // What every map offers (MapExtras.tsx), besides this line's own stops and vehicles.
  const extras = useMapExtras();
  const { clearStop, onStopPress, stop: tappedStop } = useTappedStop();
  const ownLine = useMemo(() => (lineKey ? [lineKey] : []), [lineKey]);
  // Where the map rests, and how much of it the page's sheet covers then.
  const sheetInset = useSheetInset();
  const window = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [camera, setCamera] = useState<Pick<MapCamera, 'bearing' | 'center' | 'zoom'> & { covered: number }>(() => ({ ...initialCamera, bearing: 0, covered: sheetInset?.get() ?? 0 }));
  const view = useMemo((): MapView => {
    const width = size?.width ?? Math.min(window.width, 540);
    const height = size?.height ?? window.height / 2;
    const halfHeight = (height - sheetPaddingExtra(camera.covered, height, 0, 0)) / 2;
    return {
      center: { lat: camera.center.latitude, lon: camera.center.longitude },
      metersPerPx: metersPerPixel(camera.zoom - ARROW_ZOOM_SLACK, camera.center.latitude),
      bearing: camera.bearing,
      // Clear of the controls over the map (the padding framing keeps), but never to a sliver.
      reach: {
        top: Math.max(halfHeight / 3, halfHeight - fitPadding.top),
        right: Math.max(width / 6, width / 2 - fitPadding.right),
        bottom: Math.max(halfHeight / 3, halfHeight - fitPadding.bottom),
        left: Math.max(width / 6, width / 2 - fitPadding.left),
      },
    };
  }, [camera, fitPadding.bottom, fitPadding.left, fitPadding.right, fitPadding.top, size, window.height, window.width]);
  // The arrow stays put while it's on screen, at any zoom (zoomed out, it grows instead), and moves
  // to the part of the line in view only once it's left the screen, so it never has to be looked for.
  const [placedArrow, setPlacedArrow] = useState<{ line: typeof line; spot: DirectionArrowSpot | null; view: MapView } | null>(null);
  const arrowStays = placedArrow !== null && placedArrow.line === line && (placedArrow.view === view || (placedArrow.spot !== null
    && inMapView({ ...view, metersPerPx: metersPerPixel(camera.zoom, camera.center.latitude) }, placedArrow.spot.point, ARROW_VIEW_INSET_PX)));
  if (!arrowStays) {
    // The line ahead of the rider's stop, or, with only the faint part behind it in view, that. A
    // line looked up by name has no rider's stop.
    const start = line.aheadPoints[0] ?? null;
    const spot = line.wholePoints
      ? visibleDirectionArrowAt(line.wholePoints, view)
      : visibleDirectionArrowAt(line.aheadPoints, view, start, [line.behindPoints]) ?? visibleDirectionArrowAt(line.behindPoints, view, null, [line.aheadPoints]);
    setPlacedArrow({ line, spot, view });
  }
  const arrow = placedArrow?.line === line ? placedArrow.spot : null;
  // Farther out the arrow is drawn larger, so it still reads beside a thinner-looking line.
  const arrowScale = Math.min(ARROW_MAX_SCALE, Math.max(1, 1 + (ARROW_FULL_ZOOM - zoom) * ARROW_SCALE_PER_ZOOM));
  const [arrowGrowth] = useState(() => new Animated.Value(arrowScale));
  useEffect(() => {
    Animated.timing(arrowGrowth, { toValue: arrowScale, duration: reducedMotionActive ? 0 : ARROW_GROW_MS, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [arrowGrowth, arrowScale, reducedMotionActive]);

  const frame = (points: MapPoint[]) => mapRef.current?.fitPoints(points, { padding: fitPadding, durationMs: FOCUS_MS, maxZoom: FRAME_MAX_ZOOM });

  // The rider, when they're near their stop: framed with it so they see the walk there.
  // The purple dot is always framed: its walk and stop are the point of the page.
  const nearRider = walkOrigin && focusStop && (exploreFrom != null || riderNearStop(walkOrigin, focusStop)) ? walkOrigin : null;
  // A subway or rail station is reached through its entrances, so its walk ends at the street and
  // thin dotted joins stand for the way inside (and for the rider already at the station). A bus
  // stop or ferry landing is on the street: its whole walk, however short, is the one dotted walk.
  const atStation = mode === 'subway' || mode === 'rail';
  const streetWalk = useMemo(() => {
    const from = walkOrigin ? { lat: walkOrigin.latitude, lon: walkOrigin.longitude } : null;
    if (atStation) return streetWalkToDraw(walkPath, from, focusStop);
    const near = nearRider ? { lat: nearRider.latitude, lon: nearRider.longitude } : null;
    return walkToStreetStop(walkPath, walkPath ? from : near, focusDot);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by value
  }, [atStation, focusStop, focusDot?.lat, focusDot?.lon, nearRider?.latitude, nearRider?.longitude, walkOrigin?.latitude, walkOrigin?.longitude, walkPath]);
  const connectors = useMemo(() => {
    if (!atStation) return [];
    const from = streetWalk ? walkOrigin : nearRider;
    if (!from) return [];
    return walkConnectors(streetWalk, { lat: from.latitude, lon: from.longitude }, focusDot).map((join) => join.map(toPoint));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by value
  }, [atStation, focusDot?.lat, focusDot?.lon, nearRider?.latitude, nearRider?.longitude, walkOrigin?.latitude, walkOrigin?.longitude, streetWalk]);
  // Set once the map has framed an approaching vehicle (below).
  const framedVehicle = useRef(false);
  // Once the rider sees the map it stays put, except for another stop: a fix or a vehicle found
  // later mustn't move it.
  const shownFor = useRef<string | null>(null);
  // Switching direction glides to that direction's next vehicle coming, its stop and the rider.
  // A switch mid-glide starts the next one from wherever the camera is, so it never jumps.
  const shownDirection = useRef(directionId);
  const directionVehicleUntil = useRef(0);
  const frameDirection = (): boolean => {
    if (!focusStop) return false;
    const vehicle = approachingVehicle(line.behindPoints, shownVehicles);
    const near = vehicle && distanceMeters(vehicle, focusStop) <= FRAME_VEHICLE_METERS ? vehicle : null;
    const rider = walkOrigin && distanceMeters({ lat: walkOrigin.latitude, lon: walkOrigin.longitude }, focusStop) <= DIRECTION_RIDER_METERS ? walkOrigin : null;
    const points = [toPoint(focusStop), ...(near ? [{ latitude: near.lat, longitude: near.lon }] : []), ...(rider ? [rider] : [])];
    if (points.length === 1) mapRef.current?.easeTo({ center: points[0]!, zoom: FOCUS_ZOOM, durationMs: DIRECTION_PAN_MS });
    else mapRef.current?.fitPoints(points, { padding: fitPadding, durationMs: DIRECTION_PAN_MS, maxZoom: FRAME_MAX_ZOOM });
    return near != null;
  };
  useEffect(() => {
    if (!ready || shownDirection.current === directionId) return;
    shownDirection.current = directionId;
    if (!focusStop) return;
    riderMovedMap.current = false;
    followRider.current = false;
    framedVehicle.current = true;
    // The stop-follow below must not frame this stop again.
    shownFor.current = stopKey(focusStop);
    directionVehicleUntil.current = frameDirection() ? 0 : Date.now() + DIRECTION_VEHICLE_WAIT_MS;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the direction; the rest is read then
  }, [ready, directionId, focusStop?.stopId]);
  // The new direction's vehicles often report a moment after the switch: frame the one coming then.
  useEffect(() => {
    if (!ready || riderMovedMap.current || directionVehicleUntil.current < Date.now()) return;
    if (frameDirection()) directionVehicleUntil.current = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-checked as vehicles report
  }, [vehicles]);

  // The nearest stop (and whether the rider is near it) often resolves after the page opens; follow
  // them until the rider pans. Keyed on near/far, not every GPS fix.
  useEffect(() => {
    if (!ready || !focusStop || riderMovedMap.current || framedVehicle.current) return;
    if (shownFor.current !== null) {
      if (shownFor.current === stopKey(focusStop)) return;
      shownFor.current = stopKey(focusStop);
    }
    if (nearRider) frame([toPoint(focusStop), nearRider]);
    else mapRef.current?.easeTo({ center: toPoint(focusStop), zoom: FOCUS_ZOOM, durationMs: FOCUS_MS });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the stop's identity and the rider being near
  }, [ready, focusStop?.stopId, nearRider != null]);

  // A live vehicle on its way to the rider's stop, known as the map opens: it opens on the stop and
  // that vehicle (and the rider, when they're near the stop).
  useEffect(() => {
    if (!ready || shownFor.current !== null || framedVehicle.current || riderMovedMap.current || !focusStop) return;
    const vehicle = approachingVehicle(line.behindPoints, shownVehicles);
    if (!vehicle || distanceMeters(vehicle, focusStop) > FRAME_VEHICLE_METERS) return;
    framedVehicle.current = true;
    frame([toPoint(focusStop), { latitude: vehicle.lat, longitude: vehicle.lon }, ...(nearRider ? [nearRider] : [])]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-checked as vehicles report; the rest is read then
  }, [ready, focusStop?.stopId, vehicles]);

  useEffect(() => {
    if (centerOnUserRequest === 0) return;
    followRider.current = true;
    riderMovedMap.current = true; // the nearest-stop focus must not pull the map back
  }, [centerOnUserRequest]);

  useEffect(() => {
    if (!ready || !followRider.current || !userLocation) return;
    mapRef.current?.easeTo({ center: userLocation, zoom: Math.max(zoom, FOCUS_ZOOM), durationMs: FOCUS_MS });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the request and fixes, at the zoom then
  }, [centerOnUserRequest, ready, userLocation]);

  // The route-overview button frames the whole line in this direction (every stop), clear of the
  // controls over the map's top and the page edge at its bottom.
  useEffect(() => {
    if (showRouteRequest === 0) return;
    followRider.current = false;
    riderMovedMap.current = true; // the nearest-stop focus must not pull the map back
    mapRef.current?.fitPoints(wholeLine, { padding: fitPadding, durationMs: FOCUS_MS });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request only; the line is read at request time
  }, [showRouteRequest]);

  // A stop row's entrances: marked on the map, which zooms in to frame them with the station.
  const entranceStop = entranceFocus ? stops.find((stop) => stop.stopId === entranceFocus.stopId) : undefined;
  const entrances = entranceStop?.entrances ?? [];
  // The rider's own station shows its entrances too, once the map is close enough to tell them apart.
  const shownEntrances = entrances.length > 0 ? entrances : atStation && focusStop && zoom >= NEAREST_ENTRANCES_ZOOM ? focusStop.entrances ?? [] : [];
  // The ones that could show stay mounted, so each fades in and out.
  const entranceKey = (entrance: StationEntrance) => `${entrance.lat},${entrance.lon}`;
  const shownEntranceKeys = new Set(shownEntrances.map(entranceKey));
  if (selectedEntrance) shownEntranceKeys.add(entranceKey(selectedEntrance));
  // The way in the rider's walk goes by is drawn bigger than the station's others.
  const walkEnd = walkPath?.at(-1);
  const isChosen = (entrance: StationEntrance) => walkEnd != null && distanceMeters(walkEnd, entrance) <= 3;
  const mapEntrances = [...new Map([...(atStation ? focusStop?.entrances ?? [] : []), ...entrances].map((entrance) => [entranceKey(entrance), entrance])).values()];
  useEffect(() => {
    if (!ready || !entranceStop || entrances.length === 0) return;
    followRider.current = false;
    riderMovedMap.current = true; // the nearest-stop focus must not pull the map back
    mapRef.current?.fitPoints([toPoint(entranceStop), ...entrances.map(toPoint)], { padding: fitPadding, durationMs: FOCUS_MS, maxZoom: ENTRANCE_MAX_ZOOM });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request; the stop is read then
  }, [ready, entranceFocus?.key]);

  const onReady = () => {
    setReady(true);
    refreshProjection?.();
    if (focusStop || wholeLine.length === 0) return;
    // The whole line, clear of the controls over the map's top.
    mapRef.current?.fitPoints(wholeLine, { padding: fitPadding, durationMs: 0 });
  };
  const onCameraIdle = ({ bearing, center, zoom: restingZoom }: MapCameraChange) => {
    setZoom(restingZoom);
    setCamera({ bearing: bearing ?? 0, center, covered: sheetInset?.get() ?? 0, zoom: restingZoom });
    refreshProjection?.();
  };

  const circles = useMemo(() => stops.flatMap((stop, index): MapCircle[] => {
    const focused = stop === focusStop;
    if (!focused && zoom < revealZoom && stop !== selectedStop) return [];
    // Stops behind the rider's stop in this direction fade with the line behind it. Stop dots stay white in the dark theme too.
    const passed = line.focusIndex >= 0 && index < line.focusIndex;
    // A stop live vehicles are passing by: a small faded dot, never the rider's highlighted one.
    if (stop.skipped) {
      return [{
        key: String(index),
        coordinate: toPoint(dotSpots[index] ?? stop),
        radius: LINE_WIDTH / 2 - 1,
        color: fadedOver('#FFFFFF', land, SKIPPED_STOP_ALPHA),
        strokeColor: fadedOver(color, land, SKIPPED_STOP_ALPHA),
        strokeWidth: STOP_RING,
        sortKey: 0,
        testID: `route-stop-skipped-${stop.name}`,
      }];
    }
    return [{
      key: String(index),
      coordinate: toPoint(dotSpots[index] ?? stop),
      radius: focused ? FOCUSED_STOP_RADIUS : LINE_WIDTH / 2,
      color: '#FFFFFF',
      // Solid, the faded line's own color: a see-through ring over the see-through line would look darker.
      strokeColor: focused || !passed ? color : fadedOver(color, land, BEHIND_LINE_ALPHA),
      strokeWidth: focused ? FOCUSED_STOP_RING : STOP_RING,
      sortKey: focused ? 1 : 0,
      testID: `route-stop-${stop.name}`,
    }];
  }), [color, dotSpots, focusStop, land, line.focusIndex, revealZoom, selectedStop, stops, zoom]);

  return (
    <View onLayout={({ nativeEvent: { layout } }) => setSize((current) => (current?.width === layout.width && current.height === layout.height ? current : { width: layout.width, height: layout.height }))} style={StyleSheet.absoluteFill}>
    <MapCanvas
      initialCamera={initialCamera}
      onCameraIdle={onCameraIdle}
      onPress={() => {
        setSelectedStop(null);
        setSelectedEntrance(null);
        clearStop();
      }}
      onStopPress={onStopPress}
      onReady={onReady}
      onShown={() => {
        shownFor.current = focusStop ? stopKey(focusStop) : '';
      }}
      onUserGesture={() => {
        riderMovedMap.current = true;
        followRider.current = false;
        onUserPan?.();
      }}
      ref={mapRef}
      settling={settling}
      testID={testID}
    >
      {/* The lines the rider switched on, under this one. */}
      <MapExtraLayers except={ownLine} faint={true} stop={tappedStop} />
      {skippedPath && skippedPath.length > 1 ? <MapPolyline color={withAlpha(color, BEHIND_LINE_ALPHA)} coordinates={skippedPath.map(toPoint)} dotted={true} id="route-line-skipped" testID="route-line-skipped" width={LINE_WIDTH - 2} zIndex={0} /> : null}
      {line.behind.length > 1 ? <MapPolyline color={withAlpha(color, BEHIND_LINE_ALPHA)} coordinates={line.behind} id="route-line-behind" testID="route-line-behind" width={LINE_WIDTH} zIndex={0} /> : null}
      <MapPolyline color={color} coordinates={line.ahead} id="route-line" testID="route-line" width={LINE_WIDTH} zIndex={1} />
      {connectors.map((join, index) => (
        <MapPolyline key={`connector-${index}`} color={colors.mutedInk} coordinates={join} dotted={true} id={`route-walk-connector-${index}`} testID={`route-walk-connector-${index}`} width={CONNECTOR_WIDTH} zIndex={2} />
      ))}
      {streetWalk ? (
        // The walk to the stop, dotted like the trip map's walking legs.
        <MapPolyline color={colors.mutedInk} coordinates={streetWalk.map(toPoint)} dotted={true} id="route-walk" testID="route-walk" width={WALK_WIDTH} zIndex={2} />
      ) : null}
      <MapCircles
        circles={circles}
        id="route-stops"
        onPress={(key) => {
          setSelectedEntrance(null);
          setSelectedStop(stops[Number(key)] ?? null);
        }}
        testID="route-stops"
        zIndex={3}
      />
      {/* The rider's saved places, under the trip's own markers. */}
      <SavedPlaceMarkers onPress={extras?.openSavedPlace} zIndex={0} zoom={zoom} />
      {arrow ? (
        // Which way the line runs, beside the part of it on screen; it turns with the map.
        <MapMarker coordinate={toPoint(arrow.point)} key="direction-arrow" rotation={arrow.bearing} testID="route-direction-arrow" zIndex={1}>
          <Animated.View pointerEvents="none" style={{ width: DIRECTION_ARROW_BOX, height: DIRECTION_ARROW_BOX, transform: [{ scale: arrowGrowth }] }}>
            <DirectionArrow color={color} side={arrow.side} />
          </Animated.View>
        </MapMarker>
      ) : null}
      {shownVehicles.map((vehicle, index) => {
        const selected = vehicle.tripId === selectedVehicleId;
        return (
          <LiveVehicleMarker
            key={vehicle.tripId}
            color={color}
            mode={mode}
            onPosition={selected ? onSelectedVehiclePosition : undefined}
            onPress={onVehiclePress}
            order={index}
            project={projectVehicle}
            projectionRevision={selected ? projectionRevision : undefined}
            selected={selected}
            vehicle={vehicle}
            zIndex={2}
          />
        );
      })}
      {mapEntrances.map((entrance) => (
        <EntranceMarker key={`entrance-${entranceKey(entrance)}`} accessibilityLabel={entranceLabel(entrance)} color={color} chosen={isChosen(entrance)} coordinate={toPoint(entrance)} onPress={() => {
          setSelectedStop(null);
          setSelectedEntrance(entrance);
        }} shown={shownEntranceKeys.has(entranceKey(entrance))} testID="route-entrance" />
      ))}
      {selectedEntrance && mapEntrances.some((entrance) => entranceKey(entrance) === entranceKey(selectedEntrance)) ? (
        // The tapped entrance's name, in the trip map's label.
        <MapMarker anchor="bottom" coordinate={toPoint(selectedEntrance)} offset={[0, -14]} testID="route-entrance-label" zIndex={4}>
          <View style={[styles.entranceLabel, { backgroundColor: colors.surface, shadowColor: colors.shadow }]}>
            <Text numberOfLines={1} style={[styles.entranceLabelText, { color: colors.ink }]}>{entranceLabel(selectedEntrance)}</Text>
          </View>
        </MapMarker>
      ) : null}
      {exploreFrom ? (
        <MapMarker accessibilityLabel="Exploring from here" coordinate={exploreFrom} testID="route-explore-dot" zIndex={3}>
          <View style={[styles.exploreDot, { backgroundColor: colors.searchCenter, shadowColor: colors.searchCenter }]} />
        </MapMarker>
      ) : null}
      {selectedStop ? (
        // The tapped stop's name, in the app's own font and card; tapping it opens the line there.
        <MapMarker anchor="bottom" coordinate={toPoint(selectedStop)} offset={[0, -10]} testID={`route-callout-${selectedStop.name}`} zIndex={4}>
          <Pressable
            accessibilityLabel={onOpenStop ? `Open ${selectedStop.name}` : selectedStop.name}
            accessibilityRole={onOpenStop ? 'button' : 'text'}
            disabled={!onOpenStop}
            onPress={onOpenStop ? () => onOpenStop(selectedStop) : undefined}
            style={[styles.stopCallout, { backgroundColor: colors.surface, borderColor: isDark ? colors.border : color }]}
          >
            <Text numberOfLines={2} style={[styles.stopCalloutText, { color: colors.ink }]}>{selectedStop.name}</Text>
            {onOpenStop ? <Icon color={colors.mutedInk} name="forward" size={14} /> : null}
          </Pressable>
        </MapMarker>
      ) : null}
      {userLocation ? <RiderLocationMarker coordinate={userLocation} testID={`${testID}-user-location`} zIndex={5} /> : null}
    </MapCanvas>
    </View>
  );
}

const styles = StyleSheet.create({
  // The home map's purple explore dot, as it looks there.
  exploreDot: { width: 17, height: 17, borderWidth: 3, borderRadius: 8.5, borderColor: '#FFFFFF', shadowOpacity: 0.32, shadowRadius: 5, shadowOffset: { width: 0, height: 0 }, elevation: 3 },
  // The trip map's stop label (TripMap.tsx).
  entranceLabel: { maxWidth: 240, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 12, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4 },
  entranceLabelText: { fontFamily: fontFamilies.bold, fontSize: 13 },
  stopCallout: {
    maxWidth: 240,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderWidth: 1.5,
    borderRadius: 16,
    shadowColor: '#16324F',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 4,
  },
  stopCalloutText: {
    flexShrink: 1,
    fontFamily: fontFamilies.extraBold,
    fontSize: 15,
  },
  vehicleBox: {
    height: VEHICLE_BOX_HEIGHT,
  },
  // Borderless white circle with a route-color glyph: three times a stop dot's size and carrying
  // the mode glyph (stop dots never do), so a vehicle reads apart from a stop.
  vehicleBadge: {
    position: 'absolute',
    left: SHADOW_ROOM,
    bottom: SHADOW_ROOM,
    width: VEHICLE_SIZE,
    height: VEHICLE_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: VEHICLE_SIZE / 2,
    backgroundColor: '#FFFFFF',
    // With no outline, the shadow is what keeps the white circle visible on pale map tiles.
    shadowColor: '#16324F',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 5,
    elevation: 6,
  },
  riderAvatar: {
    position: 'absolute',
    top: 0,
    width: RIDER_AVATAR,
    height: RIDER_AVATAR,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RIDER_AVATAR / 2,
    backgroundColor: '#FFFFFF',
    shadowColor: '#16324F',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.3,
    shadowRadius: 2,
    elevation: 3,
  },
  ageBadge: {
    position: 'absolute',
    top: 0,
    right: 0,
    minWidth: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
    borderRadius: 12,
  },
  ageText: {
    color: '#FFFFFF',
    fontFamily: 'Nunito_800ExtraBold',
    fontSize: 9,
  },
});
