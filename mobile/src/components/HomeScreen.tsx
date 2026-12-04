import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, BackHandler, Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '../auth/AuthContext';
import { applyRouteLive } from '../data/applyRouteLive';
import { NEARBY_CACHE_KEY, RIDE_GUIDE_CACHE_KEY, readCache, writeCache } from '../data/deviceCache';
import { guidanceForNavigation, type TripEndpointReference } from '../data/enrouteNavigation';
import { isRideGuideTrip, type RideGuideRequest } from '../data/rideGuide';
import { describeTransitLine, discoveredRouteToRouteDetail, fetchNearbyTransit, fetchRouteAtStop, filterOutPinnedDuplicates, routeDetailAt, type DiscoveredRoute } from '../data/nearbyTransit';
import type { IndexedLine } from '../data/lineIndex';
import { distanceMeters } from '../data/routeDirection';
import { SERVICE_AREA_FALLBACK } from '../data/serviceArea';
import { prefetchRouteGeometry, type LineTransfer } from '../data/routeGeometry';
import { removeSavedRoute, saveRoute, savedRouteFrom, savedRouteToRouteDetail, setRouteAlerts, setRouteFavorite, subscribeToSavedRoutes, type AlertHours, type RouteAlertSetting, type SavedRoute } from '../data/savedRoutes';
import { registerForRouteAlerts } from '../lib/notifications';
import { EMPTY_LINE_LAYERS, lineLayerRouteKey, loadMapLines, readLineLayerChoice, writeLineLayerChoice, type LineLayerChoice, type LineLayerRoute, type MapLine } from '../data/lineLayers';
import type { SearchPlace } from '../data/placesSearch';
import { TransitLiveProvider, useTransitLive } from '../data/TransitLiveContext';
import { riderLocation, type Itinerary, type ResumePlanRequest, type TripMode } from '../data/tripPlanning';
import {
  findSavedLocation,
  locationToPlace,
  placeFromName,
  removeSavedLocation,
  saveLocation,
  subscribeToSavedLocations,
  type SavedLocation,
  saveLabeledLocation,
  savedPlaceName,
  savedPlaceGroups,
  type SavedPlaceStyle,
} from '../data/userData';
import {
  routes,
  type RouteDetail,
  type TripTimeChoice,
} from '../data/transit';
import { AdminToolsView, type PopupPreview } from '../debug/AdminToolsView';
import { DebugBanner } from '../debug/DebugBanner';
import { useDebug } from '../debug/DebugContext';
import { pinnedSpotLabel } from '../debug/presets';
import { useCurrentLocation, type Coordinates } from '../hooks/useCurrentLocation';
import { useActiveTrip, type ActiveTripCoordinator } from '../hooks/useActiveTrip';
import { AccountWriteCancelled, useAccountWrites } from '../hooks/useAccountWrites';
import { discardAccount } from '../data/accountData';
import { useTripGuidanceAlerts } from '../hooks/useTripGuidanceAlerts';
import { useBackgroundTripAlerts } from '../hooks/useBackgroundTripAlerts';
import { useTripRide } from '../hooks/useTripRide';
import { useTripLiveStatus } from '../hooks/useTripLiveStatus';
import { useTripDisruptions } from '../hooks/useTripDisruptions';
import { projectNavigationTiming, projectTripTiming } from '../data/tripTiming';
import { remainingWalkSeconds } from '../data/tripRecovery';
import { MapBearingContext, useMapBearingStore } from '../map/mapBearing';
import { MapCompassButton } from './MapCompassButton';
import { useMissedDeparture } from '../hooks/useMissedDeparture';
import { leaveBy } from '../data/leaveWithin';
import { useAutomaticTripRecovery } from '../hooks/useAutomaticTripRecovery';
import { tripRunRefKey } from '../data/tripRunRef';
import { useNow } from '../hooks/useNow';
import { useThumbSide } from '../hooks/useThumbSide';
import { useViewportSize } from '../hooks/useViewportSize';
import { ThemedStatusBar, useThemedStyles } from '../theme/AppSettings';
import { ScreenTransition } from '../theme/motion';
import type { Palette } from '../theme/colors';
import { fontFamilies } from '../theme/typography';
import { SavedPlacesProvider } from './SavedPlaceMarkers';
import { ConfirmDialog } from './ConfirmDialog';
import { CurrentLocationButton } from './CurrentLocationButton';
import { DeparturesView } from './DeparturesView';
import { EnrouteRecoveryView, TripDemoControls, type EnrouteLocationState } from './EnrouteNavigationView';
import { PlannedTripDetailView, type LiveTripFollow } from './PlannedTripDetailView';
import { useHurryUp } from '../hooks/useHurryUp';
import { RideGuideView } from './RideGuideView';
import { HomeMap, type HomeMapCamera } from './HomeMap';
import { LineLayersSheet } from './LineLayersSheet';
import { MapExtrasProvider, type MapExtras } from './MapExtras';
import { LineOpeningView } from './LineOpeningView';
import { LoadingScreen } from './LoadingScreen';
import { MAP_CONTROL_SIZE, MapControlButton } from './MapControlButton';
import { PressableScale } from './PressableScale';
import { ProfileView } from './ProfileView';
import type { RideFix } from '../data/rideDetection';
import { rideFixFrom, type RideTracking } from '../data/rideTracking';
import { rankByAgency } from '../data/agencyOrder';
import { useUserPreferences } from '../data/userPreferences';
import { MapPickerView } from './MapPickerView';
import { RouteAlertsPrompt, type RouteAlertsRequest } from './RouteAlertsPrompt';
import { RouteDetailView, type TappedStop } from './RouteDetailView';
import { SavedPlaceDetailsSheet } from './SavedPlaceDetailsSheet';
import { StopRoutesSheet } from './StopRoutesSheet';
import type { MapStop } from '../map/mapTypes';
import { Toast, type ToastMessage } from './Toast';
import { SavePlaceSheet, type SavePlaceRequest } from './SavePlaceSheet';
import { OnboardingScreen } from './OnboardingScreen';
import { ResumeTripCard } from './ResumeTripCard';
import { CURRENT_LOCATION_LABEL, initialResultsCriteria, RouteResultsView, type ResultsCriteria } from './RouteResultsView';
import { navigationMapProgress, type TripMapCamera } from '../data/tripMap';
import { useSupportPopup } from '../data/nudgePrompt';
import { useSystemNotice } from '../data/systemNotices';
import { SupportCard } from './SupportCard';
import { SupportPopup } from './SupportPopup';
import { SystemNoticeBanner } from './SystemNoticeBanner';
import { SearchHeader } from './SearchHeader';
import { SearchView } from './SearchView';
import { TransitSheet, type TransitTabId } from './TransitSheet';
import { MIN_VISIBLE_MAP } from '../map/mapSheetInset';
import { mapPageMapHeight, SHEET_LOWER_DROP } from './mapSheetLayout';
import { radii } from '../theme/shape';

// Height reserved for the floating search header at the top of the map.
const HEADER_INSET = 80;
// Same footprint as the blue current-location dot (CurrentLocationMarker).
const SEARCH_CENTER_SIZE = 17;
const NEARBY_SEARCH_DEBOUNCE_MS = 600;
// GPS fixes arrive every few seconds (about every second on the web, where the watch's distance
// filter isn't honored) and drift while the rider stands still. Nearby is searched again only once
// the point has moved this far: searching on every fix ran into the per-rider rate limit.
const NEARBY_RESEARCH_METERS = 150;
const LOCATION_UNAVAILABLE_NOTICE_MS = 1000;
/** How long a saved Route View ride stays resumable on its page (a ride never runs a day). */
const RIDE_GUIDE_CACHE_MS = 24 * 60 * 60 * 1000;
/** Admin tools' sample holiday reminder. */
const PREVIEW_NOTICE = { id: 'preview', text: 'Thanksgiving Thursday: holiday schedules on most lines', accessibilityLabel: 'Thanksgiving Thursday. Most lines run a holiday or Sunday schedule, with fewer trips.' };
// A cached nearby list older than a day is more misleading than helpful.
const NEARBY_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Choosing a place to save: straight away under `label` when set, else named in SavePlaceSheet. */
// `replacing`: a saved place's edit sheet, waiting on the new address the search picks for it.
type SavedPlacePick = { label?: 'Home' | 'Work' | 'School'; returnTo: 'home' | 'search' | 'favorites' | 'settings'; replacing?: SavePlaceRequest };
// `mapCamera`: back from editing an endpoint without choosing one, the map stays where the rider
// had moved it; any change to the trip (a new endpoint, filters, time) clears it and reframes.
type ResultsViewState = { name: 'results'; criteria: ResultsCriteria; returnTo: 'search' | 'favorites' | 'home'; mapCamera?: TripMapCamera | null };

type ActiveView =
  | { name: 'home' }
  // `editing`: changing one endpoint of an open Route Results, which this search returns to.
  // `pickOnMap`: "Choose on map" is open over this search, and its pin is chosen like a result.
  | { name: 'search'; editing?: { field: 'origin' | 'destination'; results: ResultsViewState }; pickMockLocation?: boolean; pickSavedPlace?: SavedPlacePick; pickOnMap?: boolean }
  // `route` is the snapshot opened, so the page never depends on the route still being nearby.
  // `previous`: where Back goes (search, or the route a stop or transfer was tapped on); else Home.
  // `wholeRoute`: the whole line, opened from search rather than at a stop.
  | { name: 'route'; routeId: string; route: RouteDetail; directionIndex?: number; previous?: ActiveView; wholeRoute?: boolean }
  // A searched line, from the tap until its stops are known and `route` opens.
  | { name: 'lineOpening'; line: IndexedLine; failed: boolean }
  // "More departures" for one direction of an opened route; back returns to that route and direction.
  | { name: 'departures'; routeId: string; route: RouteDetail; directionIndex: number; previous?: ActiveView; wholeRoute?: boolean }
  // Route View's GO: one line from the rider's stop, to pick where they get off; back returns to `previous`.
  | { name: 'rideGuide'; request: RideGuideRequest; previous: ActiveView }
  | ResultsViewState
  // The trip under way, followed on its Trip Details page.
  | { name: 'activeTrip' }
  | { name: 'profile'; route?: 'places' }
  | { name: 'admin' };


const MAX_SAVED_LOCATIONS = 50;
const NO_SAVED_ROUTES: readonly SavedRoute[] = [];
const NO_SAVED_LOCATIONS: readonly SavedLocation[] = [];

/** The place a Route Results destination stands for; a swapped-in or demo one is known only by name. */
function destinationPlaceOf(criteria: ResultsCriteria): SearchPlace {
  return criteria.destinationPlace?.title === criteria.destination ? criteria.destinationPlace : placeFromName(criteria.destination);
}

function toggleItem<T>(items: readonly T[], item: T): T[] {
  return items.includes(item) ? items.filter((value) => value !== item) : [...items, item];
}

type RouteDetailScreenProps = {
  initialDirectionIndex?: number;
  isFavorite: boolean;
  onBack: () => void;
  onOpenDepartures: (directionIndex: number) => void;
  onOpenStop: (stop: TappedStop) => void;
  onOpenTransfer: (transfer: LineTransfer, stop: TappedStop) => void;
  onGo?: (request: RideGuideRequest) => void;
  tripBanner?: ReactNode;
  activeRide?: { directionIndex: number; onEnd: () => void };
  wholeRoute?: boolean;
  onRefreshLocation: () => void;
  onToggleFavorite: () => void;
  alerts?: { on: boolean; onOpen: () => void };
  route: RouteDetail;
  location: Coordinates;
  locationKnown: boolean;
  locationFix?: RideFix | null;
  /** The purple explore dot, when the rider panned the home map away: walks start there. */
  exploreFrom?: Coordinates;
  onTripLine?: boolean;
  tripRide?: RideTracking;
};

/** Reads live transit data itself — must render under TransitLiveProvider, which HomeScreen itself can't consume. */
function RouteDetailScreen({ activeRide, alerts, exploreFrom, initialDirectionIndex, isFavorite, location, locationFix, locationKnown, onBack, onGo, onOpenDepartures, onOpenStop, onOpenTransfer, onRefreshLocation, onToggleFavorite, onTripLine, route, tripBanner, tripRide, wholeRoute }: RouteDetailScreenProps) {
  const live = useTransitLive(route.id);
  // Re-applies live data every 30 s so countdowns age and past departures drop between polls.
  const now = useNow(30_000);
  return (
    <RouteDetailView
      activeRide={activeRide}
      alerts={alerts}
      exploreFrom={exploreFrom}
      initialDirectionIndex={initialDirectionIndex}
      isFavorite={isFavorite}
      location={location}
      locationFix={locationFix}
      locationKnown={locationKnown}
      onBack={onBack}
      onGo={onGo}
      onOpenDepartures={onOpenDepartures}
      onOpenStop={onOpenStop}
      onOpenTransfer={onOpenTransfer}
      onRefreshLocation={onRefreshLocation}
      onToggleFavorite={onToggleFavorite}
      onTripLine={onTripLine}
      route={applyRouteLive(route, live, now)}
      tripBanner={tripBanner}
      tripRide={tripRide}
      wholeRoute={wholeRoute}
    />
  );
}

/** Like RouteDetailScreen: reads live data so each direction carries the rider's nearest stop. */
function DeparturesScreen({ directionIndex, onBack, route }: { directionIndex: number; onBack: () => void; route: RouteDetail }) {
  const live = useTransitLive(route.id);
  const now = useNow(30_000);
  return <DeparturesView directionIndex={directionIndex} onBack={onBack} route={applyRouteLive(route, live, now)} />;
}

export function HomeScreen() {
  const styles = useThemedStyles(createStyles);
  // `null` means startup has not chosen a screen yet. Once UID-scoped hydration resolves, a
  // restored trip opens directly; every user navigation then records an explicit view choice.
  const [requestedView, setActiveView] = useState<ActiveView | null>(null);
  const [homeTab, setHomeTab] = useState<TransitTabId>('nearby');
  const [selectedTrip, setSelectedTrip] = useState<{ itinerary: Itinerary; resumeRequest: ResumePlanRequest } | null>(null);
  const [tripTime, setTripTime] = useState<TripTimeChoice>({ mode: 'now' });
  const [arrivedDestination, setArrivedDestination] = useState<string | null>(null);
  const [tripStartFailed, setTripStartFailed] = useState(false);
  // Admin tools: one of the popups, shown on Home on demand.
  const [popupPreview, setPopupPreview] = useState<PopupPreview | null>(null);
  // Route View's GO while another trip is under way: asked first, then that ride replaces it without asking again.
  // Route View's END, waiting for the rider to confirm.
  const [endingFromRoute, setEndingFromRoute] = useState(false);
  const [goOverTrip, setGoOverTrip] = useState<Extract<ActiveView, { name: 'rideGuide' }> | null>(null);
  const [approvedRide, setApprovedRide] = useState<RideGuideRequest | null>(null);
  // A trip's star saves its destination to the account (Firestore), listed under Favorites -> Places.
  const { user } = useAuth();
  // A guest has a session but no account: nothing is saved, as if signed out.
  const uid = user?.isAnonymous ? undefined : user?.uid;
  const { run: writeAccount, isCurrent: isCurrentAccount } = useAccountWrites(uid);
  const [actionFeedback, setActionFeedback] = useState<(ToastMessage & { uid: string }) | null>(null);
  const feedback = useCallback((text: string) => {
    if (uid && isCurrentAccount()) setActionFeedback({ text, uid, id: Date.now() });
  }, [isCurrentAccount, uid]);
  const pendingStars = useRef(new Map<string, { value: boolean }>());
  const alertIntents = useRef(new Map<string, number>());
  // One "Save" star replaces pin + favorite: saved routes lead Nearby and fill Favorites -> Routes.
  // Real lines are saved to the account (with their alert setting), so they show anywhere and
  // the backend can push their alerts; the demo catalog's illustrative routes stay on this device.
  // Nothing is saved by default.
  const [savedRouteState, setSavedRouteState] = useState<{ uid: string; routes: readonly SavedRoute[] } | null>(null);
  const accountRoutes = savedRouteState && savedRouteState.uid === uid ? savedRouteState.routes : NO_SAVED_ROUTES;
  const [localSavedRouteIds, setLocalSavedRouteIds] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToSavedRoutes(uid, (routes) => setSavedRouteState({ uid, routes }));
  }, [uid]);
  // Starred lines only; a line kept just for its alerts isn't a favorite.
  const savedRouteIds = useMemo(() => [...accountRoutes.filter((route) => route.favorite).map((route) => route.id), ...localSavedRouteIds], [accountRoutes, localSavedRouteIds]);
  const accountRouteDetails = useMemo(() => new Map(accountRoutes.map((route) => [route.id, savedRouteToRouteDetail(route)])), [accountRoutes]);
  // Right after saving a line: "When should we alert you?" (null when closed).
  const [alertsPrompt, setAlertsPrompt] = useState<(RouteAlertsRequest & { route: RouteDetail }) | null>(null);
  // New searches start from the rider's travel preferences; a ref keeps the open callbacks stable.
  const { preferences: userPreferences, updatePreferences } = useUserPreferences();
  const nearbyOrder = userPreferences.nearby;
  const travelPreferences = userPreferences.travel;
  const travelPreferencesRef = useRef(travelPreferences);
  const stepFreeRef = useRef(userPreferences.stepFree);
  useEffect(() => {
    travelPreferencesRef.current = travelPreferences;
    stepFreeRef.current = userPreferences.stepFree;
  }, [travelPreferences, userPreferences.stepFree]);
  const trip = useActiveTrip(user?.uid);
  const {
    advance: advanceTrip,
    cancelReplacement,
    confirmReplacement,
    end: endTrip,
    resetForAdmin: resetTripForAdmin,
    retry: retryTrip,
    start: startActiveTrip,
    applyRecovery: applyRouteRecovery,
    changeDepartures,
  } = trip;
  // The ride page a Route View GO trip is followed on, kept on the device so Resume (or reopening
  // the app) goes back to that page instead of the separate navigation screen.
  const [rideRequest, setRideRequest] = useState<RideGuideRequest | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readCache<RideGuideRequest>(RIDE_GUIDE_CACHE_KEY, RIDE_GUIDE_CACHE_MS).then((cached) => {
      if (!cancelled && cached) setRideRequest((current) => current ?? cached);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const activeRideRequest = rideRequest && trip.active && isRideGuideTrip(rideRequest, trip.active.itinerary.id) ? rideRequest : null;
  const tripView = useMemo<ActiveView>(
    () => (activeRideRequest ? { name: 'rideGuide', request: activeRideRequest, previous: { name: 'home' } } : { name: 'activeTrip' }),
    [activeRideRequest],
  );
  const activeView = useMemo<ActiveView>(() => requestedView ?? (
    trip.status === 'active' || trip.status === 'recovery' ? tripView : { name: 'home' }
  ), [requestedView, trip.status, tripView]);
  // Opening Pathly with a trip under way goes to it once; Home shown with no trip stays Home, so a
  // trip that starts or comes back in the background never pulls the rider off where they are.
  const tripUid = user?.uid;
  useEffect(() => {
    if (requestedView === null && tripUid && trip.status === 'idle') setActiveView({ name: 'home' });
  }, [requestedView, trip.status, tripUid]);
  const [savedPlaceState, setSavedPlaceState] = useState<{ uid: string; locations: readonly SavedLocation[] } | null>(null);
  const savedLocations = savedPlaceState && savedPlaceState.uid === uid ? savedPlaceState.locations : NO_SAVED_LOCATIONS;
  const { height } = useViewportSize();
  const mapBearing = useMapBearingStore();
  const { location, mocked: locationMocked, navigationFix, navigationStale, provisional: locationProvisional, refresh: refreshLocation, status: locationStatus } = useCurrentLocation(trip.active != null);
  const selectedStatus = useTripLiveStatus({ uid: user?.uid, sessionId: trip.active?.sessionId, itinerary: trip.active?.itinerary });
  const activeTiming = useMemo(() => trip.active ? projectTripTiming(trip.active.itinerary, selectedStatus.statuses, selectedStatus.now,
    { cursor: trip.active.cursor, remainingWalkSeconds: remainingWalkSeconds(trip.active, navigationFix, selectedStatus.now) }) : null,
    [trip.active, navigationFix, selectedStatus.statuses, selectedStatus.now]);
  const activeViewPlan = useMemo(() => trip.active && activeTiming ? projectNavigationTiming(trip.active.plan, activeTiming) : trip.active?.plan,
    [trip.active, activeTiming]);
  const disruptions = useTripDisruptions(trip.active, selectedStatus.statuses, activeTiming, selectedStatus.now);
  const recoveredFromId = trip.active?.itinerary.id;
  const applyRecoveredTrip = useCallback<ActiveTripCoordinator['applyRecovery']>((input) => applyRouteRecovery({ ...input, beforePublish: () => {
    // An old one-line page must not auto-start its old service after an autonomous onward route.
    setActiveView((view) => view?.name === 'rideGuide' && recoveredFromId && isRideGuideTrip(view.request, recoveredFromId) ? { name: 'activeTrip' } : view);
    input.beforePublish?.();
  } }), [applyRouteRecovery, recoveredFromId]);
  const firstWalkLeft = useMemo(() => (trip.active ? remainingWalkSeconds(trip.active, navigationFix, selectedStatus.now) : undefined), [trip.active, navigationFix, selectedStatus.now]);
  useMissedDeparture(trip.active, activeTiming?.projectedItinerary ?? null, firstWalkLeft, changeDepartures);
  useAutomaticTripRecovery(trip.active, selectedStatus.statuses, navigationFix, applyRecoveredTrip);
  // Shares the ride the trip's on, wherever in the app the rider is, Route View included.
  const tripStep = trip.active && (trip.active.cursor.phase === 'waiting-to-board' || trip.active.cursor.phase === 'riding')
    ? trip.active.itinerary.steps[trip.active.cursor.stepIndex]
    : undefined;
  const tripRide = useTripRide(tripStep, rideFixFrom(navigationFix, Boolean(navigationStale)));
  const tripLeg = tripStep?.kind === 'transit' ? tripStep.liveRoute : undefined;
  const { isAdmin, mockLocation, overlays, setMockLocation } = useDebug();
  const resumeGuidance = useMemo(
    () => (trip.active && activeViewPlan ? guidanceForNavigation(activeViewPlan, trip.active.cursor) : null),
    [trip.active, activeViewPlan],
  );
  // Spoken steps, vibrations, and the lock-screen notification, wherever in the app the rider is.
  useTripGuidanceAlerts({
    uid: user?.uid,
    stepIndex: trip.active?.cursor.stepIndex,
    journeyKey: tripStep?.kind === 'transit' && tripStep.runRef ? tripRunRefKey(tripStep.runRef) : trip.active?.selection.fingerprint,
    sessionId: trip.active?.sessionId ?? null,
    guidance: resumeGuidance,
    arrivedDestination,
    settings: userPreferences.tripGuidance,
    notificationsEnabled: userPreferences.notifications.enabled && userPreferences.notifications.tripReminders,
  });
  useBackgroundTripAlerts(trip.active, !locationMocked && userPreferences.notifications.enabled
    && ((userPreferences.tripGuidance.notification && userPreferences.notifications.tripReminders) || userPreferences.notifications.disruptions), trip.advance,
  { hydrating: trip.status === 'hydrating', recovery: trip.recovery });
  const hasResumableTrip = trip.status === 'active' || trip.status === 'recovery';
  const supportPopup = useSupportPopup(hasResumableTrip, userPreferences.supportPrompts);
  // A holiday that changes service on every line (Thanksgiving, Christmas…), under the search bar.
  const systemNotice = useSystemNotice();
  // Where the search header ends, measured from the top of the screen: the header sits below the
  // status bar, so everything placed under it (the map's padding, the location pill) does too.
  const statusBarInset = useSafeAreaInsets().top;
  const homeHeaderInset = statusBarInset + (hasResumableTrip ? 158 : HEADER_INSET);
  const processedFixRef = useRef<string | null>(null);
  const [followEvidence, setFollowEvidence] = useState<{ sessionId: string; fix: NonNullable<typeof navigationFix> } | null>(null);
  // Admin overlay: the last tapped map point, until dismissed.
  const [tappedPoint, setTappedPoint] = useState<Coordinates | null>(null);
  // Admin: a long-pressed map point waiting for "Use as mock location".
  const [pendingMockPoint, setPendingMockPoint] = useState<Coordinates | null>(null);
  const [isLocationCentered, setIsLocationCentered] = useState(false);
  // Home cards currently on screen; live data is fetched only for these (or the open route).
  const [visibleRouteIds, setVisibleRouteIds] = useState<readonly string[]>([]);
  // Bumped to recenter the home map: once on the first GPS fix and on each location-button press.
  // Routine GPS updates move only the rider's dot, never the map.
  const [recenterRequest, setRecenterRequest] = useState(0);
  const [hasCenteredOnFix, setHasCenteredOnFix] = useState(false);
  // "Finding your location" stays while it's true; "unavailable" is only a brief heads-up.
  const [unavailableNoticeDone, setUnavailableNoticeDone] = useState(false);
  useEffect(() => {
    if (locationStatus !== 'unavailable') return undefined;
    const timer = setTimeout(() => setUnavailableNoticeDone(true), LOCATION_UNAVAILABLE_NOTICE_MS);
    return () => {
      clearTimeout(timer);
      setUnavailableNoticeDone(false);
    };
  }, [locationStatus]);
  const showLocationNotice = locationStatus === 'loading' || (locationStatus === 'unavailable' && !unavailableNoticeDone);
  // The first fix is often a quick one (cached, or Wi-Fi/cell). When GPS confirms it, the map
  // centers once more, unless the rider has moved it meanwhile.
  const [centeredOnQuickFix, setCenteredOnQuickFix] = useState(false);
  const [riderMovedMap, setRiderMovedMap] = useState(false);
  if (!hasCenteredOnFix && locationStatus === 'located') {
    setHasCenteredOnFix(true);
    setCenteredOnQuickFix(locationProvisional);
    setRecenterRequest((count) => count + 1);
  } else if (centeredOnQuickFix && locationStatus === 'located' && !locationProvisional) {
    setCenteredOnQuickFix(false);
    if (!riderMovedMap) setRecenterRequest((count) => count + 1);
  }

  // Every real nearby route, across every configured agency — not a fixed handful of
  // hand-picked lines (nearbyTransit.ts). Fetched only on real location changes (the watch in
  // useCurrentLocation already throttles how often that is) — deliberately *not* on pin/unpin,
  // since re-fetching from the network would briefly empty this list while reloading, and a
  // route whose own detail page is open (e.g. because the rider just pinned it from there)
  // would disappear from `findRoute` lookups during that gap and bounce them back to Home.
  // Pin state only affects the separate, pure `nearbyRoutes` filter below.
  // Once loaded, a re-fetch keeps showing the previous list (`refreshing`) instead of emptying
  // it: location updates arrive every few seconds, and an empty gap made the open route page
  // lose its route and bounce back to Home.
  // `explored`: the list is for an area panned to with the map, not the rider's own location.
  const [nearbyStatus, setNearbyStatus] = useState<{ status: 'loading' } | { status: 'loaded'; routes: readonly RouteDetail[]; refreshing?: boolean; explored?: boolean } | { status: 'error' }>({ status: 'loading' });
  // Where the rider has panned the home map to explore (null = their own location). Nearby is
  // searched around this point, and each card's stop and departures are for the stop nearest it,
  // so exploring Hicksville shows Hicksville stops, not the rider's own.
  const [searchCenter, setSearchCenter] = useState<Coordinates | null>(null);
  // Where the home map last came to rest. The map is rebuilt when the rider comes back from a
  // route, and reopens here — on the purple dot, if they had panned away — not on their GPS fix.
  const [homeCamera, setHomeCamera] = useState<HomeMapCamera | null>(null);
  // Setting or clearing a mock location jumps the map (and Nearby) to it, like a new GPS fix.
  const mockKey = locationMocked ? `${location.latitude},${location.longitude}` : '';
  const [handledMockKey, setHandledMockKey] = useState(mockKey);
  if (mockKey !== handledMockKey) {
    setHandledMockKey(mockKey);
    setSearchCenter(null);
    // A map rebuilt later (returning from Admin tools) opens on the location, not its old camera.
    setHomeCamera(null);
    setRecenterRequest((count) => count + 1);
  }
  const nearbyPoint = searchCenter ?? location;
  const exploring = searchCenter != null;
  // Where Nearby was last searched; follows nearbyPoint only in steps of NEARBY_RESEARCH_METERS.
  const [nearbySearchPoint, setNearbySearchPoint] = useState(nearbyPoint);
  if (nearbySearchPoint !== nearbyPoint && distanceMeters(
    { lat: nearbySearchPoint.latitude, lon: nearbySearchPoint.longitude },
    { lat: nearbyPoint.latitude, lon: nearbyPoint.longitude },
  ) >= NEARBY_RESEARCH_METERS) {
    setNearbySearchPoint(nearbyPoint);
    // Marked at once, not after the search's debounce, so a moved map shows its cards are being replaced.
    setNearbyStatus((current) => (current.status === 'loaded' ? { ...current, refreshing: true } : { status: 'loading' }));
  }
  // An open route keeps the stops it opened with: live data stays anchored where the rider was,
  // so a new fix (or a "nearer" stop) never swaps the stop or walking path under them.
  const viewingRoute = activeView.name === 'route' || activeView.name === 'departures';
  const [routeAnchor, setRouteAnchor] = useState<Coordinates | null>(null);
  if (viewingRoute && !routeAnchor) setRouteAnchor(nearbyPoint);
  if (!viewingRoute && routeAnchor) setRouteAnchor(null);
  const livePoint = viewingRoute && routeAnchor ? routeAnchor : nearbyPoint;
  // On launch, the last nearby list shows at once (marked as updating) while the fresh search,
  // possibly against a cold backend, runs.
  useEffect(() => {
    void readCache<DiscoveredRoute[]>(NEARBY_CACHE_KEY, NEARBY_CACHE_MAX_AGE_MS).then((cached) => {
      if (!cached?.length) return;
      setNearbyStatus((current) => (current.status === 'loading' ? { status: 'loaded', routes: cached.map(discoveredRouteToRouteDetail), refreshing: true } : current));
    });
  }, []);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const discovered = await fetchNearbyTransit(nearbySearchPoint);
        if (cancelled) return;
        setNearbyStatus({ status: 'loaded', routes: discovered.map(discoveredRouteToRouteDetail), explored: exploring });
        // The rider's own surroundings (not an area explored with the map) open instantly next time.
        if (!exploring) void writeCache(NEARBY_CACHE_KEY, discovered);
      } catch {
        if (!cancelled) setNearbyStatus((current) => (current.status === 'loaded' ? { ...current, refreshing: false } : { status: 'error' }));
      }
    };
    // Debounced so a burst of map gestures or GPS updates triggers one search.
    const timer = setTimeout(load, NEARBY_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on the coordinate primitives, not the point object (a new reference every GPS update)
  }, [nearbySearchPoint.latitude, nearbySearchPoint.longitude]);
  // Every discovered route, regardless of pin state — used for resolving ids (findRoute) so a
  // pinned route's own detail page keeps working.
  const allDiscoveredRoutes = useMemo(
    () => (nearbyStatus.status === 'loaded' ? nearbyStatus.routes : []),
    [nearbyStatus],
  );
  // What actually shows in the Nearby section: the same discovered routes, minus any that are
  // the exact same real line as one that's currently pinned (so it isn't shown twice) — a
  // pure filter over `allDiscoveredRoutes`, re-evaluated on save/unsave without a network call —
  // in the rider's agency order unless they chose closest first (as the search answers).
  const nearbyRoutes = useMemo(() => {
    const savedRoutes = savedRouteIds.map((id) => routes.find((route) => route.id === id) ?? accountRouteDetails.get(id)).filter((route): route is RouteDetail => route != null);
    const unsaved = filterOutPinnedDuplicates(allDiscoveredRoutes, savedRoutes);
    return nearbyOrder.ranked ? rankByAgency(unsaved, nearbyOrder.agencyOrder) : unsaved;
  }, [accountRouteDetails, allDiscoveredRoutes, nearbyOrder, savedRouteIds]);
  // Saved lines found by the nearby search (or with no live source to place them) lead Nearby.
  const savedNearbyRouteIds = useMemo(() => {
    const discovered = new Set(allDiscoveredRoutes.map((route) => (route.liveSource ? `${route.liveSource.agencyId}:${route.liveSource.routeId}` : route.id)));
    return new Set(savedRouteIds.filter((id) => {
      const route = routes.find((candidate) => candidate.id === id) ?? accountRouteDetails.get(id);
      return !route?.liveSource || discovered.has(`${route.liveSource.agencyId}:${route.liveSource.routeId}`);
    }));
  }, [accountRouteDetails, allDiscoveredRoutes, savedRouteIds]);

  // The home map's line layers: what's switched on (kept on this device) and the lines it draws.
  const [lineChoice, setLineChoice] = useState<LineLayerChoice>(EMPTY_LINE_LAYERS);
  const [mapLines, setMapLines] = useState<readonly MapLine[]>([]);
  const [layersOpen, setLayersOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void readLineLayerChoice().then((choice) => {
      if (!cancelled) setLineChoice((current) => (current === EMPTY_LINE_LAYERS ? choice : current));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const show = (lines: MapLine[]) => {
      if (!cancelled) setMapLines(lines);
    };
    void loadMapLines(lineChoice, show).then(show);
    return () => {
      cancelled = true;
    };
  }, [lineChoice]);
  const changeLineChoice = useCallback((choice: LineLayerChoice) => {
    setLineChoice(choice);
    void writeLineLayerChoice(choice);
  }, []);
  // Lines offered one by one: saved lines first, then nearby ones, each once.
  const layerCandidates = useMemo(() => {
    const savedRoutes = savedRouteIds.map((id) => routes.find((route) => route.id === id) ?? accountRouteDetails.get(id)).filter((route): route is RouteDetail => route != null);
    const seen = new Set<string>();
    return [...savedRoutes, ...nearbyRoutes].flatMap((route): (LineLayerRoute & { agency: string })[] => {
      if (!route.liveSource) return [];
      const candidate = { agencyId: route.liveSource.agencyId, routeId: route.liveSource.routeId, shortName: route.shortName, color: route.color, agency: route.agency };
      const key = lineLayerRouteKey(candidate);
      if (seen.has(key)) return [];
      seen.add(key);
      return [candidate];
    });
  }, [accountRouteDetails, nearbyRoutes, savedRouteIds]);

  // Resolves either kind of id a card/pin/favorite can hold: the demo catalog's own (routeById)
  // or a dynamically-discovered one — so opening, pinning, or favoriting works the same way
  // regardless of where a route came from. Deliberately searches `allDiscoveredRoutes`, not
  // the pin-filtered `nearbyRoutes` — a just-pinned route must stay resolvable by id even
  // though it's no longer shown in the Nearby section itself.
  const findRoute = useCallback(
    (routeId: string): RouteDetail | undefined => routes.find((route) => route.id === routeId)
      ?? allDiscoveredRoutes.find((route) => route.id === routeId)
      // A saved line far from here still opens, from what was saved with it.
      ?? accountRouteDetails.get(routeId),
    [accountRouteDetails, allDiscoveredRoutes],
  );

  // The id a route is saved under: its real line ("lirr:10"), whichever stop or card it was
  // opened from; a demo route without live data keeps its own.
  const savedIdFor = (route: RouteDetail) => (route.liveSource ? `${route.liveSource.agencyId}:${route.liveSource.routeId}` : route.id);
  // A line's star and its alerts are separate: each can be on without the other. Both live on the
  // line's one record, which goes away once neither is on.
  const toggleSavedRoute = useCallback((route: RouteDetail) => {
    if (uid && !isCurrentAccount()) return;
    const id = route.liveSource ? `${route.liveSource.agencyId}:${route.liveSource.routeId}` : route.id;
    // A starred line's service alerts are on, at all times until the bell changes them.
    const saved = route.liveSource && uid ? savedRouteFrom(route, 'all') : null;
    if (!saved || !uid) {
      setLocalSavedRouteIds((current) => toggleItem(current, id));
      return;
    }
    const key = `${uid}:route:${id}`;
    const existing = accountRoutes.find((entry) => entry.id === id);
    const intent = { value: !(pendingStars.current.get(key)?.value ?? existing?.favorite ?? false) };
    pendingStars.current.set(key, intent);
    // Starring keeps alerts the rider already set with the bell, else turns them on; unstarring stops them.
    void writeAccount(`route:${id}`, (owner) => intent.value
      ? existing && existing.alerts !== 'off' ? setRouteFavorite(owner, id, true) : saveRoute(owner, { ...saved, ...existing, alerts: 'all', favorite: true })
      : removeSavedRoute(owner, id), { serialize: false }).then(
      () => {
        if (pendingStars.current.get(key) === intent) pendingStars.current.delete(key);
        // Pushes need the phone's permission, asked the first time.
        if (intent.value) {
          void registerForRouteAlerts(uid).catch(() => false).then((registered) => {
            if (!registered && isCurrentAccount()) feedback('Saved. Turn on notifications for Pathly in Settings to get this line’s alerts.');
          });
        }
      },
      (error) => { if (pendingStars.current.get(key) !== intent) return; pendingStars.current.delete(key); if (!(error instanceof AccountWriteCancelled)) feedback('Favorite could not be updated. Check your connection and try again.'); },
    );
  }, [accountRoutes, feedback, isCurrentAccount, uid, writeAccount]);
  const chooseRouteAlerts = useCallback(async (setting: RouteAlertSetting, hours?: AlertHours) => {
    const prompt = alertsPrompt;
    if (!prompt || !uid || !isCurrentAccount()) throw new AccountWriteCancelled();
    if (setting === prompt.setting && setting !== 'custom') {
      setAlertsPrompt((current) => current === prompt ? null : current);
      return;
    }
    const existing = accountRoutes.find((entry) => entry.id === prompt.id);
    const intent = (alertIntents.current.get(prompt.id) ?? 0) + 1;
    alertIntents.current.set(prompt.id, intent);
    await writeAccount(`route:${prompt.id}`, async (owner) => {
      if (existing) {
        if (setting === 'off' && !existing.favorite) await removeSavedRoute(owner, prompt.id);
        else await setRouteAlerts(owner, prompt.id, setting, hours);
      } else {
        const record = savedRouteFrom(prompt.route, setting, false);
        if (!record) throw new Error('This line cannot be saved');
        await saveRoute(owner, { ...record, ...(setting === 'custom' && hours ? { alertHours: hours } : {}) });
      }
    });
    setAlertsPrompt((current) => current === prompt ? null : current);
    if (!isCurrentAccount() || setting === 'off' || alertIntents.current.get(prompt.id) !== intent) return;
    void registerForRouteAlerts(uid).catch(() => false).then((registered) => {
      if (isCurrentAccount() && alertIntents.current.get(prompt.id) === intent && !registered) feedback('Alert preference saved. Push notifications are not ready on this device. Check notification permissions.');
    });
  }, [accountRoutes, alertsPrompt, feedback, isCurrentAccount, uid, writeAccount]);
  // Route view's bell: the line's alert setting, to change, starred or not.
  const routeAlertsFor = (route: RouteDetail) => {
    if (!route.liveSource || !uid) return undefined;
    const id = savedIdFor(route);
    const saved = accountRoutes.find((entry) => entry.id === id);
    const setting = saved?.alerts ?? 'off';
    return {
      on: setting !== 'off',
      onOpen: () => setAlertsPrompt({ id, route, setting, hours: saved?.alertHours }),
    };
  };

  const openRoute = useCallback((routeId: string, directionIndex: number) => {
    const route = findRoute(routeId);
    if (route) setActiveView({ name: 'route', routeId, route, directionIndex });
  }, [findRoute]);

  // A line picked in search: the whole line, Back returns to the search. A line already nearby or
  // saved opens at once; another opens its page while its stops nearest the rider are looked up.
  const openSearchedLine = useCallback((line: IndexedLine) => {
    prefetchRouteGeometry(line);
    const whole = (route: RouteDetail): ActiveView => ({ name: 'route', routeId: route.id, route, wholeRoute: true, previous: { name: 'search' } });
    const known = findRoute(`${line.agencyId}:${line.routeId}`);
    if (known?.liveSource) {
      setActiveView(whole(known));
      return;
    }
    const opening: ActiveView = { name: 'lineOpening', line, failed: false };
    setActiveView(opening);
    // Exploring with the purple dot: the line's stops nearest it, not the rider's own.
    describeTransitLine(line.agencyId, line.routeId, searchCenter ?? riderLocation(location, locationStatus) ?? SERVICE_AREA_FALLBACK).then(
      (described) => setActiveView((current) => (current === opening ? whole(discoveredRouteToRouteDetail(described)) : current)),
      () => setActiveView((current) => (current === opening ? { ...opening, failed: true } : current)),
    );
  }, [findRoute, location, locationStatus, searchCenter]);
  // A transfer badge: that line, at the stop it was tapped on. Opens once its stops are known;
  // ignored if the rider has left this page meanwhile.
  const openTransfer = useCallback((from: Extract<ActiveView, { name: 'route' }>, transfer: LineTransfer, stop: TappedStop) => {
    prefetchRouteGeometry(transfer);
    void fetchRouteAtStop(transfer.agencyId, transfer.routeId, { latitude: stop.lat, longitude: stop.lon }).then(
      (route) => setActiveView((current) => (current === from ? { name: 'route', routeId: route.id, route, previous: from } : current)),
      () => undefined,
    );
  }, []);

  // A stop of the open line (on its map, or a row of the whole line): the line at that stop, in
  // the direction it was tapped in.
  const openStop = useCallback((from: Extract<ActiveView, { name: 'route' }>, stop: TappedStop) => {
    const source = from.route.liveSource;
    if (!source) return;
    // Each copy of a line orders its two directions its own way, so the direction carries over by its GTFS id.
    const tappedDirection1 = stop.directionIndex === source.direction1Index;
    void fetchRouteAtStop(source.agencyId, source.routeId, { latitude: stop.lat, longitude: stop.lon }).then(
      (route) => {
        const direction1Index = route.liveSource?.direction1Index ?? source.direction1Index;
        const directionIndex = tappedDirection1 ? direction1Index : 1 - direction1Index;
        setActiveView((current) => (current === from ? { name: 'route', routeId: route.id, route, directionIndex, previous: from } : current));
      },
      () => undefined,
    );
  }, []);

  // A station or bus stop tapped on the home map: its name pill, then the lines there, then one
  // line's route view at that stop (Back returns home).
  const [mapStop, setMapStop] = useState<MapStop | null>(null);
  const [stopRoutesFor, setStopRoutesFor] = useState<MapStop | null>(null);
  const openRouteAtMapStop = useCallback((discovered: DiscoveredRoute, stop: MapStop) => {
    const route = routeDetailAt(discovered, stop.coordinate);
    setStopRoutesFor(null);
    setMapStop(null);
    // Back goes to the page whose map it was tapped on.
    setActiveView((current) => ({ name: 'route', routeId: route.id, route, ...(current && current.name !== 'home' ? { previous: current } : {}) }));
  }, []);

  const thumb = useThumbSide();
  const mapHeight = mapPageMapHeight(height);
  // The transit menu scrolls over the map in one page scroll; the location button rides up with it.
  const [homeScrollY] = useState(() => new Animated.Value(0));
  // How far the map's center sits from where it does with the sheet at rest: half of what the
  // sheet uncovers (dragged lower) or covers (opened), as far as the map's padding follows it.
  const sheetCoverLimit = Math.max(1, mapHeight + SHEET_LOWER_DROP - homeHeaderInset - MIN_VISIBLE_MAP);
  const searchCenterShift = useMemo(() => homeScrollY.interpolate({
    inputRange: [0, sheetCoverLimit],
    outputRange: [SHEET_LOWER_DROP / 2, (SHEET_LOWER_DROP - sheetCoverLimit) / 2],
    extrapolate: 'clamp',
  }), [homeScrollY, sheetCoverLimit]);
  // The line layers button stays put on the map, under the search bar, and the transit menu slides
  // over it as it scrolls up. The button stays aligned with the top of the row as the card fills it.
  const [underSearchTop, setUnderSearchTop] = useState<number | null>(null);
  const layersButtonTop = statusBarInset + (underSearchTop ?? 74);

  const showHome = useCallback(() => setActiveView({ name: 'home' }), []);
  const showSearch = useCallback(() => {
    setSelectedTrip(null);
    setActiveView({ name: 'search' });
  }, []);
  const showRouteResults = useCallback((place: SearchPlace) => {
    setSelectedTrip(null);
    setActiveView({ name: 'results', criteria: initialResultsCriteria(place.title, place, travelPreferencesRef.current, stepFreeRef.current), returnTo: 'search' });
  }, []);
  const showFavorites = useCallback(() => {
    setHomeTab('favorites');
    setActiveView({ name: 'home' });
  }, []);
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToSavedLocations(uid, MAX_SAVED_LOCATIONS, (locations) => setSavedPlaceState({ uid, locations }));
  }, [uid]);
  const [guestSavePrompt, setGuestSavePrompt] = useState(false);
  const isPlaceSaved = useCallback((place: SearchPlace) => findSavedLocation(savedLocations, place) != null, [savedLocations]);
  const toggleSavedPlace = useCallback((place: SearchPlace) => {
    if (uid && !isCurrentAccount()) return;
    if (!uid) {
      setGuestSavePrompt(true);
      return;
    }
    const saved = findSavedLocation(savedLocations, place);
    const key = `${uid}:place:${place.id}`;
    const intent = { value: !(pendingStars.current.get(key)?.value ?? Boolean(saved)) };
    pendingStars.current.set(key, intent);
    void writeAccount(`place:${place.id}`, (owner) => intent.value ? saveLocation(owner, place, 'Destination') : removeSavedLocation(owner, saved?.address.placeId ?? place.id), { serialize: false }).then(
      () => { if (pendingStars.current.get(key) === intent) pendingStars.current.delete(key); },
      (error) => { if (pendingStars.current.get(key) !== intent) return; pendingStars.current.delete(key); if (!(error instanceof AccountWriteCancelled)) feedback('Favorite could not be updated. Check your connection and try again.'); },
    );
  }, [feedback, isCurrentAccount, savedLocations, uid, writeAccount]);
  const openSavedLocation = useCallback((location: SavedLocation) => {
    const place = locationToPlace(location.address);
    setSelectedTrip(null);
    setActiveView({ name: 'results', criteria: initialResultsCriteria(place.title, place, travelPreferencesRef.current, stepFreeRef.current), returnTo: 'favorites' });
  }, []);
  // Adding a saved place: search for it, then name it (or save it straight away as Home or Work).
  const [saveRequest, setSaveRequest] = useState<SavePlaceRequest | null>(null);
  const [saveRequestOwner, setSaveRequestOwner] = useState(uid);
  if (saveRequestOwner !== uid) {
    setSaveRequestOwner(uid);
    if (saveRequest) setSaveRequest(null);
    if (alertsPrompt) setAlertsPrompt(null);
  }
  const addSavedPlace = useCallback((returnTo: SavedPlacePick['returnTo'], label?: SavedPlacePick['label']) => {
    setActiveView({ name: 'search', pickSavedPlace: { label, returnTo } });
  }, []);
  const leaveSavedPlacePick = useCallback((returnTo: SavedPlacePick['returnTo']) => {
    if (returnTo === 'favorites') showFavorites();
    else if (returnTo === 'home') setActiveView({ name: 'home' });
    else if (returnTo === 'settings') setActiveView({ name: 'profile', route: 'places' });
    else setActiveView({ name: 'search' });
  }, [showFavorites]);
  const saveNamedPlace = useCallback((place: SearchPlace, label: string, style?: SavedPlaceStyle, replacing?: string) => writeAccount(`place:${replacing ?? place.id}`,
    (owner) => saveLabeledLocation(owner, place, label, savedLocations, style, replacing)), [savedLocations, writeAccount]);
  const editSavedPlace = useCallback((location: SavedLocation) => {
    const { address } = location;
    setSaveRequest({ place: locationToPlace(address), label: savedPlaceName(address), style: { icon: address.icon, color: address.color, group: address.group }, editing: true });
  }, []);
  const savePlaceGroups = useMemo(() => savedPlaceGroups(savedLocations), [savedLocations]);
  const savePlaceSheet = (
    <SavePlaceSheet
      groups={savePlaceGroups}
      onCancel={() => setSaveRequest(null)}
      onChangeAddress={(draft) => {
        setSaveRequest(null);
        setActiveView({ name: 'search', pickSavedPlace: { returnTo: 'settings', replacing: draft } });
      }}
      onRemove={async () => {
        // A place whose address was being changed is still saved under its old one.
        const request = saveRequest;
        if (!request) return;
        await writeAccount(`place:${request.replacing ?? request.place.id}`, (owner) => removeSavedLocation(owner, request.replacing ?? request.place.id));
        setSaveRequest((current) => current === request ? null : current);
      }}
      onSave={async (label, style) => {
        const request = saveRequest;
        if (!request) return;
        await saveNamedPlace(request.place, label, style, request.replacing);
        setSaveRequest((current) => current === request ? null : current);
      }}
      request={saveRequest}
    />
  );
  // A saved place's marker opens its details first (with every place stacked under it); Go plans the trip.
  const [mapPlaces, setMapPlaces] = useState<readonly SavedLocation[]>([]);
  const openSavedLocationFromMap = useCallback((location: SavedLocation, stack: readonly SavedLocation[]) => {
    setMapPlaces(stack.length > 0 ? stack : [location]);
  }, []);
  const goToSavedPlaceFromMap = useCallback((location: SavedLocation) => {
    setMapPlaces([]);
    const place = locationToPlace(location.address);
    setSelectedTrip(null);
    setActiveView({ name: 'results', criteria: initialResultsCriteria(place.title, place, travelPreferencesRef.current, stepFreeRef.current), returnTo: 'home' });
  }, []);
  const showPlannedTrip = useCallback((itinerary: Itinerary, resumeRequest: ResumePlanRequest) => {
    setSelectedTrip({ itinerary, resumeRequest });
  }, []);
  // Back to the results list, also when it was opened from a saved place (Favorites comes after it).
  const closePlannedTrip = useCallback(() => setSelectedTrip(null), []);
  const closeResults = useCallback(() => {
    if (activeView.name === 'results' && activeView.returnTo === 'favorites') {
      showFavorites();
      return;
    }
    if (activeView.name === 'results' && activeView.returnTo === 'home') {
      showHome();
      return;
    }
    showSearch();
  }, [activeView, showFavorites, showHome, showSearch]);
  // The trip that started itself because the rider was already taking it, for its notice.
  const [autoStartedTripId, setAutoStartedTripId] = useState<string | null>(null);
  const startPlannedTrip = useCallback(async (itinerary: Itinerary, automatic = false) => {
    if (activeView.name !== 'results' || !selectedTrip) {
      if (!automatic) setTripStartFailed(true);
      return;
    }
    const { resumeRequest } = selectedTrip;
    setAutoStartedTripId(automatic ? itinerary.id : null);
    const result = await startActiveTrip({ itinerary, origin: resumeRequest.origin, destination: resumeRequest.destination, resumeRequest });
    if (result === 'started') {
      setSelectedTrip(null);
      // GO keeps the rider on Trip Details: the same page, now following the trip.
      setActiveView({ name: 'activeTrip' });
    } else if (result !== 'replacement-required') {
      setTripStartFailed(true);
    }
  }, [activeView, selectedTrip, startActiveTrip]);
  // GO from Route View's guided ride: the same trip engine as a planned trip, from the walk's start
  // (or the boarding stop) to the stop the rider picked, followed on the ride's own page. A new stop
  // or departure for the ride already under way swaps it without asking.
  const activeItineraryId = trip.active?.itinerary.id;
  const startRide = useCallback(async (itinerary: Itinerary, request: RideGuideRequest) => {
    const ride = itinerary.steps.find((step) => step.kind === 'transit');
    if (!ride || ride.kind !== 'transit') {
      setTripStartFailed(true);
      return;
    }
    const walk = itinerary.steps[0]?.kind === 'walk' ? itinerary.steps[0] : null;
    const savedAt = Date.now();
    const origin: TripEndpointReference = { kind: 'coordinate', label: walk ? CURRENT_LOCATION_LABEL : ride.from.name, point: walk?.path[0] ?? ride.from.location, savedAt };
    const destination: TripEndpointReference = { kind: 'coordinate', label: ride.to.name, point: ride.to.location, savedAt };
    const modes: TripMode[] = ride.mode === 'subway' || ride.mode === 'bus' || ride.mode === 'rail' ? [ride.mode] : ['subway', 'bus', 'rail'];
    const resumeRequest: ResumePlanRequest = { origin, destination, time: { mode: 'depart', at: itinerary.departureTime }, preference: 'fastest', modes };
    setRideRequest(request);
    void writeCache(RIDE_GUIDE_CACHE_KEY, request);
    const result = await startActiveTrip({ itinerary, origin, destination, resumeRequest, resumeSource: 'ride-guide' });
    if (result === 'replacement-required' && (approvedRide === request || (activeItineraryId && isRideGuideTrip(request, activeItineraryId)))) {
      if (!await confirmReplacement()) setTripStartFailed(true);
    } else if (result !== 'started' && result !== 'replacement-required') setTripStartFailed(true);
    if (approvedRide === request) setApprovedRide(null);
  }, [activeItineraryId, approvedRide, confirmReplacement, startActiveTrip]);

  // Real GPS and admin checkpoints share this one evidence path. The engine itself rejects stale,
  // inaccurate, ambiguous, and backward movement and completes the session idempotently.
  const activeSessionId = trip.active?.sessionId;
  const activeDestinationLabel = trip.active?.destination.label;
  const fixLatitude = navigationFix?.point.lat;
  const fixLongitude = navigationFix?.point.lng;
  const fixCapturedAt = navigationFix?.capturedAt;
  const fixAccuracy = navigationFix?.accuracyMeters;
  const fixSource = navigationFix?.source;
  const mockFixKey = fixSource === 'mock' && mockLocation
    ? `${mockLocation.label}:${mockLocation.latitude}:${mockLocation.longitude}:${mockLocation.capturedAt ?? ''}`
    : '';
  useEffect(() => {
    if (!navigationFix || !activeSessionId) return;
    const key = `${activeSessionId}:${fixSource}:${fixCapturedAt}:${fixLatitude}:${fixLongitude}:${fixAccuracy ?? ''}:${mockFixKey}`;
    if (processedFixRef.current === key) return;
    processedFixRef.current = key;
    const destination = activeDestinationLabel ?? 'your destination';
    void advanceTrip(navigationFix).then((result) => {
      if (result?.locationState === 'current') setFollowEvidence({ sessionId: activeSessionId, fix: navigationFix });
      if (!result?.arrived) return;
      setArrivedDestination(destination);
      setActiveView({ name: 'home' });
    });
  }, [activeDestinationLabel, activeSessionId, advanceTrip, fixAccuracy, fixCapturedAt, fixLatitude, fixLongitude, fixSource, mockFixKey, navigationFix]);

  const closeCurrentView = useCallback(() => {
    if (activeView.name === 'search' && activeView.pickOnMap) {
      setActiveView({ ...activeView, pickOnMap: false });
      return;
    }

    if (activeView.name === 'admin') {
      setActiveView({ name: 'profile' });
      return;
    }
    if (activeView.name === 'search' && activeView.pickMockLocation) {
      setActiveView({ name: 'admin' });
      return;
    }
    if (activeView.name === 'search' && activeView.pickSavedPlace) {
      leaveSavedPlacePick(activeView.pickSavedPlace.returnTo);
      return;
    }

    if (activeView.name === 'results') {
      if (selectedTrip) {
        closePlannedTrip();
        return;
      }
      closeResults();
      return;
    }

    if (activeView.name === 'search' && activeView.editing) {
      setActiveView(activeView.editing.results);
      return;
    }

    if (activeView.name === 'departures') {
      const { directionIndex, previous, route, routeId, wholeRoute } = activeView;
      setActiveView({ name: 'route', routeId, route, directionIndex, previous, wholeRoute });
      return;
    }

    if (activeView.name === 'route' && activeView.previous) {
      setActiveView(activeView.previous);
      return;
    }

    if (activeView.name === 'rideGuide') {
      setActiveView(activeView.previous);
      return;
    }

    if (activeView.name === 'lineOpening') {
      showSearch();
      return;
    }

    showHome();
  }, [activeView, closePlannedTrip, closeResults, leaveSavedPlacePick, selectedTrip, showHome, showSearch]);

  useEffect(() => {
    // Settings steps back through its own pages (see ProfileView).
    if (activeView.name === 'home' || activeView.name === 'profile' || Platform.OS === 'web') {
      return undefined;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeCurrentView();
      return true;
    });
    return () => subscription.remove();
  }, [activeView.name, closeCurrentView]);

  const transitionKey = activeView.name === 'route' || activeView.name === 'departures'
    ? `${activeView.name}-${activeView.routeId}`
    // The same page as the route it becomes.
    : activeView.name === 'lineOpening' ? `route-${activeView.line.agencyId}:${activeView.line.routeId}` : activeView.name;
  // The open route keeps receiving live data even after it drops out of the nearby list.
  const openedRoute = activeView.name === 'route' || activeView.name === 'departures' ? activeView.route : null;
  const liveRoutes = openedRoute && !allDiscoveredRoutes.some((route) => route.id === openedRoute.id)
    ? [...allDiscoveredRoutes, openedRoute]
    : allDiscoveredRoutes;
  const activeLiveRouteIds = activeView.name === 'home' ? visibleRouteIds : openedRoute ? [openedRoute.id] : [];
  const layersOn = lineChoice.groups.length > 0 || lineChoice.routes.length > 0;
  const mapExtras = useMemo((): MapExtras => ({
    lines: mapLines,
    layersOn,
    openLayers: () => setLayersOpen(true),
    openStop: setStopRoutesFor,
    openSavedPlace: openSavedLocationFromMap,
  }), [layersOn, mapLines, openSavedLocationFromMap]);
  const screen = (node: ReactNode) => (
    <TransitLiveProvider activeRouteIds={activeLiveRouteIds} extraRoutes={liveRoutes} key={user?.uid ?? 'signed-out'} location={livePoint}>
      <SavedPlacesProvider locations={savedLocations}>
      <MapExtrasProvider value={mapExtras}>
      <ScreenTransition depth={activeView.name === 'home' ? 0 : activeView.name === 'search' ? 1 : 2} group="home" key={transitionKey}>{node}</ScreenTransition>
      </MapExtrasProvider>
      </SavedPlacesProvider>
      <LineLayersSheet choice={lineChoice} lines={layerCandidates} onChange={changeLineChoice} onClose={() => setLayersOpen(false)} visible={layersOpen} />
      <StopRoutesSheet onClose={() => setStopRoutesFor(null)} onOpenRoute={openRouteAtMapStop} stop={stopRoutesFor} />
      <SavedPlaceDetailsSheet
        onClose={() => setMapPlaces([])}
        onEdit={uid ? (place) => {
          setMapPlaces([]);
          editSavedPlace(place);
        } : undefined}
        onGo={goToSavedPlaceFromMap}
        places={mapPlaces}
      />
      {savePlaceSheet}
      <Toast message={actionFeedback?.uid === uid ? actionFeedback : null} onHidden={() => setActionFeedback(null)} />
      <ConfirmDialog
        body="Your guest session ends and you can sign in or sign up."
        confirmLabel="Create account"
        onCancel={() => setGuestSavePrompt(false)}
        onConfirm={() => {
          setGuestSavePrompt(false);
          if (user) void discardAccount(user);
        }}
        testID="guest-save-dialog"
        title="Favorites need an account"
        visible={guestSavePrompt}
      />
      <RouteAlertsPrompt onClose={() => setAlertsPrompt(null)} onDone={chooseRouteAlerts} request={alertsPrompt} />
    </TransitLiveProvider>
  );

  // Starting a trip (a planned one, or Route View's GO) over an active one asks first; a failed start says so.
  // The ride already under way, moved to another stop or departure, is swapped without asking.
  const swappingRide = activeView.name === 'rideGuide' && trip.pendingReplacement !== null && isRideGuideTrip(activeView.request, trip.pendingReplacement.itinerary.id)
    && (approvedRide === activeView.request || (activeItineraryId !== undefined && isRideGuideTrip(activeView.request, activeItineraryId)));
  const tripStartDialogs = (
    <>
      <ConfirmDialog
        body="Your current trip will end, then this exact departure will start."
        confirmLabel="Replace trip"
        destructive={true}
        onCancel={cancelReplacement}
        onConfirm={() => {
          void confirmReplacement().then((replaced) => {
            if (!replaced) {
              setTripStartFailed(true);
              return;
            }
            setSelectedTrip(null);
            // Route View's ride is followed on its own page; any other trip on Trip Details.
            if (activeView.name !== 'rideGuide') setActiveView({ name: 'activeTrip' });
          });
        }}
        testID="replace-active-trip-confirm"
        title="Replace your active trip?"
        visible={trip.pendingReplacement !== null && !swappingRide}
      />
      <ConfirmDialog
        body="Your active trip could not be saved on this device. Nothing was replaced. Please try again."
        cancelLabel="Close"
        confirmLabel="OK"
        onCancel={() => setTripStartFailed(false)}
        onConfirm={() => setTripStartFailed(false)}
        testID="start-trip-error"
        title="Couldn’t start this trip"
        visible={tripStartFailed}
      />
    </>
  );

  const enrouteLocationState: EnrouteLocationState = locationStatus === 'loading'
    ? 'loading'
    : locationStatus === 'unavailable'
      ? 'unavailable'
      : navigationStale
        ? 'stale'
      : trip.locationState && trip.locationState !== 'current'
        ? trip.locationState
        : 'located';

  // How the trip page follows the trip under way, whichever page (Trip Details or Route View's ride) shows it.
  const hurrySession = useMemo(() => trip.active && activeViewPlan ? { ...trip.active, plan: activeViewPlan } : null, [trip.active, activeViewPlan]);
  // Off in Settings for riders who'd rather not be rushed.
  const hurryUp = useHurryUp(userPreferences.tripGuidance.hurry ? hurrySession : null, navigationFix, enrouteLocationState === 'located');
  const activeTrip = trip.status === 'active' ? trip.active : null;
  const followPoint = activeTrip && followEvidence?.sessionId === activeTrip.sessionId ? followEvidence.fix.point : null;
  const followProgress = useMemo(
    () => (activeTrip ? navigationMapProgress(activeTrip.plan, activeTrip.cursor, followPoint) : null),
    // The point's coordinates, not its object, decide when the progress changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeTrip?.plan, activeTrip?.cursor, followPoint?.lat, followPoint?.lng],
  );
  const firstCheckpoint = activeTrip?.plan.checkpoints[0];
  const liveFollow: LiveTripFollow | null = activeTrip && followProgress ? {
    progress: followProgress,
    followLocation: followPoint,
    userLocation: navigationFix ? navigationFix.point : null,
    userLocationStale: enrouteLocationState !== 'located',
    hurry: hurryUp,
    cursor: activeTrip.cursor,
    refreshTimes: selectedStatus.refresh,
    leavesAt: activeTiming ? leaveBy(activeTiming.projectedItinerary, activeTrip.cursor, firstWalkLeft) : null,
    ride: tripRide,
    startedAutomatically: autoStartedTripId === activeTrip.itinerary.id,
    rideFix: rideFixFrom(navigationFix, enrouteLocationState === 'stale' || enrouteLocationState === 'unavailable' || enrouteLocationState === 'loading'),
    ...(tripLeg ? { currentRoute: tripLeg } : {}),
    ...(isAdmin ? {
      adminPanel: (
        <TripDemoControls
          checkpoints={activeTrip.plan.checkpoints}
          initialIndex={activeTrip.cursor.checkpointOrdinal}
          onCheckpoint={(checkpoint) => setMockLocation({ label: checkpoint.label, latitude: checkpoint.point.lat, longitude: checkpoint.point.lng })}
          onReset={() => {
            void resetTripForAdmin().then((reset) => {
              if (reset && firstCheckpoint) setMockLocation({ label: firstCheckpoint.label, latitude: firstCheckpoint.point.lat, longitude: firstCheckpoint.point.lng });
            });
          }}
        />
      ),
    } : {}),
  } : null;

  // Holds Home back so it can't flash before a trip in progress takes over; looks like the rest of startup.
  if (trip.status === 'hydrating') {
    return <LoadingScreen />;
  }

  if (activeView.name === 'activeTrip') {
    if (activeTrip) {
      return screen(
        <>
          <PlannedTripDetailView
            destination={activeTrip.destination.label}
            isActive={true}
            isFavorite={false}
            itinerary={activeTrip.itinerary}
            timing={activeTiming}
            remainingWalkSeconds={firstWalkLeft}
            onChangeDepartures={(itinerary) => void changeDepartures({ sessionId: activeTrip.sessionId, selectionFingerprint: activeTrip.selection.fingerprint, itinerary })}
            disruption={disruptions.notice}
            onDismissDisruption={disruptions.dismiss}
            live={liveFollow}
            onBack={showHome}
            onEnd={() => {
              void endTrip().then((ended) => {
                if (!ended) return;
                showHome();
              });
            }}
            onStart={() => undefined}
            onToggleFavorite={() => undefined}
            origin={activeTrip.origin.label}
            showFavorite={false}
          />
          {tripStartDialogs}
        </>,
      );
    }
    if (trip.status === 'recovery' && trip.recovery) {
      return screen(
        <EnrouteRecoveryView
          destination={trip.recovery.destination.label}
          loading={trip.retrying}
          onBack={showHome}
          onEnd={() => {
            void endTrip().then((ended) => {
              if (!ended) return;
              showHome();
            });
          }}
          onRetry={() => void retryTrip()}
        />,
      );
    }
  }

  if (activeView.name === 'search' && activeView.pickOnMap) {
    const search = activeView;
    const pick = (place: SearchPlace) => {
      if (search.editing) {
        const { field, results } = search.editing;
        setActiveView({ ...results, mapCamera: null, criteria: { ...results.criteria, [field]: place.title, [field === 'origin' ? 'originPlace' : 'destinationPlace']: place } });
      } else {
        showRouteResults(place);
      }
    };
    return screen(<MapPickerView location={riderLocation(location, locationStatus) ?? location} locationKnown={locationStatus === 'located'} onCancel={closeCurrentView} onPick={pick} />);
  }

  if (activeView.name === 'search' && activeView.pickMockLocation) {
    // Admin: any searchable place becomes the mock location.
    return screen(
      <SearchView
        near={riderLocation(location, locationStatus)}
        onCancel={() => setActiveView({ name: 'admin' })}
        onSelect={(place) => {
          if (place.location) setMockLocation({ label: place.title, latitude: place.location.latitude, longitude: place.location.longitude });
          setActiveView({ name: 'admin' });
        }}
      />
    );
  }

  if (activeView.name === 'search' && activeView.pickSavedPlace) {
    const { label, replacing, returnTo } = activeView.pickSavedPlace;
    return screen(
      // Its own instance: nothing typed or pressed on the search page carries into the pick.
      <SearchView
        key="pick-saved-place"
        near={riderLocation(location, locationStatus)}
        onCancel={() => {
          // Back to the edit sheet as it was left.
          if (replacing) setSaveRequest(replacing);
          leaveSavedPlacePick(returnTo);
        }}
        onSelect={(place) => {
          if (replacing) setSaveRequest({ ...replacing, place, replacing: replacing.replacing ?? replacing.place.id });
          // Home and Work too are confirmed in the sheet (named already), never saved unseen.
          else setSaveRequest(label ? { place, label } : { place });
          leaveSavedPlacePick(returnTo);
        }}
        placeholder={replacing ? `Search for the new address for ${replacing.label?.trim() || replacing.place.title}` : label ? `Search for your ${label.toLowerCase()} address` : 'Search for a place to save'}
      />
    );
  }

  if (activeView.name === 'search') {
    const { editing } = activeView;
    if (editing) {
      // The same search page, changing one endpoint of the open Route Results; every other trip
      // criterion is kept, and cancel returns to it unchanged.
      const { field, results } = editing;
      const current = results.criteria[field];
      // The place goes with its label: what the trip is planned to (or from), and what the star saves.
      const choose = (value: string, place?: SearchPlace) => setActiveView({
        ...results,
        mapCamera: null,
        criteria: { ...results.criteria, [field]: value, [field === 'origin' ? 'originPlace' : 'destinationPlace']: place },
      });
      return screen(
        <SearchView
          near={riderLocation(location, locationStatus)}
          initialQuery={current === CURRENT_LOCATION_LABEL ? '' : current}
          onCancel={() => setActiveView(results)}
          onChooseOnMap={() => setActiveView({ ...activeView, pickOnMap: true })}
          onSelect={(place) => choose(place.title, place)}
          onSelectCurrentLocation={field === 'origin' ? () => choose(CURRENT_LOCATION_LABEL) : undefined}
          savedPlaces={savedLocations}
        />
      );
    }
    return screen(
      <SearchView
        near={riderLocation(location, locationStatus)}
        onAddSavedPlace={uid ? () => addSavedPlace('search') : undefined}
        onCancel={showHome}
        onChooseOnMap={() => setActiveView({ name: 'search', pickOnMap: true })}
        onSelect={showRouteResults}
        onSelectLine={openSearchedLine}
        savedPlaces={savedLocations}
      />
    );
  }

  if (activeView.name === 'lineOpening') {
    const { failed, line } = activeView;
    return screen(<LineOpeningView failed={failed} line={line} onBack={closeCurrentView} onRetry={() => openSearchedLine(line)} />);
  }

  if (activeView.name === 'route') {
    const routeView = activeView;
    const { previous, routeId, wholeRoute } = activeView;
    // Prefer the freshest copy, but keep the opened snapshot if the route has since dropped out
    // of the nearby list (the rider moved), so the page stays open.
    const route = findRoute(routeId) ?? activeView.route;
    return screen(
      <>
      <RouteDetailScreen
        // A ride started here with GO: END on its direction, ending it once the rider confirms.
        activeRide={activeRideRequest?.routeId === routeId ? { directionIndex: activeRideRequest.directionIndex, onEnd: () => setEndingFromRoute(true) } : undefined}
        // The trip under way, as Home shows it.
        tripBanner={hasResumableTrip ? (
          <ResumeTripCard
            destination={trip.active?.destination.label ?? trip.recovery?.destination.label ?? 'destination'}
            instruction={resumeGuidance?.currentAction ?? (trip.status === 'recovery' ? 'Exact route needs recovery' : undefined)}
            onResume={() => setActiveView(tripView)}
          />
        ) : undefined}
        exploreFrom={searchCenter ?? undefined}
        initialDirectionIndex={activeView.directionIndex}
        isFavorite={savedRouteIds.includes(savedIdFor(route))}
        onBack={closeCurrentView}
        onOpenDepartures={(directionIndex) => setActiveView({ name: 'departures', routeId, route, directionIndex, previous, wholeRoute })}
        onOpenStop={(stop) => openStop(routeView, stop)}
        onOpenTransfer={(transfer, stop) => openTransfer(routeView, transfer, stop)}
        onGo={(request) => {
          const view = { name: 'rideGuide' as const, request, previous: { ...routeView, directionIndex: request.directionIndex } };
          // The same ride just reopens its page; any other trip under way is ended only once the rider says so.
          const otherTrip = trip.status === 'recovery' || (trip.status === 'active' && trip.active != null && !isRideGuideTrip(request, trip.active.itinerary.id));
          if (otherTrip) setGoOverTrip(view);
          else setActiveView(view);
        }}
        wholeRoute={wholeRoute}
        onRefreshLocation={() => void refreshLocation()}
        location={location}
        locationFix={rideFixFrom(navigationFix, Boolean(navigationStale))}
        locationKnown={locationStatus === 'located'}
        onToggleFavorite={() => toggleSavedRoute(route)}
        onTripLine={tripLeg?.agencyId === route.liveSource?.agencyId && tripLeg?.routeId === route.liveSource?.routeId}
        tripRide={tripLeg ? tripRide : undefined}
        alerts={routeAlertsFor(route)}
        route={route}
      />
      <ConfirmDialog
        body={`Your trip to ${trip.active?.destination.label ?? trip.recovery?.destination.label ?? 'your destination'} will end, and this ride will start.`}
        confirmLabel="Start new trip"
        destructive={true}
        onCancel={() => setGoOverTrip(null)}
        onConfirm={() => {
          if (!goOverTrip) return;
          setApprovedRide(goOverTrip.request);
          setActiveView(goOverTrip);
          setGoOverTrip(null);
        }}
        testID="go-new-trip-confirm"
        title="Start a new trip?"
        visible={goOverTrip !== null}
      />
      <ConfirmDialog
        body={`Your ride to ${trip.active?.destination.label ?? 'your stop'} will end.`}
        confirmLabel="End trip"
        destructive={true}
        onCancel={() => setEndingFromRoute(false)}
        onConfirm={() => {
          setEndingFromRoute(false);
          void endTrip();
        }}
        testID="route-end-confirm"
        title="End this trip?"
        visible={endingFromRoute}
      />
      </>
    );
  }

  if (activeView.name === 'rideGuide') {
    const { request } = activeView;
    const rideTrip = trip.status === 'active' && trip.active && resumeGuidance && isRideGuideTrip(request, trip.active.itinerary.id)
      ? { itinerary: trip.active.itinerary, guidance: resumeGuidance }
      : null;
    return screen(
      <>
        <RideGuideView
          timing={rideTrip ? activeTiming : null}
          disruption={rideTrip ? disruptions.notice : null}
          onDismissDisruption={disruptions.dismiss}
          follow={rideTrip ? liveFollow : null}
          live={rideTrip}
          // A ride under way goes back Home (its page is reopened from there, or from its route); before it starts, back to the route.
          onBack={rideTrip ? showHome : closeCurrentView}
          onEnd={() => {
            void endTrip().then((ended) => {
              if (ended) closeCurrentView();
            });
          }}
          onStart={(itinerary) => void startRide(itinerary, request)}
          request={request}
          riderLocation={riderLocation(location, locationStatus)}
        />
        {tripStartDialogs}
      </>,
    );
  }

  if (activeView.name === 'departures') {
    const route = findRoute(activeView.routeId) ?? activeView.route;
    return screen(<DeparturesScreen directionIndex={activeView.directionIndex} onBack={closeCurrentView} route={route} />);
  }

  if (activeView.name === 'results') {
    return screen(
      <>
        <RouteResultsView
          criteria={activeView.criteria}
          isDestinationSaved={isPlaceSaved(destinationPlaceOf(activeView.criteria))}
          locationPending={locationStatus === 'loading'}
          mapCamera={activeView.mapCamera}
          onBack={closeResults}
          onChangeCriteria={(criteria) => setActiveView({ ...activeView, criteria, mapCamera: null })}
          onChangeTripTime={(choice) => {
            setTripTime(choice);
            if (activeView.mapCamera) setActiveView({ ...activeView, mapCamera: null });
          }}
          onCloseTrip={closePlannedTrip}
          onEditEndpoint={(field, mapCamera) => setActiveView({ name: 'search', editing: { field, results: { ...activeView, mapCamera } } })}
          onOpenTrip={showPlannedTrip}
          onStartTrip={(itinerary) => void startPlannedTrip(itinerary)}
          // Only real GPS counts as being on the way; another trip under way still asks first.
          followFix={rideFixFrom(navigationFix, Boolean(navigationStale))}
          onAutoStartTrip={(itinerary) => void startPlannedTrip(itinerary, true)}
          onToggleSaveDestination={() => toggleSavedPlace(destinationPlaceOf(activeView.criteria))}
          riderLocation={riderLocation(location, locationStatus)}
          selectedItinerary={selectedTrip?.itinerary ?? null}
          tripTime={tripTime}
        />
        {tripStartDialogs}
      </>
    );
  }

  if (activeView.name === 'profile') {
    return screen(
      <ProfileView
        initialRoute={activeView.route}
        onBack={showHome}
        onOpenAdminTools={isAdmin ? () => setActiveView({ name: 'admin' }) : undefined}
        savedPlaces={uid ? { locations: savedLocations, onAdd: (label) => addSavedPlace('settings', label), onEdit: editSavedPlace } : undefined}
      />,
    );
  }

  if (activeView.name === 'admin') {
    return screen(
      <AdminToolsView
        onBack={() => setActiveView({ name: 'profile' })}
        onPickMockLocation={() => setActiveView({ name: 'search', pickMockLocation: true })}
        onPreviewPopup={(popup) => {
          setPopupPreview(popup);
          showHome();
        }}
      />,
    );
  }

  // Inside the sheet's scroller, so the browser moves them with the sheet, as on Route View.
  const homeMapButtons = (
    <View pointerEvents="box-none" style={[styles.locationButton, thumb.anchor(16), { bottom: 14 + thumb.mapBottomClearance }]}>
          <CurrentLocationButton
            loading={locationStatus === 'loading'}
            onPress={() => {
              setIsLocationCentered(true);
              setSearchCenter(null);
              // Recenter on the last known location now, then again on the fresh fix.
              setRecenterRequest((count) => count + 1);
              void refreshLocation().then(() => setRecenterRequest((count) => count + 1));
            }}
            selected={isLocationCentered}
          />
          <MapCompassButton />
    </View>
  );

  const homeMap = (
      <>
        {/* The map stays fixed while the sheet scrolls over it, filling the window TransitSheet gives it, which reaches below the resting sheet for a sheet dragged lower.
            The map's credit must stay visible: on phones the bottom padding lifts it above the resting sheet; on web TransitSheet ends the map's window at the sheet's edge. */}
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} testID="home-map-viewport">
        <HomeMap
          initialCamera={homeCamera}
          lines={mapLines}
          location={location}
          onCameraChange={setHomeCamera}
          onLongPress={isAdmin ? setPendingMockPoint : undefined}
          onPress={overlays.tapCoords || mapStop ? (point) => {
            // A tap off the stop puts its pill away.
            setMapStop(null);
            if (overlays.tapCoords) setTappedPoint(point);
          } : undefined}
          onOpenStop={setStopRoutesFor}
          onStopPress={setMapStop}
          selectedStop={mapStop}
          onUserMoveEnd={setSearchCenter}
          onUserPan={() => {
            setIsLocationCentered(false);
            setRiderMovedMap(true);
          }}
          onSavedLocationPress={openSavedLocationFromMap}
          // The sheet's own cover is added as it moves (TransitSheet, mapSheetInset.ts).
          padding={{ top: homeHeaderInset }}
          recenterRequest={recenterRequest}
          savedLocations={savedLocations}
          locating={locationStatus === 'loading'}
          locationKnown={locationStatus === 'located'}
          simulatedLocation={locationMocked}
        />
        </View>
        <MapControlButton
          accessibilityLabel="Map routes"
          icon="modes"
          onPress={() => setLayersOpen(true)}
          selected={layersOn}
          style={[styles.layersButton, { top: layersButtonTop }, thumb.anchor(20)]}
          testID="line-layers-button"
        />
        {searchCenter ? (
          // Fixed at the center of the visible map (below the header, above the resting sheet):
          // the point Nearby is currently searching around.
          // It moves with the sheet, as the map's center does (mapSheetInset.ts).
          <Animated.View
            accessibilityLabel="Searching nearby transit around the map center"
            pointerEvents="none"
            style={[styles.searchCenter, { top: (homeHeaderInset + mapHeight) / 2 - SEARCH_CENTER_SIZE / 2, transform: [{ translateY: searchCenterShift }] }]}
            testID="search-center"
          />
        ) : null}
      </>
  );

  return screen(
    <View style={styles.viewport}>
      <ThemedStatusBar />
      <View style={styles.screen}>
        {showLocationNotice ? (
          <View pointerEvents="none" style={[styles.locationStatusPill, { top: homeHeaderInset }]}>
            <View style={styles.locationStatusBadge}>
              {locationStatus === 'loading' ? <ActivityIndicator color="#FFFFFF" size="small" /> : null}
              <Text style={styles.locationStatusText}>
                {locationStatus === 'loading' ? 'Finding your location…' : 'Location unavailable — showing Stony Brook'}
              </Text>
            </View>
          </View>
        ) : null}
        <DebugBanner top={homeHeaderInset} />
        {overlays.tapCoords && tappedPoint ? (
          <PressableScale accessibilityHint="Dismisses the coordinates" accessibilityRole="button" onPress={() => setTappedPoint(null)} style={[styles.tapCoords, { top: (homeHeaderInset + mapHeight) / 2 + 24 }]} testID="map-tap-coords">
            <Text selectable={true} style={styles.tapCoordsText}>{`${tappedPoint.latitude.toFixed(5)}, ${tappedPoint.longitude.toFixed(5)}`}</Text>
          </PressableScale>
        ) : null}
        {pendingMockPoint ? (
          <ConfirmDialog
            body={`${pendingMockPoint.latitude.toFixed(5)}, ${pendingMockPoint.longitude.toFixed(5)}`}
            confirmLabel="Use it"
            onCancel={() => setPendingMockPoint(null)}
            onConfirm={() => {
              setMockLocation({ label: pinnedSpotLabel(pendingMockPoint.latitude, pendingMockPoint.longitude), ...pendingMockPoint });
              setPendingMockPoint(null);
            }}
            testID="mock-location-confirm"
            title="Use as mock location?"
            visible={true}
          />
        ) : null}
        <SafeAreaView edges={['top']} pointerEvents="box-none" style={styles.safeArea}>
          <View pointerEvents="box-none" style={styles.header}>
            <SearchHeader
              onProfilePress={() => setActiveView({ name: 'profile' })}
              onSearchPress={showSearch}
            />
            <View
              onLayout={(event) => setUnderSearchTop(event.nativeEvent.layout.y)}
              pointerEvents="box-none"
              style={[styles.underSearch, { flexDirection: thumb.row }]}
              testID="home-under-search"
            >
              <View pointerEvents="box-none" style={styles.underSearchContent}>
                {hasResumableTrip ? (
                  <ResumeTripCard
                    destination={trip.active?.destination.label ?? trip.recovery?.destination.label ?? 'destination'}
                    instruction={resumeGuidance?.currentAction ?? (trip.status === 'recovery' ? 'Exact route needs recovery' : undefined)}
                    onResume={() => setActiveView(tripView)}
                  />
                ) : null}
              </View>
              {/* Room for the line layers button, which is drawn with the map (see homeMap). */}
              <View pointerEvents="none" style={[styles.layersSlot, thumb.edgeMargin(4)]} />
            </View>
            {/* One popup at a time: places first for a new account, then a holiday reminder, then the occasional ask. */}
            {systemNotice.notice && !popupPreview ? <SystemNoticeBanner notice={systemNotice.notice} onDismiss={systemNotice.dismiss} /> : null}
            {popupPreview === 'holiday' ? <SystemNoticeBanner notice={PREVIEW_NOTICE} onDismiss={() => setPopupPreview(null)} /> : null}
            {popupPreview === 'arrival' ? <SupportCard onDismiss={() => setPopupPreview(null)} onDonate={() => setPopupPreview(null)} /> : null}
            {popupPreview === 'support' ? (
              <SupportPopup onDismiss={() => setPopupPreview(null)} onFeedback={() => setPopupPreview(null)} onNeverAsk={() => setPopupPreview(null)} />
            ) : null}
            {/* The occasional ask to rate Pathly and share feedback, once the rider has used it a while. */}
            {supportPopup.visible && !systemNotice.notice && !popupPreview ? (
              <SupportPopup
                onDismiss={supportPopup.dismiss}
                onFeedback={supportPopup.feedback}
                onNeverAsk={() => {
                  supportPopup.hide();
                  // The Settings switch (Notifications -> Feedback & support popups) can turn them back on.
                  updatePreferences({ supportPrompts: false });
                }}
                onRate={supportPopup.rate}
              />
            ) : null}
          </View>
        </SafeAreaView>

        <MapBearingContext.Provider value={mapBearing}>
        <TransitSheet
          activeTab={homeTab}
          findRoute={findRoute}
          mapButtons={homeMapButtons}
          webMap={homeMap}
          mapHeight={mapHeight}
          nearbyRoutes={nearbyRoutes}
          nearbyStatus={nearbyStatus.status}
          // Only when the area changed (panned away, or back): a GPS step keeps its cards undimmed.
          nearbyUpdating={nearbyStatus.status === 'loaded' && nearbyStatus.refreshing === true && (exploring || nearbyStatus.explored === true)}
          onAddSavedPlace={uid ? () => addSavedPlace('favorites') : undefined}
          onOpenSavedLocation={openSavedLocation}
          onOpenRoute={openRoute}
          onTabChange={setHomeTab}
          onVisibleRouteIdsChange={setVisibleRouteIds}
          savedLocations={savedLocations}
          savedNearbyRouteIds={savedNearbyRouteIds}
          savedRouteIds={savedRouteIds}
          scrollY={homeScrollY}
        />
        </MapBearingContext.Provider>
        {savePlaceSheet}
        <Toast message={actionFeedback?.uid === uid ? actionFeedback : null} onHidden={() => setActionFeedback(null)} />
        {/* Admin tools' preview of a new account's onboarding (it saves for real). */}
        {popupPreview === 'onboarding' ? <View style={styles.onboardingPreview} testID="home-onboarding-preview"><OnboardingScreen onDone={() => setPopupPreview(null)} /></View> : null}
        <ConfirmDialog
          body={`You made it to ${arrivedDestination ?? 'your destination'}.`}
          confirmLabel="Done"
          onCancel={() => setArrivedDestination(null)}
          onConfirm={() => setArrivedDestination(null)}
          singleAction={true}
          testID="trip-arrived"
          title="You’ve arrived"
          visible={arrivedDestination !== null}
        />
      </View>
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  viewport: { flex: 1, alignItems: 'center', backgroundColor: colors.background },
  screen: { width: '100%', maxWidth: 540, flex: 1, overflow: 'hidden', backgroundColor: colors.canvas },
  safeArea: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: 0,
    zIndex: 30,
  },
  // Admin tools' onboarding preview: a whole page, so above the header (30) and the sheet.
  onboardingPreview: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 40, elevation: 40 },
  header: { paddingTop: 10, paddingHorizontal: 16 },
  underSearch: { alignItems: 'flex-start', gap: 10, marginTop: 10 },
  underSearchContent: { flex: 1, minWidth: 0 },
  layersSlot: { width: MAP_CONTROL_SIZE, height: MAP_CONTROL_SIZE },
  layersButton: { position: 'absolute' },
  locationButton: {
    position: 'absolute',
    zIndex: 4,
    elevation: 4,
    alignItems: 'center',
    flexDirection: 'column-reverse', gap: 10,
  },
  tapCoords: { position: 'absolute', alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: colors.ink, zIndex: 4 },
  tapCoordsText: { color: colors.surface, fontFamily: fontFamilies.bold, fontSize: 13 },
  searchCenter: {
    position: 'absolute',
    alignSelf: 'center',
    zIndex: 3,
    width: SEARCH_CENTER_SIZE,
    height: SEARCH_CENTER_SIZE,
    borderWidth: 3,
    borderRadius: SEARCH_CENTER_SIZE / 2,
    // White in both themes, like the rider's location dot.
    borderColor: '#FFFFFF',
    backgroundColor: colors.searchCenter,
    shadowColor: colors.searchCenter,
    shadowOpacity: 0.32,
    shadowRadius: 5,
    elevation: 3,
  },
  locationStatusPill: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    justifyContent: 'center',
    // Clears the map buttons at either side, on the narrowest phones too.
    paddingHorizontal: 68,
  },
  locationStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(0,0,0,0.6)',
    maxWidth: '100%',
  },
  locationStatusText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
});
