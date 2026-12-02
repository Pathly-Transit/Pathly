import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, Platform, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance, type ViewStyle, } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { applyRouteLive, isInactiveRoute } from '../data/applyRouteLive';
import { useTransitLiveMap } from '../data/TransitLiveContext';
import type { RouteDetail } from '../data/transit';
import { sortSavedLocations, type SavedLocation } from '../data/userData';
import { useNow } from '../hooks/useNow';
import { useTouchScroll } from '../hooks/useTouchScroll';
import { useThumbSide } from '../hooks/useThumbSide';
import { useAppSettings, useThemedStyles } from '../theme/AppSettings';
import { useLayoutEase, useNativeDriver } from '../theme/motion';
import type { Palette } from '../theme/colors';
import { fontFamilies, typography } from '../theme/typography';
import { AddSavedPlaceCard, SavedLocationCard } from './SavedLocationCard';
import { Mascot } from './Mascot';
import { NearbySkeleton } from './Skeleton';
import { TransitCard } from './TransitCard';
import { PressableScale } from './PressableScale';
import { SHEET_AT_REST_TOLERANCE, SheetHandle } from './SheetHandle';
import { creditBesideButton, MapCredit } from '../map/MapCredit';
import { MapSheetInsetContext, useScrollSheetInset } from '../map/mapSheetInset';
import { MAP_CONTROL_SIZE } from './MapControlButton';
import { SHEET_LOWER_DROP } from './mapSheetLayout';
import { Icon } from './Icon';

export type TransitTabId = 'nearby' | 'favorites';

type TransitSheetProps = {
  /** The home map, drawn inside this scroller (see `stickyMap`) rather than behind it. */
  webMap?: ReactNode;
  /** Buttons on the map just above the sheet, moving with it as it scrolls. */
  mapButtons?: ReactNode;
  activeTab: TransitTabId;
  /** Resolves a route id — the demo catalog's own or a dynamically-discovered one — to its full data, for pinned/favorited routes which can be either kind. */
  findRoute: (routeId: string) => RouteDetail | undefined;
  mapHeight: number;
  /** Every real nearby route for the rider's current location, across every configured agency (nearbyTransit.ts) — not a fixed handful of hand-picked lines. */
  nearbyRoutes: readonly RouteDetail[];
  nearbyStatus: 'loading' | 'loaded' | 'error';
  /** The cards shown are for another area (the map was moved) while that area's search runs. */
  nearbyUpdating?: boolean;
  onOpenSavedLocation: (location: SavedLocation) => void;
  /** Starts saving a new place; offered under Favorites -> Places when set. */
  onAddSavedPlace?: () => void;
  /** Opens a fresh route search for a completed trip; stored provider results are never replayed. */
  onOpenRoute: (routeId: string, directionIndex: number) => void;
  onTabChange: (tab: TransitTabId) => void;
  /** Destinations saved with a trip's star (Firestore savedLocations), under Favorites -> Places. */
  savedLocations: readonly SavedLocation[];
  /** Routes saved with the star: listed first in Nearby when they run near the map's spot, and under Favorites -> Routes. */
  savedRouteIds: readonly string[];
  /** The saved routes that run near the map's spot (found by the nearby search); others wait under Favorites. */
  savedNearbyRouteIds?: ReadonlySet<string>;
  scrollY: Animated.Value;
  /** The route ids of the cards currently on screen in the active tab, whenever that set changes. */
  onVisibleRouteIdsChange?: (routeIds: readonly string[]) => void;
};

const TAB_ROW_HEIGHT = 44;
const TAB_ROW_PADDING = 16;
const TAB_GAP = 4;
const TRANSIT_CARD_HEIGHT = 104;
// Expanded = sheet scrolled up to just below the fixed search header (HomeScreen's 80pt top inset).
const EXPANDED_TOP = 80;
/** A sideways swipe on the list switches tabs past this distance (or a flick past FLICK_VELOCITY). */
const TAB_SWIPE_DISTANCE = 60;
const TAB_SWIPE_FLICK_VELOCITY = 0.5;
/** A drag is a tab swipe once it's this far sideways and clearly more sideways than up or down. */
const TAB_SWIPE_CLAIM = 12;
const TAB_SWIPE_SLOPE = 1.5;

/** The tab a sideways swipe goes to (left: the next, right: the previous), or null at either end. */
export function swipedTab(current: TransitTabId, dx: number, vx: number, order: readonly TransitTabId[]): TransitTabId | null {
  const index = order.indexOf(current);
  const step = dx < -TAB_SWIPE_DISTANCE || vx < -TAB_SWIPE_FLICK_VELOCITY ? 1 : dx > TAB_SWIPE_DISTANCE || vx > TAB_SWIPE_FLICK_VELOCITY ? -1 : 0;
  if (step === 0 || index < 0) return null;
  return order[index + step] ?? null;
}

/** How long web scrolling must pause before the sheet settles (there are no drag-end events). */
const WEB_SNAP_DELAY_MS = 140;

/** The snap point a sheet left at `offset` settles on, or null once it's scrolled past the last (the list itself). */
export function nearestSnap(offset: number, offsets: readonly number[]): number | null {
  const last = offsets[offsets.length - 1] ?? 0;
  if (offset >= last) return null;
  return offsets.reduce((best, candidate) => (Math.abs(candidate - offset) < Math.abs(best - offset) ? candidate : best), offsets[0] ?? 0);
}

/** How long after a scroll or layout change the visible cards are recomputed. */
const VISIBILITY_THROTTLE_MS = 150;
const INACTIVE_RECHECK_MS = 5 * 60 * 1000;
const tabs: { id: TransitTabId; label: string }[] = [
  { id: 'nearby', label: 'Nearby' },
  { id: 'favorites', label: 'Favorites' },
];

export function TransitSheet({
  activeTab,
  findRoute,
  mapHeight,
  nearbyRoutes,
  nearbyStatus,
  nearbyUpdating = false,
  onOpenSavedLocation,
  onAddSavedPlace,
  onOpenRoute,
  onTabChange,
  onVisibleRouteIdsChange,
  savedLocations,
  savedNearbyRouteIds,
  savedRouteIds,
  scrollY,
  webMap,
  mapButtons,
}: TransitSheetProps) {
  const styles = useThemedStyles(createStyles);
  const liveMap = useTransitLiveMap();
  // Re-applies live data every 30 s so countdowns age and past departures drop between polls.
  const now = useNow(30_000);
  // A saved line leads Nearby only where it runs nearby (found by the nearby search, about a mile
  // out); elsewhere it waits under Favorites. Until that search answers, saved lines still show.
  const savedRoutes = savedRouteIds
    .filter((id) => nearbyStatus !== 'loaded' || !savedNearbyRouteIds || savedNearbyRouteIds.has(id))
    .map((id) => findRoute(id))
    .filter((route): route is RouteDetail => route != null)
    .map((route) => applyRouteLive(route, liveMap.get(route.id) ?? { status: 'error' }, now));
  const allNearbyCards = nearbyRoutes
    .filter((route) => !savedRouteIds.includes(route.id))
    .map((route) => applyRouteLive(route, liveMap.get(route.id) ?? { status: 'error' }, now));
  // Lines not running for now wait behind "Show inactive lines"; a saved line always shows.
  const nearbyCards = allNearbyCards.filter((route) => !isInactiveRoute(route));
  const inactiveCards = allNearbyCards.filter(isInactiveRoute);
  const [inactiveOpen, setInactiveOpen] = useState(false);
  // Hidden lines aren't polled, so each is looked at again now and then, to come back once it runs.
  const recheckIds = inactiveOpen ? [] : inactiveCards.filter((route) => {
    const live = liveMap.get(route.id);
    return live?.status === 'loaded' && now - live.data.fetchedAt > INACTIVE_RECHECK_MS;
  }).map((route) => route.id);
  // Keeps the sheet's resting height stable across tabs — the Nearby tab's own count varies with
  // the rider's real location, so this can't be a fixed constant. Never below three cards, so
  // the single-scroll page always has room to scroll the menu up.
  const tabContentMinHeight = Math.max(3, savedRoutes.length + nearbyCards.length) * TRANSIT_CARD_HEIGHT;
  const hasFavorites = savedRouteIds.length > 0 || savedLocations.length > 0;
  // The headings only tell the two kinds apart, so one kind alone goes without.
  const bothFavoriteKinds = savedRouteIds.length > 0 && savedLocations.length > 0;
  const ease = useLayoutEase();
  const { reducedMotionActive } = useAppSettings();
  const thumb = useThumbSide();
  const [tabsWidth, setTabsWidth] = useState(0);
  const [indicatorX] = useState(() => new Animated.Value(0));
  const tabWidth = Math.max(0, (tabsWidth - TAB_ROW_PADDING * 2 - TAB_GAP * (tabs.length - 1)) / tabs.length);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTab);

  useEffect(() => {
    const toValue = TAB_ROW_PADDING + activeIndex * (tabWidth + TAB_GAP);
    if (reducedMotionActive || tabWidth === 0) {
      indicatorX.setValue(toValue);
      return;
    }
    Animated.spring(indicatorX, { toValue, speed: 18, bounciness: 4, useNativeDriver }).start();
  }, [activeIndex, indicatorX, reducedMotionActive, tabWidth]);

  const pageScrollRef = useRef<ScrollViewInstance>(null);
  useTouchScroll(pageScrollRef);
  const scrollOffset = useRef(0);
  // The page starts two cards down: scrolling above that drags the sheet below its resting height,
  // over more map. Rest stays where it always was on screen.
  const restOffset = SHEET_LOWER_DROP;
  const expandedOffset = restOffset + Math.max(0, mapHeight - EXPANDED_TOP);
  // How far the page can scroll at all. A list too short to reach open ends short of it, and that
  // end is where it stays: snapping to the nearer of rest and open would pull it back up.
  const [scrollRoom, setScrollRoom] = useState<number | null>(null);
  const openOffset = scrollRoom != null && scrollRoom > restOffset ? Math.min(expandedOffset, scrollRoom) : expandedOffset;
  // Where a released sheet settles: lowered, at rest, or open. Past open the list scrolls freely.
  const snapOffsets = [0, restOffset, openOffset];
  // The page scrolled `scroll` px has the sheet over that much of the map's bottom.
  const sheetInset = useScrollSheetInset(scrollY, mapHeight + restOffset, restOffset);
  // The sheet is rebuilt at rest each time Home is shown (e.g. back from a route), but
  // HomeScreen keeps `scrollY`; without resetting it, a page scrolled before opening a route left
  // the location button faded out and shifted up on return.
  useEffect(() => {
    scrollY.setValue(restOffset);
    scrollOffset.current = restOffset;
  }, [restOffset, scrollY]);
  useEffect(() => {
    const id = scrollY.addListener(({ value }) => {
      scrollOffset.current = value;
    });
    return () => scrollY.removeListener(id);
  }, [scrollY]);
  // Which route cards are on screen, so only those are polled for live data. Card positions are
  // measured by layout (section offsets add up to a page position) and compared with the page's
  // scroll window; a card not yet measured counts as visible. Recomputed shortly after scrolling,
  // layout, or the list changing, and reported only when the set changes.
  const cardRouteIds = activeTab === 'nearby'
    ? [...savedRoutes, ...nearbyCards, ...(inactiveOpen ? inactiveCards : [])].map((route) => route.id)
    : activeTab === 'favorites' ? savedRouteIds.filter((id) => findRoute(id) != null) : [];
  const cardRouteIdsKey = cardRouteIds.join(',');
  const recheckKey = activeTab === 'nearby' ? recheckIds.join(',') : '';
  const layout = useRef({
    viewport: 0,
    sheet: 0,
    content: 0,
    sections: new Map<string, number>(),
    cards: new Map<string, { section: string; y: number; height: number }>(),
  });
  // Android and web ignore `contentOffset`, so the page is moved to rest by hand: once the page
  // and its content both have a size, and only if the rider hasn't moved it yet. A scrollTo before
  // the content is tall enough to scroll that far is dropped, so it waits for both sizes.
  const placedAtRest = useRef(false);
  const contentHeight = useRef(0);
  const placeAtRest = useCallback(() => {
    if (placedAtRest.current) return;
    const viewport = layout.current.viewport;
    if (viewport === 0 || contentHeight.current < viewport + restOffset) return;
    placedAtRest.current = true;
    pageScrollRef.current?.scrollTo({ y: restOffset, animated: false });
  }, [restOffset]);
  // Web's scroll view doesn't report its sizes here, so its page is placed at rest directly, on the
  // first moment it can scroll that far (the cards load in a moment after Home appears).
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const place = () => {
      const node = (pageScrollRef.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null)?.getScrollableNode?.();
      if (!placedAtRest.current && node && node.scrollHeight >= node.clientHeight + restOffset) {
        placedAtRest.current = true;
        node.scrollTop = restOffset;
        return;
      }
      // A timer, not a frame callback: frames don't run while the tab is in the background.
      if (!placedAtRest.current && tries++ < 200) timer = setTimeout(place, 25);
    };
    place();
    return () => clearTimeout(timer);
  }, [restOffset]);
  // Native scroll views snap by themselves (snapToOffsets below); web's doesn't, so there the sheet
  // settles once scrolling pauses: at the nearest of lowered, rest, and open.
  const snapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const id = scrollY.addListener(({ value }) => {
      if (snapTimer.current != null) clearTimeout(snapTimer.current);
      snapTimer.current = setTimeout(() => {
        snapTimer.current = null;
        // Scrolled to the very end of the list: it stays there.
        const node = (pageScrollRef.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null)?.getScrollableNode?.();
        if (node && value >= node.scrollHeight - node.clientHeight - 2) return;
        const target = nearestSnap(value, snapOffsets);
        if (target != null && Math.abs(target - value) > 1) pageScrollRef.current?.scrollTo({ y: target, animated: !reducedMotionActive });
      }, WEB_SNAP_DELAY_MS);
    });
    return () => {
      scrollY.removeListener(id);
      if (snapTimer.current != null) clearTimeout(snapTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the offsets are numbers derived from these
  }, [scrollY, restOffset, openOffset, reducedMotionActive]);
  // A swipe on the tab names turns the page: the list follows the finger a little, then the next tab comes in.
  const [tabSlide] = useState(() => new Animated.Value(0));
  // Rebuilt when the tab changes (as TransitCard rebuilds its swipe per page), so it reads the
  // current tab without a ref.
  const tabSwipe = useMemo(() => {
    const settle = () => Animated.spring(tabSlide, { toValue: 0, speed: 20, bounciness: 0, useNativeDriver }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dx) > TAB_SWIPE_CLAIM && Math.abs(gesture.dx) > Math.abs(gesture.dy) * TAB_SWIPE_SLOPE,
      onPanResponderTerminationRequest: () => false,
      // A third of the drag, so it reads as "this moves" without pulling the whole list across.
      onPanResponderMove: (_event, gesture) => tabSlide.setValue(gesture.dx / 3),
      onPanResponderRelease: (_event, gesture) => {
        const next = swipedTab(activeTab, gesture.dx, gesture.vx, tabs.map((tab) => tab.id));
        if (next) {
          onTabChange(next);
          // The new tab slides in from the side it was swiped toward (or just appears, with less motion).
          tabSlide.setValue(reducedMotionActive ? 0 : gesture.dx < 0 ? 40 : -40);
        }
        settle();
      },
      onPanResponderTerminate: settle,
    });
  }, [activeTab, onTabChange, reducedMotionActive, tabSlide]);
  const shownCardIds = useRef<readonly string[]>([]);
  const recheckCardIds = useRef<readonly string[]>([]);
  const reportedVisibleKey = useRef<string | null>(null);
  const visibilityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onVisibleRef = useRef(onVisibleRouteIdsChange);
  useEffect(() => {
    onVisibleRef.current = onVisibleRouteIdsChange;
  });
  const reportVisible = useCallback(() => {
    visibilityTimer.current = null;
    const { cards, content, sections, sheet, viewport } = layout.current;
    const top = scrollOffset.current;
    const visible = [...shownCardIds.current.filter((id) => {
      const card = cards.get(id);
      if (!card || viewport === 0) return true;
      const y = sheet + content + (sections.get(card.section) ?? 0) + card.y;
      return y < top + viewport && y + card.height > top;
    }), ...recheckCardIds.current];
    const key = visible.join(',');
    if (key === reportedVisibleKey.current) return;
    reportedVisibleKey.current = key;
    onVisibleRef.current?.(visible);
  }, []);
  const scheduleVisible = useCallback(() => {
    if (visibilityTimer.current == null) visibilityTimer.current = setTimeout(reportVisible, VISIBILITY_THROTTLE_MS);
  }, [reportVisible]);
  useEffect(() => {
    shownCardIds.current = cardRouteIdsKey ? cardRouteIdsKey.split(',') : [];
    recheckCardIds.current = recheckKey ? recheckKey.split(',') : [];
    scheduleVisible();
  }, [cardRouteIdsKey, recheckKey, scheduleVisible]);
  useEffect(() => () => {
    if (visibilityTimer.current != null) clearTimeout(visibilityTimer.current);
  }, []);
  // Where scrolling reports through the Animated value (web, and JS-driven scrolls).
  useEffect(() => {
    const id = scrollY.addListener(scheduleVisible);
    return () => scrollY.removeListener(id);
  }, [scheduleVisible, scrollY]);
  const recordLayout = useCallback((part: 'viewport' | 'sheet' | 'content', event: LayoutChangeEvent) => {
    layout.current[part] = part === 'viewport' ? event.nativeEvent.layout.height : event.nativeEvent.layout.y;
    scheduleVisible();
  }, [scheduleVisible]);
  const recordSectionLayout = useCallback((section: string, event: LayoutChangeEvent) => {
    layout.current.sections.set(section, event.nativeEvent.layout.y);
    scheduleVisible();
  }, [scheduleVisible]);
  const recordCardLayout = useCallback((section: string, routeId: string, event: LayoutChangeEvent) => {
    layout.current.cards.set(routeId, { section, y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height });
    scheduleVisible();
  }, [scheduleVisible]);
  // Where the page settled: a native-driven Animated.Value doesn't report back to JS, so the
  // offset is taken from the scroll-end events.
  const onPageScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
    scheduleVisible();
  }, [scheduleVisible]);

  const toggleExpanded = () => {
    // At rest it opens; opened, or dragged below rest, it goes back to rest.
    const target = Math.abs(scrollOffset.current - restOffset) <= SHEET_AT_REST_TOLERANCE ? expandedOffset : restOffset;
    // Recorded up front: the scrollY listener can't be relied on for natively driven scroll
    // values, and on short lists the page stops short of `target` anyway (still off rest).
    scrollOffset.current = target;
    pageScrollRef.current?.scrollTo({ y: target, animated: !reducedMotionActive });
  };

  return (
    <Animated.ScrollView
      automaticallyAdjustContentInsets={false}
      bounces={false}
      // The scroll view's own content wrapper spans the transparent map window too; without
      // box-none it swallows drags there (always on web) and the map underneath can't pan.
      contentContainerStyle={webMap ? undefined : styles.pageContent}
      contentInsetAdjustmentBehavior="never"
      contentOffset={{ x: 0, y: restOffset }}
      onContentSizeChange={(_width, height) => {
        contentHeight.current = height;
        if (layout.current.viewport > 0) setScrollRoom(Math.max(0, height - layout.current.viewport));
        placeAtRest();
      }}
      onLayout={(event) => {
        recordLayout('viewport', event);
        if (contentHeight.current > 0) setScrollRoom(Math.max(0, contentHeight.current - event.nativeEvent.layout.height));
        placeAtRest();
      }}
      onMomentumScrollEnd={onPageScroll}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: Platform.OS !== 'web',
      })}
      onScrollEndDrag={onPageScroll}
      overScrollMode="never"
      pointerEvents={webMap ? 'auto' : 'box-none'}
      ref={pageScrollRef}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator={false}
      // A released sheet settles lowered, at rest, or open; past open the list scrolls freely.
      decelerationRate="fast"
      snapToEnd={false}
      snapToOffsets={snapOffsets}
      // Web pins the map with CSS `sticky`; native pins it as the scroller's sticky header.
      stickyHeaderIndices={webMap && Platform.OS !== 'web' ? [0] : undefined}
      style={styles.pageScroll}
      testID={`${activeTab}-route-list`}
    >
      {webMap ? [
          // Separate direct children: native ScrollView treats a Fragment as one sticky header,
          // which would pin the buttons with the map and leave them covered by the resting sheet.
          // The map stays as tall as it shows with the sheet at its lowest; the covering sheet
          // pads it instead of resizing it, keeping the camera centered in the visible area.
          <View key="map" style={[styles.stickyMap, { height: mapHeight + restOffset }]} testID="transit-map-window">
            <MapSheetInsetContext.Provider value={sheetInset}>{webMap}</MapSheetInsetContext.Provider>
          </View>,
          // The map buttons scroll just above the sheet; their box ends at the sheet's top edge.
          <View key="map-buttons" pointerEvents="box-none" style={[styles.mapButtonsOverSticky, { height: mapHeight + restOffset, marginTop: -(mapHeight + restOffset), paddingTop: restOffset }]}>
            <View pointerEvents="box-none" style={styles.mapButtonsBox}>{mapButtons}<MapCredit bottomInset={creditBesideButton(14 + thumb.mapBottomClearance, MAP_CONTROL_SIZE)} /></View>
          </View>,
      ] : (
        <View pointerEvents="box-none" style={{ height: mapHeight + restOffset, paddingTop: restOffset }} testID="transit-map-window">
          <View pointerEvents="box-none" style={styles.mapButtonsBox}>{mapButtons}<MapCredit bottomInset={creditBesideButton(14 + thumb.mapBottomClearance, MAP_CONTROL_SIZE)} /></View>
        </View>
      )}
      <SafeAreaView
        edges={['bottom']}
        onLayout={(event) => recordLayout('sheet', event)}
        style={[styles.sheet, webMap ? styles.sheetOverStickyMap : null]}
        testID="transit-sheet"
      >
        <SheetHandle
          accessibilityHint="Expands or collapses the transit list."
          accessibilityLabel="Transit list handle"
          onPress={toggleExpanded}
          testID="transit-sheet-handle"
        />
        {/* Swiping sideways on the tab names switches Nearby and Favorites (the list itself only scrolls). */}
        <View {...tabSwipe.panHandlers} accessibilityRole="tablist" onLayout={(event) => setTabsWidth(event.nativeEvent.layout.width)} style={styles.tabs}>
          <Animated.View pointerEvents="none" style={[styles.tabIndicator, { width: tabWidth, transform: [{ translateX: indicatorX }] }]} testID="tab-indicator" />
          {tabs.map((tab) => {
            const selected = tab.id === activeTab;
            return (
              <PressableScale
                key={tab.id}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => {
                  ease();
                  onTabChange(tab.id);
                }}
                style={styles.tab}
                testID={`tab-${tab.id}`}
              >
                <Text style={[styles.tabLabel, selected && styles.selectedTabLabel]}>
                  {tab.label}
                </Text>
              </PressableScale>
            );
          })}
        </View>

        <Animated.View style={{ transform: [{ translateX: tabSlide }] }} testID="transit-tab-pages">
        {activeTab === 'nearby' ? (
            <View onLayout={(event) => recordLayout('content', event)} style={[styles.tabContent, { minHeight: tabContentMinHeight }]} testID="nearby-route-content">
              {savedRoutes.length > 0 ? (
                <View onLayout={(event) => recordSectionLayout('saved', event)} testID="saved-routes">
                  {savedRoutes.map((route) => (
                    <View key={route.id} onLayout={(event) => recordCardLayout('saved', route.id, event)} testID={`card-slot-${route.id}`}>
                      <TransitCard
                        onPress={(directionIndex) => onOpenRoute(route.id, directionIndex)}
                        route={route}
                        saved={true}
                      />
                    </View>
                  ))}
                </View>
              ) : null}

              {/* While another area's search runs, the cards only fade (no row of its own, so nothing moves) and stay tappable. */}
              <View accessibilityState={{ busy: nearbyUpdating }} onLayout={(event) => recordSectionLayout('nearby', event)} style={styles.cardStack} testID="nearby-routes">
                {nearbyCards.map((route) => (
                  <View key={route.id} onLayout={(event) => recordCardLayout('nearby', route.id, event)} style={nearbyUpdating ? styles.staleCard : undefined} testID={`card-slot-${route.id}`}>
                    <TransitCard
                      onPress={(directionIndex) => onOpenRoute(route.id, directionIndex)}
                      route={route}
                    />
                  </View>
                ))}
                {nearbyStatus === 'loading' && nearbyCards.length === 0 ? <NearbySkeleton /> : null}
                {nearbyStatus !== 'loading' && (nearbyStatus !== 'loaded' || nearbyCards.length === 0) ? (
                  <View accessible={true} style={styles.nearbyEmpty} testID="nearby-routes-empty">
                    <Mascot mood={nearbyStatus === 'error' ? 'worried' : 'sleepy'} size={52} />
                    <Text style={styles.nearbyEmptyText}>
                      {nearbyStatus === 'error' ? 'Could not check for nearby transit right now.' : inactiveCards.length > 0 ? 'No nearby lines are running right now.' : 'No other nearby transit found.'}
                    </Text>
                  </View>
                ) : null}
              </View>

              {inactiveCards.length > 0 ? (
                <>
                  <PressableScale
                    accessibilityHint="Lines nearby that aren't running right now."
                    accessibilityRole="button"
                    accessibilityState={{ expanded: inactiveOpen }}
                    onPress={() => {
                      ease();
                      setInactiveOpen((open) => !open);
                    }}
                    style={styles.inactiveCard}
                    testID="see-inactive-lines"
                  >
                    <Text style={styles.inactiveLabel}>{`${inactiveOpen ? 'Hide' : 'Show'} inactive lines (${inactiveCards.length})`}</Text>
                    <View style={inactiveOpen ? styles.inactiveChevronOpen : styles.inactiveChevron}><Icon name="forward" size={16} /></View>
                  </PressableScale>
                  {inactiveOpen ? (
                    <View onLayout={(event) => recordSectionLayout('inactive', event)} testID="inactive-routes">
                      {inactiveCards.map((route) => (
                        <View key={route.id} onLayout={(event) => recordCardLayout('inactive', route.id, event)} testID={`card-slot-${route.id}`}>
                          <TransitCard onPress={(directionIndex) => onOpenRoute(route.id, directionIndex)} route={route} />
                        </View>
                      ))}
                    </View>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : (
            hasFavorites ? (
              <View onLayout={(event) => recordLayout('content', event)} style={[styles.tabContent, { minHeight: tabContentMinHeight }]} testID="favorites-route-content">
                {savedRouteIds.length > 0 ? (
                  <View onLayout={(event) => recordSectionLayout('favorites', event)} testID="favorite-routes">
                    {bothFavoriteKinds ? <Text style={[styles.sectionLabel, styles.sectionHeading]}>Routes</Text> : null}
                    {savedRouteIds.map((id) => {
                      const route = findRoute(id);
                      if (!route) return null;
                      return (
                        <View key={id} onLayout={(event) => recordCardLayout('favorites', id, event)} testID={`favorite-route-${id}`}>
                          <TransitCard onPress={(directionIndex) => onOpenRoute(id, directionIndex)} route={applyRouteLive(route, liveMap.get(id) ?? { status: 'error' }, now)} />
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {savedLocations.length > 0 || onAddSavedPlace ? (
                  <View style={styles.favoriteTrips} testID="saved-locations">
                    {bothFavoriteKinds ? <Text style={[styles.sectionLabel, styles.sectionHeading]}>Places</Text> : null}
                    {sortSavedLocations(savedLocations).map((location) => (
                      <SavedLocationCard
                        key={location.id}
                        location={location}
                        onOpen={() => onOpenSavedLocation(location)}
                        testID={`saved-location-${location.address.name}`}
                      />
                    ))}
                    {onAddSavedPlace ? <AddSavedPlaceCard onPress={onAddSavedPlace} /> : null}
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={[styles.tabContent, styles.emptyState, { minHeight: tabContentMinHeight }]} testID="favorites-route-content">
                <Mascot mood="curious" size={64} />
                <Text style={styles.emptyTitle}>No favorites yet</Text>
                <Text style={styles.emptyBody}>Tap the star on a route, or add a place like home or work.</Text>
              </View>
            )
          )}
        </Animated.View>
      </SafeAreaView>
    </Animated.ScrollView>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  sheet: {
    overflow: 'hidden',
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.13,
    shadowRadius: 18,
    elevation: 14,
  },
  pageScroll: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 3,
    backgroundColor: 'transparent',
  },
  // A scroller that lets touches through can't scroll itself (Android never takes the drag, iOS Safari
  // ignores it), so the map rides inside it, stuck to its top (as in DetailMapPage). `sticky` is
  // web-only, which React Native's types don't allow for; native uses a sticky header instead.
  stickyMap: { ...(Platform.OS === 'web' ? { position: 'sticky', top: 0 } : null), overflow: 'hidden' } as unknown as ViewStyle,
  // Above a native sticky header, which React Native draws at zIndex 10.
  mapButtonsOverSticky: { zIndex: 11 },
  mapButtonsBox: { flex: 1 },
  sheetOverStickyMap: { zIndex: 12 },
  pageContent: {
    pointerEvents: 'box-none',
  },
  tabs: {
    paddingTop: 2,
    flexDirection: 'row',
    gap: TAB_GAP,
    paddingHorizontal: TAB_ROW_PADDING,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tab: {
    height: TAB_ROW_HEIGHT,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  tabIndicator: { position: 'absolute', bottom: 0, left: 0, height: 3, borderRadius: 2, backgroundColor: colors.primary },
  tabLabel: { color: colors.mutedInk, ...typography.bodyStrong, fontSize: 13 },
  selectedTabLabel: { color: colors.primary, fontFamily: fontFamilies.extraBold },
  // minHeight is applied inline per-render (tabContentMinHeight varies with how many nearby
  // routes are currently found) rather than baked in here.
  tabContent: {},
  cardStack: { gap: 0 },
  inactiveCard: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, backgroundColor: colors.surface, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  inactiveLabel: { flex: 1, color: colors.ink, ...typography.bodyStrong },
  inactiveChevron: { transform: [{ rotate: '90deg' }] },
  inactiveChevronOpen: { transform: [{ rotate: '-90deg' }] },
  nearbyEmpty: { alignItems: 'center', paddingVertical: 20, paddingHorizontal: 20, gap: 8 },
  nearbyEmptyText: { color: colors.mutedInk, ...typography.metadata, textAlign: 'center' },
  staleCard: { opacity: 0.45 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  sectionLabel: { color: colors.mutedInk, ...typography.label },
  favoriteTrips: { paddingBottom: 12 },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  emptyTitle: { marginTop: 8, color: colors.ink, ...typography.sectionHeading, fontSize: 16 },
  emptyBody: {
    marginTop: 7,
    color: colors.mutedInk,
    ...typography.metadata,
    lineHeight: 18,
    textAlign: 'center',
  },
});
