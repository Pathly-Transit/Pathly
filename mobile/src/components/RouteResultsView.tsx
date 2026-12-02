import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { SearchPlace } from '../data/placesSearch';
import { tripAlternateLines } from '../data/tripAlternates';
import { byLineName, rideLineKey, rideLines } from '../data/tripDepartures';
import { formatTripTimeChoice, type RoutePreference, type TripTimeChoice } from '../data/transit';
import {
  badgeMode,
  CURRENT_LOCATION_LABEL,
  itineraryFareLabel,
  type TripFare,
  filterItineraries,
  filterItinerariesByMode,
  filterItinerariesByBuffer, filterItinerariesByWalk,
  filterWalkOnlyItineraries,
  formatDurationMinutes,
  requestModes,
  formatTripClock,
  lineBadge,
  tripDayLabel,
  distinctRouteItineraries,
  orderItineraries,
  transitSteps,
  tripMinutes,
  type Itinerary,
  type LatLng,
  type ResumePlanRequest,
  type TripFilters,
} from '../data/tripPlanning';
import type { TripMapCamera } from '../data/tripMap';
import type { Coordinates } from '../hooks/useCurrentLocation';
import { useClock } from '../hooks/useClock';
import { useAppActive } from '../hooks/useAppActive';
import { useThumbSide } from '../hooks/useThumbSide';
import { useTripPlan } from '../hooks/useTripPlan';
import { useViewportSize } from '../hooks/useViewportSize';
import { DEFAULT_PREFERENCES, useUserPreferences, type UserPreferences } from '../data/userPreferences';
import { useAppSettings, ThemedStatusBar, useTheme, useThemedStyles } from '../theme/AppSettings';
import { ScreenTransition, useLayoutEase } from '../theme/motion';
import type { Palette } from '../theme/colors';
import { fontFamilies, typography } from '../theme/typography';
import { useNotStepFreeTrips } from '../data/accessibleStops';
import { FareSheet } from './FareSheet';
import { DetailMapPage } from './DetailMapPage';
import { Icon, type IconName } from './Icon';
import { LeaveTimeSheet } from './LeaveTimeSheet';
import { LiveSignal } from './LiveSignal';
import { stopLineBadges } from './SearchView';
import { PlannedTripDetailView } from './PlannedTripDetailView';
import { Mascot } from './Mascot';
import { MAP_CONTROL_SIZE, MapControlButton } from './MapControlButton';
import { MapLayersButton } from './MapExtras';
import { mapPageMapHeight } from './mapSheetLayout';
import { PressableScale } from './PressableScale';
import { RouteBadge, type TransitMode } from './RouteBadge';
import { FiltersSheet, ModesSheet } from './RouteOptionsSheet';
import { ItinerarySkeleton } from './Skeleton';
import { SheetPresence } from './SheetPanel';
import { StepFreeBadge } from './StepFreeBadge';
import type { RideFix } from '../data/rideDetection';
import { TripMap } from './TripMap';
import { radii } from '../theme/shape';

/** What the rider has chosen on Route Results; kept by HomeScreen so it survives a trip to the search page. */
export type ResultsCriteria = {
  origin: string;
  /** The searched place behind `origin`, when it came from search (not "Current location"). */
  originPlace?: SearchPlace;
  destination: string;
  /** The searched place behind `destination`, when it came from search; it's what the star saves. */
  destinationPlace?: SearchPlace;
  preference: RoutePreference;
  enabledModes: readonly TransitMode[];
  /** Limits set in Filters, for this search only; `maxWalkMinutes` starts at the rider's setting. */
  filters?: TripFilters;
};

export { CURRENT_LOCATION_LABEL };

/** The filters a search starts with, from the rider's settings. */
const settingsFilters = (_travel: UserPreferences['travel'], stepFree: boolean): TripFilters => (stepFree ? { stepFree: true } : {});

/** The search's filters with the transfer and walking limits from Settings -> Travel preferences, which are only set there. */
function withSettingsLimits({ maxTransfers: _transfers, maxWalkMinutes: _walk, ...filters }: TripFilters, travel: UserPreferences['travel']): TripFilters {
  return {
    ...filters,
    ...(travel.maxTransfers === null ? {} : { maxTransfers: travel.maxTransfers }),
    ...(travel.maxWalkMinutes === null ? {} : { maxWalkMinutes: travel.maxWalkMinutes }),
  };
}

/** A new search's criteria, starting from the rider's travel preferences (Settings -> Travel preferences). */
export function initialResultsCriteria(destination: string, destinationPlace?: SearchPlace, travel: UserPreferences['travel'] = DEFAULT_PREFERENCES.travel, stepFree = false): ResultsCriteria {
  return {
    origin: CURRENT_LOCATION_LABEL,
    destination,
    destinationPlace,
    // Best unless Travel preferences say otherwise; Fewer transfers wins.
    preference: travel.fewerTransfers ? 'transfers' : travel.allowWalking ? 'best' : 'walking',
    enabledModes: travel.modes.length > 0 ? [...travel.modes] : ['subway', 'bus', 'rail', 'ferry'],
    filters: settingsFilters(travel, stepFree),
  };
}

type RouteResultsViewProps = {
  criteria: ResultsCriteria;
  /** Whether the trip's destination is in the rider's saved locations (the trip page's star). */
  isDestinationSaved: boolean;
  /** True until the first location fix resolves; "Current location" trips wait for it. */
  locationPending: boolean;
  onBack: () => void;
  onChangeCriteria: (criteria: ResultsCriteria) => void;
  onChangeTripTime: (choice: TripTimeChoice) => void;
  onCloseTrip: () => void;
  /**
   * Opens the destination search page to change one endpoint. `mapCamera` is where the rider left
   * the map, if they moved it, so cancelling the search can reopen it there.
   */
  onEditEndpoint: (field: 'origin' | 'destination', mapCamera: TripMapCamera | null) => void;
  /** Where the map opens and stays instead of framing the trip, until the trip's criteria or time change. */
  mapCamera?: TripMapCamera | null;
  onOpenTrip: (itinerary: Itinerary, resumeRequest: ResumePlanRequest) => void;
  onStartTrip: (itinerary: Itinerary) => void;
  /** The rider's real GPS evidence, so an open trip can start itself once they're clearly taking it. */
  followFix?: RideFix | null;
  /** Starts the open trip without GO, the rider already being on their way. */
  onAutoStartTrip?: (itinerary: Itinerary) => void;
  onToggleSaveDestination: () => void;
  /** The rider's real position for a "Current location" origin; null when unknown. */
  riderLocation: Coordinates | null;
  /** The opened trip: a snapshot, so refreshing results never changes it. */
  selectedItinerary: Itinerary | null;
  tripTime: TripTimeChoice;
};

const preferences: { id: RoutePreference; label: string; icon: IconName }[] = [
  { id: 'best', label: 'Best', icon: 'ok' },
  { id: 'fastest', label: 'Fastest', icon: 'flash' },
  { id: 'cheapest', label: 'Cheapest', icon: 'fare' },
  { id: 'transfers', label: 'Simple', icon: 'transfer' },
  { id: 'walking', label: 'Less walking', icon: 'travel' },
];
const NO_FILTERS: TripFilters = {};

const transitModes: { id: TransitMode; label: string; icon: IconName }[] = [
  { id: 'subway', label: 'Subway', icon: 'subway' },
  { id: 'bus', label: 'Bus', icon: 'bus' },
  { id: 'rail', label: 'Commuter rail', icon: 'rail' },
  // Google can't be asked to avoid ferries, so this one only filters the results.
  { id: 'ferry', label: 'Ferry', icon: 'ferry' },
];

const ALL_MODES: readonly TransitMode[] = ['subway', 'bus', 'rail', 'ferry'];

/** Room kept on the map below the trip card for its refresh button. */
const BELOW_TRIP_CARD = 120;
/** Walks at least this long show in a result's steps: a lot of walking, not the few minutes every trip has. */
const SHOWN_WALK_SECONDS = 10 * 60;
/** Live signals stay on for this long after the last successful update. */
const LIVE_FRESH_MS = 2 * 60_000;
/** Leaving now, the results plan again this often so their live times (and signals) stay current. */
const AUTO_REFRESH_MS = 60_000;

/** A searched place's coordinates (saved places without any are stored as [0, 0]). */
const placePoint = (place: SearchPlace | undefined): LatLng | null => (
  place?.location && (place.location.latitude !== 0 || place.location.longitude !== 0)
    ? { lat: place.location.latitude, lng: place.location.longitude }
    : null
);

const PROBLEM_COPY = {
  'no-origin': { title: 'Choose a starting point', body: "Your location isn't available, so pick where you're starting from.", action: 'Choose start' },
  'needs-place': { title: 'Pick this place from search', body: 'Choose the place from search so Pathly knows exactly where it is.', action: 'Search' },
  'out-of-area': { title: "Outside Pathly's area", body: 'Pathly plans trips within New York City, Nassau, and Suffolk.', action: null },
  unavailable: { title: "Couldn't load trips", body: 'Check your connection and try again.', action: 'Try again' },
} as const;

export function RouteResultsView({
  criteria,
  isDestinationSaved,
  locationPending,
  mapCamera = null,
  onBack,
  onChangeCriteria,
  onChangeTripTime,
  onCloseTrip,
  onEditEndpoint,
  onOpenTrip,
  onStartTrip,
  followFix,
  onAutoStartTrip,
  onToggleSaveDestination,
  riderLocation,
  selectedItinerary,
  tripTime,
}: RouteResultsViewProps) {
  const styles = useThemedStyles(createStyles);
  const thumb = useThumbSide();
  const { colors } = useTheme();
  const { fontScale, height } = useViewportSize();
  // Fare and minutes keep the first row's right side at any width (the badges wrap instead).
  const stackLargeTextMetrics = fontScale >= 1.5;
  const { easyMode } = useAppSettings();
  const { destination, enabledModes, filters: searchFilters = NO_FILTERS, origin, preference } = criteria;
  const { stepFree, travel: travelPreferences } = useUserPreferences().preferences;
  const filters = useMemo(() => withSettingsLimits(searchFilters, travelPreferences), [searchFilters, travelPreferences]);
  const setPreference = (next: RoutePreference) => onChangeCriteria({ ...criteria, preference: next });
  const setEnabledModes = (update: readonly TransitMode[] | ((current: readonly TransitMode[]) => readonly TransitMode[])) => (
    onChangeCriteria({ ...criteria, enabledModes: typeof update === 'function' ? update(enabledModes) : update })
  );
  const [timeSheetOpen, setTimeSheetOpen] = useState(false);
  // Modes, Filters, and Leave now each open a popup from the bottom of the screen.
  const [openPanel, setOpenPanel] = useState<'modes' | 'filter' | null>(null);
  // The map's location button: each press centers the map on the rider, until they drag it.
  const [centerRequest, setCenterRequest] = useState(0);
  const [centered, setCentered] = useState(false);
  const userLocation = riderLocation ? { lat: riderLocation.latitude, lng: riderLocation.longitude } : null;
  // The map is rebuilt when the rider comes back from an opened trip (or from the endpoint
  // search): it reopens where they left it. Any change to the trip releases that and reframes.
  const tripKey = JSON.stringify([criteria, tripTime]);
  const [held, setHeld] = useState<{ camera: TripMapCamera | null; tripKey: string }>({ camera: mapCamera, tripKey });
  if (held.camera && held.tripKey !== tripKey) setHeld({ camera: null, tripKey });
  const heldCamera = held.tripKey === tripKey ? held.camera : null;
  // Where the rider last left the map (only once they've moved it), for this trip only.
  const lastMapCamera = useRef<{ camera: TripMapCamera | null; tripKey: string }>({ camera: mapCamera, tripKey });
  const currentMapCamera = () => (lastMapCamera.current.tripKey === tripKey ? lastMapCamera.current.camera : null);

  // The map rests at the home screen's height, but always leaves room for the trip card's buttons.
  const insets = useSafeAreaInsets();
  const [fareSheetFor, setFareSheetFor] = useState<TripFare | undefined>(undefined);
  const [tripCardBottom, setTripCardBottom] = useState(insets.top + 120);
  const mapHeight = Math.max(mapPageMapHeight(height), tripCardBottom + BELOW_TRIP_CARD);
  // Trip times follow an admin's mock clock, like the plans themselves.
  const now = useClock(30_000);

  const swapEndpoints = () => onChangeCriteria({
    ...criteria,
    origin: destination,
    originPlace: criteria.destinationPlace,
    destination: origin,
    destinationPlace: criteria.originPlace,
  });

  const { state: plan, refresh } = useTripPlan({
    endpoints: { origin, originPlace: criteria.originPlace, destination, destinationPlace: criteria.destinationPlace },
    time: tripTime,
    preference,
    modes: requestModes(enabledModes),
    ferry: enabledModes.includes('ferry'),
    lessWalking: !travelPreferences.allowWalking,
    walkOnlyMaxMinutes: travelPreferences.walkOnlyMaxMinutes,
    filters,
    location: riderLocation,
    locationPending,
  });
  const planned = useMemo(() => (plan.status === 'loaded' ? plan.itineraries : []), [plan]);
  const resumeRequest = plan.status === 'loaded' ? plan.resumeRequest : null;
  const { modeFeelings, transferBufferMinutes, walkOnlyMaxMinutes } = travelPreferences;
  const maxWalkMinutes = filters.maxWalkMinutes ?? null;
  const { visibleItineraries, walkLimitMissed } = useMemo(() => {
    // Walking the whole way ranks with the rest, by arrival like any trip.
    const byMode = filterWalkOnlyItineraries(filterItineraries(filterItinerariesByMode(planned, enabledModes), filters), walkOnlyMaxMinutes);
    const withinWalk = filterItinerariesByWalk(byMode, maxWalkMinutes);
    // Connections shorter than the rider's buffer go, while trips with time to spare are left.
    const roomy = filterItinerariesByBuffer(withinWalk ?? byMode, transferBufferMinutes) ?? withinWalk ?? byMode;
    return {
      visibleItineraries: distinctRouteItineraries(orderItineraries(roomy, preference, travelPreferences.fareType, { modeFeelings, transferBufferMinutes })),
      // Every trip walks longer than the rider's limit, so all of them show with a note.
      walkLimitMissed: maxWalkMinutes !== null && withinWalk === null && byMode.length > 0,
    };
  }, [enabledModes, filters, maxWalkMinutes, modeFeelings, planned, preference, transferBufferMinutes, travelPreferences.fareType, walkOnlyMaxMinutes]);
  const alternateLines = useMemo(() => tripAlternateLines(visibleItineraries[0]), [visibleItineraries]);
  const notStepFree = useNotStepFreeTrips(visibleItineraries, stepFree || filters.stepFree === true);
  // Trips a wheelchair can't finish go last; the order is otherwise kept.
  const listedItineraries = notStepFree.size === 0 ? visibleItineraries : [...visibleItineraries].sort((a, b) => Number(notStepFree.has(a.id)) - Number(notStepFree.has(b.id)));
  const modesFiltered = enabledModes.length < ALL_MODES.length;
  // The transfer and walking limits are the rider's settings, not something set here.
  const filtersSet = [filters.expressBus === false, (filters.stepFree ?? false) !== stepFree].filter(Boolean).length;
  const filtered = filtersSet > 0 || preference !== 'best';
  const clearFilters = () => {
    ease();
    onChangeCriteria({ ...criteria, enabledModes: ALL_MODES, filters: settingsFilters(travelPreferences, stepFree) });
  };
  const tripDay = tripTime.mode === 'now' ? '' : tripDayLabel(tripTime, new Date(now));
  // Live signals only while the last update is fresh: offline, refreshes fail and it ages out.
  // A refresh under way keeps them; the times shown are still the last live ones.
  const liveFresh = plan.status === 'loaded' && now - plan.fetchedAt < LIVE_FRESH_MS;
  // Leaving now, plan again every minute (Trip Details included) so live times don't age out.
  const appActive = useAppActive();
  const autoRefresh = appActive && !selectedItinerary && tripTime.mode === 'now' && plan.status === 'loaded' && !plan.refreshing;
  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(refresh, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, refresh]);
  const updatedLabel = plan.status !== 'loaded'
    ? ''
    : now - plan.fetchedAt < 60_000 ? 'Updated just now' : `Updated ${Math.round((now - plan.fetchedAt) / 60_000)} min ago`;
  const storedOriginPoint = placePoint(criteria.originPlace);
  const originPoint = storedOriginPoint ?? (origin === CURRENT_LOCATION_LABEL
    ? (riderLocation ? { lat: riderLocation.latitude, lng: riderLocation.longitude } : null)
    : null);

  const ease = useLayoutEase();
  const toggleMode = (mode: TransitMode) => {
    ease();
    setEnabledModes((current) => {
      if (!current.includes(mode)) return ALL_MODES.filter((item) => item === mode || current.includes(item));
      return current.length === 1 ? current : current.filter((item) => item !== mode);
    });
  };

  if (selectedItinerary) {
    return (
      <ScreenTransition key="trip">
        <PlannedTripDetailView
          destination={destination}
          destinationAddress={criteria.destinationPlace?.subtitle}
          destinationLines={stopLineBadges(criteria.destinationPlace)}
          isActive={false}
          isFavorite={isDestinationSaved}
          itinerary={selectedItinerary}
          onBack={onCloseTrip}
          onEnd={() => undefined}
          onStart={onStartTrip}
          followFix={followFix}
          onAutoStart={onAutoStartTrip}
          onToggleFavorite={onToggleSaveDestination}
          origin={origin}
          riderLocation={riderLocation}
        />
      </ScreenTransition>
    );
  }

  const refreshing = plan.status === 'loading' || (plan.status === 'loaded' && plan.refreshing);
  const problem = plan.status === 'problem' ? PROBLEM_COPY[plan.problem] : null;

  const mapButtons = (
    <>
      <MapControlButton
        accessibilityLabel="Center on current location"
        icon="locate"
        onPress={() => {
          setCenterRequest((count) => count + 1);
          setCentered(true);
        }}
        selected={centered}
        testID="results-location"
      />
    </>
  );

  const tripCard = (
    // Its layout is measured inside the controls' status-bar padding, so `y` already includes that
    // inset; adding it again pushed the refresh button down by the status bar on notched phones.
    <View onLayout={(event) => setTripCardBottom(event.nativeEvent.layout.y + event.nativeEvent.layout.height)} style={styles.tripRow}>
      <MapControlButton accessibilityLabel="Back to destination search" icon="back" onPress={onBack} style={styles.backButton} testID="results-back" />

      <View style={styles.criteriaCard}>
        <View style={styles.endpointStack}>
          <View style={styles.endpointRow}>
            <View style={[styles.endpointDot, { backgroundColor: colors.success }]} />
            {/* Each endpoint opens the destination search page, rather than taking typed text. */}
            <PressableScale
              accessibilityHint="Opens search to change the start"
              accessibilityLabel={`Trip origin, ${origin}`}
              accessibilityRole="button"
              onPress={() => onEditEndpoint('origin', currentMapCamera())}
              style={styles.endpointField}
              testID="origin-field"
            >
              <Text numberOfLines={1} style={styles.endpointInput}>{origin}</Text>
            </PressableScale>
          </View>
          <View style={styles.endpointConnector} />
          <View style={styles.endpointRow}>
            <View style={[styles.endpointDot, { backgroundColor: colors.primary }]} />
            <PressableScale
              accessibilityHint="Opens search to change the destination"
              accessibilityLabel={`Trip destination, ${destination}`}
              accessibilityRole="button"
              onPress={() => onEditEndpoint('destination', currentMapCamera())}
              style={styles.endpointField}
              testID="destination-field"
            >
              <Text numberOfLines={1} style={styles.endpointInput}>{destination}</Text>
            </PressableScale>
          </View>
        </View>
        <PressableScale
          accessibilityLabel="Swap origin and destination"
          accessibilityRole="button"
          onPress={swapEndpoints}
          style={styles.swapButton}
          testID="swap-endpoints"
        >
          <Icon name="swap" size={20} />
        </PressableScale>
      </View>
    </View>
  );

  const map = (
    <>
      <TripMap
        centerOnUserRequest={centerRequest}
        destination={placePoint(criteria.destinationPlace)}
        holdCamera={heldCamera}
        // Pannable and zoomable above the results sheet, which scrolls over it.
        interactive={true}
        alternateLines={alternateLines}
        itinerary={visibleItineraries[0] ?? null}
        // Stop and street names stay readable over the trips.
        underNames={true}
        onUserCameraChange={(camera) => {
          lastMapCamera.current = { camera, tripKey };
        }}
        onUserPan={() => setCentered(false)}
        origin={originPoint}
        // Framed clear of what sits on the map: the trip card and the refresh button under it at
        // the top, the location button at the bottom.
        padding={{ top: tripCardBottom + 12 + MAP_CONTROL_SIZE + 12, right: 40, bottom: 14 + MAP_CONTROL_SIZE + 16 + thumb.mapBottomClearance, left: 40 }}
        testID="results-map"
        userLocation={userLocation}
      />
    </>
  );

  return (
    <ScreenTransition key="list">
      <ThemedStatusBar />
      <FareSheet fare={fareSheetFor} fareType={travelPreferences.fareType} onClose={() => setFareSheetFor(undefined)} />
      <DetailMapPage
        contentTestID="results-sheet"
        controls={tripCard}
        controlsHeight={tripCardBottom - insets.top}
        // Like Route View and Trip Details: the trip card scrolls away with the map.
        controlsScrollWithMap={true}
        fitContent={true}
        handle={{ accessibilityHint: 'Expands or collapses the route list.', accessibilityLabel: 'Route list handle', testID: 'results-sheet-handle' }}
        interactiveMap={true}
        map={map}
        mapButtons={mapButtons}
        // Just below the trip card, moving with it and the sheet.
        mapOverlay={
          <View pointerEvents="box-none" style={[styles.refreshButton, thumb.anchor(16), { top: tripCardBottom + 12 }]}>
            <MapControlButton accessibilityLabel="Refresh route results" busy={refreshing} icon="refresh" onPress={refresh} testID="refresh-results" />
            <MapLayersButton />
          </View>
        }
        mapHeight={mapHeight}
        mapTestID="results-map-viewport"
        scrollTestID="results-scroll"
        showHeader={false}
        testID="route-results-view"
      >
        {/* Modes, Filters, then the leave time, each a popup from the bottom. */}
        <View style={styles.controls}>
          {/* Easy mode keeps Modes only while it's narrowing the results, so nothing is filtered unseen. */}
          {!easyMode || modesFiltered ? <PressableScale
            accessibilityLabel="Choose transit modes"
            accessibilityRole="button"
            accessibilityState={{ expanded: openPanel === 'modes' }}
            onPress={() => setOpenPanel('modes')}
            style={[styles.toolbarPill, (openPanel === 'modes' || modesFiltered) && styles.activePill]}
            testID="modes-control"
          >
            <Icon color={modesFiltered ? colors.primary : colors.ink} name="modes" size={15} />
            <Text style={[styles.toolbarPillText, modesFiltered && styles.activePillText]}>{modesFiltered ? `Modes (${enabledModes.length})` : 'Modes'}</Text>
          </PressableScale> : null}
          {!easyMode ? <PressableScale
            accessibilityLabel="Filter routes"
            accessibilityRole="button"
            accessibilityState={{ expanded: openPanel === 'filter' }}
            onPress={() => setOpenPanel('filter')}
            style={[styles.toolbarPill, (openPanel === 'filter' || filtered) && styles.activePill]}
            testID="filter-control"
          >
            <Icon color={filtered ? colors.primary : colors.ink} name="filter" size={15} />
            <Text numberOfLines={1} style={[styles.toolbarPillText, filtered && styles.activePillText]}>{filtersSet > 0 ? `Filters (${filtersSet})` : preference === 'best' ? 'Filters' : preferences.find((option) => option.id === preference)!.label}</Text>
          </PressableScale> : null}
          <PressableScale
            accessibilityLabel="Change leave time"
            accessibilityRole="button"
            onPress={() => setTimeSheetOpen(true)}
            style={[styles.toolbarPill, tripTime.mode !== 'now' && styles.activePill]}
            testID="leave-time-control"
          >
            <Icon color={tripTime.mode === 'now' ? colors.ink : colors.primary} name="time" size={15} />
            <Text numberOfLines={1} style={[styles.toolbarPillText, tripTime.mode !== 'now' && styles.activePillText]} testID="leave-time-label">
              {formatTripTimeChoice(tripTime)}{tripDay ? ` ${tripDay}` : ''}
            </Text>
          </PressableScale>
        </View>

        <Text accessibilityLiveRegion="polite" style={styles.updated} testID="results-updated">{updatedLabel}</Text>

        <View style={styles.results}>
          {plan.status === 'loading' ? <ItinerarySkeleton /> : null}
          {plan.status === 'problem' && problem ? (
            <View accessibilityLiveRegion="polite" style={styles.emptyResults} testID={`results-${plan.problem}`}>
              <Mascot mood="worried" size={64} />
              <Text style={styles.emptyTitle}>{problem.title}</Text>
              <Text style={styles.emptyBody}>{problem.body}</Text>
              {problem.action ? (
                <PressableScale
                  accessibilityRole="button"
                  onPress={() => (plan.problem === 'unavailable' ? refresh() : onEditEndpoint(plan.field ?? 'origin', currentMapCamera()))}
                  style={styles.resetButton}
                  testID="results-problem-action"
                >
                  <Text style={styles.resetText}>{problem.action}</Text>
                </PressableScale>
              ) : null}
            </View>
          ) : null}
          {plan.status === 'loaded' && planned.length === 0 ? (
            <View accessibilityLiveRegion="polite" style={styles.emptyResults} testID="results-none">
              <Mascot mood="sad" size={64} />
              <Text style={styles.emptyTitle}>No transit trips found</Text>
              <Text style={styles.emptyBody}>{`There's no transit for this trip at ${tripTime.mode === 'now' ? 'this time' : 'the time you picked'}.`}</Text>
              {filtersSet > 0 ? (
                <PressableScale accessibilityRole="button" onPress={clearFilters} style={styles.resetButton} testID="results-clear-filters">
                  <Text style={styles.resetText}>Clear filters</Text>
                </PressableScale>
              ) : null}
              <PressableScale accessibilityRole="button" onPress={() => setTimeSheetOpen(true)} style={styles.resetButton} testID="results-change-time">
                <Text style={styles.resetText}>Change time</Text>
              </PressableScale>
            </View>
          ) : null}
          {plan.status === 'loaded' && planned.length > 0 && visibleItineraries.length === 0 ? (
            <View accessibilityLiveRegion="polite" style={styles.emptyResults} testID="results-empty">
              <Icon color={colors.mutedInk} name="modes" size={28} />
              <Text style={styles.emptyTitle}>{filtersSet > 0 ? 'No routes match these filters' : 'No routes match these modes'}</Text>
              <PressableScale accessibilityRole="button" onPress={clearFilters} style={styles.resetButton} testID="results-reset-modes">
                <Text style={styles.resetText}>{filtersSet > 0 ? 'Clear filters' : 'Show all modes'}</Text>
              </PressableScale>
            </View>
          ) : null}
          {walkLimitMissed ? (
            <Text accessibilityLiveRegion="polite" style={styles.walkLimitNote} testID="results-walk-limit-note">
              {`Every trip walks more than your ${maxWalkMinutes}-minute limit, so all are shown.`}
            </Text>
          ) : null}
          {listedItineraries.map((itinerary) => {
            const legs = transitSteps(itinerary);
            // The ride badges in order, with a walk icon wherever there's real walking to do.
            const parts = itinerary.steps.filter((step) => step.kind === 'transit' || step.durationSeconds >= SHOWN_WALK_SECONDS);
            const duration = formatDurationMinutes(tripMinutes(itinerary.durationSeconds));
            const fare = itineraryFareLabel(itinerary, travelPreferences.fareType);
            const leavesIn = Math.round((Date.parse(itinerary.departureTime) - now) / 60_000);
            const span = `${formatTripClock(itinerary.departureTime)} - ${formatTripClock(itinerary.arrivalTime)}`;
            const leaves = leavesIn > 0 ? `Leave within ${leavesIn} min` : 'Leave now';
            const timing = tripTime.mode === 'now' ? `${leaves} · ${span}` : span;
            // The first ride's live feed is tracking it, so "Leave within" follows the real vehicle.
            const leavesLive = liveFresh && tripTime.mode === 'now' && legs[0]?.live?.status === 'tracked';
            return (
              <View key={itinerary.id} style={styles.itinerary} testID={`itinerary-${itinerary.id}`}>
                <PressableScale
                  accessibilityHint="Opens the complete trip plan"
                  accessibilityLabel={`View trip details to ${destination}, ${duration.accessibility}, ${fare}, ${timing}`}
                  // On the web a button is a <button>, which can't hold the fare's own button: the
                  // card opens the trip's page, so there it's a link (a div that can).
                  accessibilityRole={Platform.OS === 'web' ? 'link' : 'button'}
                  onPress={() => {
                    if (!resumeRequest) return;
                    // Back from the trip, the rebuilt map reopens where the rider left it.
                    setHeld({ camera: currentMapCamera(), tripKey });
                    onOpenTrip(itinerary, resumeRequest);
                  }}
                  style={styles.itineraryPressable}
                  testID={`search-result-view-${itinerary.id}`}
                >
                  <View style={[styles.itineraryTop, stackLargeTextMetrics && styles.itineraryTopLargeText]} testID={`search-result-layout-${itinerary.id}`}>
                    <View style={[styles.segmentColumn, stackLargeTextMetrics && styles.segmentColumnLargeText]}>
                      <View style={styles.segmentRow}>
                        {legs.length === 0 && parts.length === 0 ? <Icon color={colors.mutedInk} name="travel" size={18} /> : null}
                        {parts.map((step, partIndex) => (
                          <View key={`${step.kind}-${partIndex}`} style={styles.segmentGroup}>
                            {step.kind === 'walk' ? (
                              <Icon color={colors.mutedInk} name="travel" size={18} testID={`itinerary-walk-${itinerary.id}-${partIndex}`} />
                            ) : (
                              // Lines that go the same way are one ride, their badges side by side.
                              <View style={styles.rideLines}>
                                {byLineName(rideLines(step)).map((line) => (
                                  <RouteBadge
                                    key={rideLineKey(line)}
                                    agency={line.agency.name}
                                    alert={!!line.alerts?.length}
                                    color={line.line.color ?? colors.primary}
                                    mode={badgeMode(line)}
                                    shortName={lineBadge(line)}
                                    size="small"
                                    textColor={line.line.textColor}
                                  />
                                ))}
                              </View>
                            )}
                            {partIndex < parts.length - 1 ? <Icon color={colors.mutedInk} name="forward" size={14} /> : null}
                          </View>
                        ))}
                      </View>
                      {leavesLive ? (
                        <View accessibilityLabel={`${timing}, live`} accessible={true} style={styles.nextRideLive} testID={`schedule-${itinerary.id}`}>
                          {/* On a narrow card the times wrap whole onto the next line. */}
                          <View style={styles.nextRideLeave}>
                            <Text style={styles.nextRide}>{leaves}</Text>
                            <LiveSignal color={colors.green} style={styles.nextRideSignal} />
                            <Text style={styles.nextRide}>{' · '}</Text>
                          </View>
                          <Text style={styles.nextRide}>{span}</Text>
                        </View>
                      ) : (
                        <Text style={styles.nextRide} testID={`schedule-${itinerary.id}`}>{timing}</Text>
                      )}
                    </View>
                    <View style={[styles.summary, stackLargeTextMetrics && styles.summaryLargeText]}>
                      {notStepFree.has(itinerary.id) ? <StepFreeBadge accessible={false} label={`No step-free access at ${notStepFree.get(itinerary.id)!.join(', ')}`} testID={`not-step-free-${itinerary.id}`} /> : null}
                      {itinerary.fare ? (
                        <PressableScale accessibilityHint="Explains how this fare adds up" accessibilityRole="button" hitSlop={8} onPress={() => setFareSheetFor(itinerary.fare)} testID={`fare-button-${itinerary.id}`}>
                          <Text style={styles.fare} testID={`fare-${itinerary.id}`}>{fare}</Text>
                        </PressableScale>
                      ) : <Text style={styles.fare} testID={`fare-${itinerary.id}`}>{fare}</Text>}
                      <View style={styles.durationGroup}>
                        <Text accessibilityLabel={duration.accessibility} style={styles.duration} testID={`search-result-duration-${itinerary.id}`}>
                          {/* Big numbers, small units: "2hr 26m" reads as 2 hr 26 m. */}
                          {duration.visible.match(/\d+|\D+/g)?.map((part, partIndex) => (
                            /^\d/.test(part) ? part : <Text key={partIndex} style={styles.durationUnit}>{part}</Text>
                          ))}
                        </Text>
                      </View>
                    </View>
                  </View>
                </PressableScale>
              </View>
            );
          })}
        </View>
      </DetailMapPage>

      <SheetPresence>{openPanel === 'modes' ? <ModesSheet enabled={enabledModes} modes={transitModes} onClose={() => setOpenPanel(null)} onToggle={toggleMode} /> : null}</SheetPresence>
      <SheetPresence>{openPanel === 'filter' ? (
        <FiltersSheet
          filters={filters}
          onChangeFilters={(next) => {
            ease();
            onChangeCriteria({ ...criteria, filters: next });
          }}
          onClose={() => setOpenPanel(null)}
          onSelect={(next) => {
            ease();
            setPreference(next);
            setOpenPanel(null);
          }}
          options={preferences}
          selected={preference}
        />
      ) : null}</SheetPresence>
      <SheetPresence>{timeSheetOpen ? (
        <LeaveTimeSheet
          onCancel={() => setTimeSheetOpen(false)}
          onConfirm={(choice) => {
            onChangeTripTime(choice);
            setTimeSheetOpen(false);
          }}
          value={tripTime}
        />
      ) : null}</SheetPresence>
    </ScreenTransition>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  criteriaCard: { minWidth: 0, flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 9, paddingVertical: 8, borderRadius: radii.card, backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.16, shadowRadius: 12, elevation: 6 },
  tripRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingTop: 8, paddingLeft: 19, paddingRight: 12 },
  // Centered where Search keeps its back arrow, so the two sit under the same thumb.
  backButton: { marginTop: 4 },
  refreshButton: { position: 'absolute', gap: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2, paddingHorizontal: 14 },
  // Modes, Filters, and the leave time share the row equally; a long leave time is cut short.
  toolbarPill: { height: 36, minWidth: 0, flex: 1, flexDirection: 'row', gap: 5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 18, backgroundColor: colors.surface },
  toolbarPillText: { flexShrink: 1, color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 11 },
  updated: { alignSelf: 'flex-end', paddingTop: 8, paddingHorizontal: 16, color: colors.mutedInk, ...typography.metadata, fontSize: 9 },
  results: { gap: 8, padding: 12, paddingTop: 6, paddingBottom: 30 },
  endpointStack: { minWidth: 0, flex: 1 },
  endpointRow: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 11 },
  endpointDot: { width: 10, height: 10, borderRadius: 5 },
  endpointConnector: { width: 2, height: 7, marginLeft: 4, backgroundColor: colors.border },
  endpointField: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  // Centered on its dot on every platform: no stretching to the row's height, a line height close
  // to the font size (iOS puts extra line height above the text), and no Android font padding.
  endpointInput: { minWidth: 0, paddingVertical: 7, color: colors.ink, ...typography.bodyStrong, fontSize: 14, lineHeight: 18, includeFontPadding: false, textAlignVertical: 'center' },
  swapButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 19, backgroundColor: colors.blueSoft },
  activePill: { borderColor: colors.primary, backgroundColor: colors.blueSoft },
  activePillText: { color: colors.primary },
  emptyResults: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  emptyTitle: { color: colors.ink, ...typography.bodyStrong },
  emptyBody: { maxWidth: 280, color: colors.mutedInk, ...typography.metadata, textAlign: 'center' },
  walkLimitNote: { marginHorizontal: 16, marginBottom: 8, color: colors.mutedInk, ...typography.metadata },
  resetButton: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radii.pill, backgroundColor: colors.primary },
  resetText: { color: colors.onPrimary, fontFamily: fontFamilies.extraBold, fontSize: 13 },
  itinerary: { overflow: 'hidden', borderWidth: 1, borderColor: colors.border, borderRadius: radii.control, backgroundColor: colors.surface },
  itineraryPressable: { paddingHorizontal: 12, paddingVertical: 10 },
  itineraryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  itineraryTopLargeText: { flexDirection: 'column', alignItems: 'stretch' },
  segmentColumn: { minWidth: 0, flex: 1 },
  segmentColumnLargeText: { flexGrow: 0 },
  segmentRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  rideLines: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  segmentGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  nextRide: { marginTop: 6, color: colors.mutedInk, ...typography.metadata, fontSize: 10 },
  nextRideLive: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
  nextRideLeave: { flexDirection: 'row', alignItems: 'flex-start' },
  nextRideSignal: { marginTop: 3, marginLeft: 1, transform: [{ scale: 0.8 }] },
  summary: { minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  summaryLargeText: { justifyContent: 'space-between' },
  fare: { color: colors.primary, fontFamily: fontFamilies.extraBold, fontSize: 11 },
  durationGroup: { minWidth: 0, flexShrink: 1, flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'flex-end' },
  duration: { flexShrink: 1, color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 26, lineHeight: 28, textAlign: 'right' },
  durationUnit: { color: colors.mutedInk, fontFamily: fontFamilies.bold, fontSize: 12 },
});
