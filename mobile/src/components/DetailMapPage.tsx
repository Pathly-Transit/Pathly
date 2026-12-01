import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Platform, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useThumbSide } from '../hooks/useThumbSide';
import { useTouchScroll } from '../hooks/useTouchScroll';
import { useViewportSize } from '../hooks/useViewportSize';
import { useAppSettings, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { creditBesideButton, MapCredit } from '../map/MapCredit';
import { MapSheetInsetContext, useScrollSheetInset } from '../map/mapSheetInset';
import { MapBearingContext, useMapBearingStore } from '../map/mapBearing';
import { MapCompassButton } from './MapCompassButton';
import { MAP_CONTROL_SIZE } from './MapControlButton';
import { MapLayersButton } from './MapExtras';
import { mapPageMapHeight } from './mapSheetLayout';
import { SHEET_AT_REST_TOLERANCE, SheetHandle } from './SheetHandle';

const CONTROL_ROW_HEIGHT = 48;
const ACTION_HEIGHT = 60;
const ACTION_GAP = 16;
/** Map buttons moved to the top line up under the top-right controls (their rows' 14 pt inset). */
const TOP_BUTTONS_INSET = 14;

type DetailMapPageProps = {
  action?: ReactNode;
  /** False: the action scrolls away with the sheet instead of sticking below the controls. */
  actionSticks?: boolean;
  children: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  contentTestID: string;
  controls: ReactNode;
  /** How tall the fixed controls are, below the status bar (a one-button row by default). */
  controlsHeight?: number;
  /** When true, controls sit on the map and scroll away with it instead of staying fixed. */
  controlsScrollWithMap?: boolean;
  /** True: the sheet is only as tall as its content (reaching the screen's bottom at least), instead of always a full screen. */
  fitContent?: boolean;
  /** A fixed footer below the scroll viewport; it owns the bottom safe-area inset. */
  footer?: ReactNode;
  /** Shows the home screen's grip on the sheet: tapping it expands or collapses the sheet. */
  handle?: { accessibilityHint: string; accessibilityLabel: string; testID: string };
  /**
   * When true, the uncovered map area takes pan/zoom gestures directly: the scroll view and its
   * content wrapper pass touches through outside the content sheet, which still scrolls the page.
   */
  interactiveMap?: boolean;
  map: ReactNode;
  /** Buttons on the map just above the sheet, moving with it as it scrolls (and above the action, if any). */
  mapButtons?: ReactNode;
  /**
   * Puts `mapButtons` at the top of the map instead, this far below the safe area (just under the
   * top row of controls), so they stay clear of a GO action riding the sheet's edge.
   */
  mapButtonsTop?: number;
  /** Anything else placed on the map (positioned by the page), moving with the sheet like `mapButtons`. */
  mapOverlay?: ReactNode;
  mapHeight: number;
  mapTestID: string;
  /** Each change scrolls the sheet back to rest, so the map shows what was just asked for on it. */
  revealMapRequest?: number;
  scrollTestID: string;
  /** Fades in a bar behind fixed controls once the sheet reaches the top. */
  showHeader?: boolean;
  testID: string;
};

/**
 * Detail-screen layout that matches the home screen: the map stays fixed while
 * the content sheet scrolls over it. An optional action rides the sheet's top
 * edge and sticks below the top controls once that edge scrolls past them.
 */
export function DetailMapPage({
  action,
  actionSticks = true,
  children,
  contentStyle,
  contentTestID,
  controls,
  controlsHeight = CONTROL_ROW_HEIGHT,
  controlsScrollWithMap = false,
  fitContent = false,
  footer,
  handle,
  interactiveMap = false,
  map,
  mapButtons,
  mapButtonsTop,
  mapOverlay,
  mapHeight: requestedMapHeight,
  mapTestID,
  revealMapRequest = 0,
  scrollTestID,
  showHeader = true,
  testID,
}: DetailMapPageProps) {
  const styles = useThemedStyles(createStyles);
  // A scroller that lets touches through to a map behind it can't scroll itself: Android's never
  // takes the drag, and iOS Safari's ignores it. So an interactive map rides inside the scroller,
  // stuck to its top, and the sheet scrolls over it just the same; the map keeps its own drags.
  const stickyMap = interactiveMap;
  const { height: windowHeight } = useViewportSize();
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);
  const height = footer ? (bodyHeight ?? windowHeight) : windowHeight;
  const mapHeight = footer ? Math.min(requestedMapHeight, mapPageMapHeight(height)) : requestedMapHeight;
  const insets = useSafeAreaInsets();
  const { reducedMotionActive } = useAppSettings();
  const thumb = useThumbSide();
  const [scrollY] = useState(() => new Animated.Value(0));
  const scrollRef = useRef<ScrollViewInstance>(null);
  useTouchScroll(scrollRef);
  const scrollOffset = useRef(0);
  useEffect(() => {
    const id = scrollY.addListener(({ value }) => {
      scrollOffset.current = value;
    });
    return () => scrollY.removeListener(id);
  }, [scrollY]);
  // A native-driven Animated.Value doesn't report back to JS, so the settled offset comes from
  // the scroll-end events.
  const recordScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
  };
  // Expanded = the sheet's top edge just below the status bar, as on the home screen.
  // A sheet that fits its content scrolls less than that, so expanding stops at its end.
  const scrollSize = useRef({ content: 0, viewport: 0 });
  const maxScroll = () => {
    const { content, viewport } = scrollSize.current;
    return content > 0 && viewport > 0 ? Math.max(0, content - viewport) : Infinity;
  };
  const toggleExpanded = () => {
    const target = scrollOffset.current <= SHEET_AT_REST_TOLERANCE ? Math.min(maxScroll(), Math.max(0, mapHeight - insets.top)) : 0;
    scrollOffset.current = target;
    scrollRef.current?.scrollTo({ y: target, animated: !reducedMotionActive });
  };
  useEffect(() => {
    if (revealMapRequest === 0) return;
    scrollOffset.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: !reducedMotionActive });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the request only
  }, [revealMapRequest]);
  // The map stays its full size; the sheet scrolled over it only pads it (mapSheetInset.ts).
  const mapBearing = useMapBearingStore();
  const sheetInset = useScrollSheetInset(scrollY, mapHeight);
  const sheetMap = <MapSheetInsetContext.Provider value={sheetInset}>{map}</MapSheetInsetContext.Provider>;
  const restingTop = mapHeight - ACTION_HEIGHT - ACTION_GAP - thumb.mapBottomClearance;
  // With the controls gone (scrolled away with the map), the action takes their row.
  const stickyTop = Math.min(restingTop, insets.top + 8 + (controlsScrollWithMap ? 0 : controlsHeight + 12));
  // Only a sticking action floats over the page; one that scrolls away rides in the page itself,
  // moving exactly like the map's other buttons instead of trailing an animated copy of the scroll.
  const actionTop = scrollY.interpolate({
    inputRange: [0, Math.max(1, restingTop - stickyTop)],
    outputRange: [restingTop, stickyTop],
    extrapolate: 'clamp',
  });
  const headerHeight = insets.top + 8 + controlsHeight + 8;
  const headerFadeEnd = Math.max(1, mapHeight - headerHeight);
  const headerOpacity = scrollY.interpolate({
    inputRange: [Math.max(0, headerFadeEnd - 32), headerFadeEnd],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  return (
    <MapBearingContext.Provider value={mapBearing}>
    <View style={styles.viewport}>
      <View style={styles.screen} testID={testID}>
        <View
          onLayout={footer ? ({ nativeEvent }) => setBodyHeight(Math.ceil(nativeEvent.layout.height)) : undefined}
          style={styles.body}
        >
          {stickyMap ? null : (
            <Animated.View pointerEvents={interactiveMap ? 'auto' : 'none'} style={[styles.map, { height: mapHeight }]} testID={mapTestID}>
              {sheetMap}
            </Animated.View>
          )}
          <Animated.ScrollView
            bounces={false}
            contentContainerStyle={interactiveMap && !stickyMap ? styles.passThrough : undefined}
            onContentSizeChange={(_, contentHeight) => {
              scrollSize.current.content = contentHeight;
            }}
            onLayout={({ nativeEvent }) => {
              scrollSize.current.viewport = nativeEvent.layout.height;
            }}
            onMomentumScrollEnd={recordScrollEnd}
            onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
              useNativeDriver: Platform.OS !== 'web',
            })}
            onScrollEndDrag={recordScrollEnd}
            overScrollMode="never"
            pointerEvents={interactiveMap && !stickyMap ? 'box-none' : 'auto'}
            ref={scrollRef}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            // Web pins the map with CSS `sticky`; native pins it as the scroller's sticky header.
            stickyHeaderIndices={stickyMap && Platform.OS !== 'web' ? [0] : undefined}
            style={styles.scroll}
            testID={scrollTestID}
          >
            {stickyMap ? <View style={[styles.stickyMap, { height: mapHeight }]} testID={mapTestID}>{sheetMap}</View> : null}
            <View pointerEvents="box-none" style={[{ height: mapHeight }, stickyMap && { marginTop: -mapHeight, zIndex: 11 }]} testID={`${scrollTestID}-map-window`}>
              {controlsScrollWithMap ? (
                <View pointerEvents="box-none" style={{ paddingTop: insets.top }}>
                  {controls}
                </View>
              ) : null}
              {mapOverlay}
              {/* The map's credit rides here with the map buttons (not inside the map), so it moves
                  with the sheet exactly as they do: level with the location button, or the GO action. */}
              <MapCredit bottomInset={action ? creditBesideButton(ACTION_GAP + thumb.mapBottomClearance, ACTION_HEIGHT) : creditBesideButton(14 + thumb.mapBottomClearance, MAP_CONTROL_SIZE)} />
              {action && !actionSticks ? <View pointerEvents="box-none" style={[styles.action, thumb.anchor(18), { top: restingTop }]}>{action}</View> : null}
              {mapButtons ? (
                <View
                  pointerEvents="box-none"
                  style={[
                    styles.mapButtons,
                    // The compass comes and goes on the far side of the others, so they never move.
                    mapButtonsTop != null
                      ? { right: TOP_BUTTONS_INSET, top: insets.top + mapButtonsTop, alignItems: 'flex-end' }
                      : { ...thumb.anchor(16), bottom: (action ? ACTION_HEIGHT + ACTION_GAP + 10 : 14) + thumb.mapBottomClearance, alignItems: thumb.leftHanded ? 'flex-start' : 'flex-end', flexDirection: 'column-reverse' },
                  ]}
                  testID={`${scrollTestID}-map-buttons`}
                >
                  {/* Under the top controls there's no room for a longer column, so the layers sit beside the first. */}
                  {mapButtonsTop != null ? (
                    <View pointerEvents="box-none" style={[styles.mapButtonRow, styles.mapButtonRowTop]}>{mapButtons}{interactiveMap ? <MapLayersButton /> : null}</View>
                  ) : (
                    <>
                      <View pointerEvents="box-none" style={[styles.mapButtonRow, { flexDirection: thumb.row }]}>{mapButtons}</View>
                      {interactiveMap ? <MapLayersButton /> : null}
                    </>
                  )}
                  <MapCompassButton />
                </View>
              ) : null}
            </View>
            <SafeAreaView edges={footer ? [] : ['bottom']} style={[styles.sheet, { minHeight: fitContent ? Math.max(0, height - mapHeight) : height }, stickyMap && styles.sheetOverStickyMap, contentStyle, handle && styles.sheetWithHandle]} testID={contentTestID}>
              {handle ? <SheetHandle {...handle} onPress={toggleExpanded} /> : null}
              {children}
            </SafeAreaView>
          </Animated.ScrollView>

          {/* With the controls gone with the map, there's nothing for the bar to back. */}
          {showHeader && !controlsScrollWithMap ? <Animated.View pointerEvents="none" style={[styles.header, { height: headerHeight, opacity: headerOpacity }]} testID={`${testID}-header`} /> : null}

          {controlsScrollWithMap ? null : (
            <SafeAreaView edges={['top']} pointerEvents="box-none" style={styles.controls}>
              {controls}
            </SafeAreaView>
          )}

          {action && actionSticks ? (
            <Animated.View pointerEvents="box-none" style={[styles.action, thumb.anchor(18), { transform: [{ translateY: actionTop }] }]}>
              {action}
            </Animated.View>
          ) : null}
        </View>
        {footer}
      </View>
    </View>
    </MapBearingContext.Provider>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  passThrough: {
    pointerEvents: 'box-none',
  },
  viewport: { flex: 1, alignItems: 'center', backgroundColor: colors.background },
  screen: { width: '100%', maxWidth: 540, flex: 1, overflow: 'hidden', backgroundColor: colors.canvas },
  body: { flex: 1, overflow: 'hidden' },
  map: { position: 'absolute', top: 0, right: 0, left: 0, overflow: 'hidden', backgroundColor: colors.blueSoft },
  // `sticky` is web-only, which React Native's types don't allow for.
  stickyMap: { ...(Platform.OS === 'web' ? { position: 'sticky', top: 0 } : null), overflow: 'hidden', backgroundColor: colors.blueSoft } as unknown as ViewStyle,
  // Above a native sticky header, which React Native draws at zIndex 10.
  sheetOverStickyMap: { zIndex: 12 },
  mapButtons: { position: 'absolute', gap: 10 },
  mapButtonRow: { alignItems: 'center', gap: 10 },
  mapButtonRowTop: { flexDirection: 'row-reverse', alignItems: 'flex-start' },
  scroll: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 3, backgroundColor: 'transparent' },
  sheet: {
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.12,
    shadowRadius: 16,
    elevation: 12,
  },
  // The grip takes the place of the sheet's top padding.
  sheetWithHandle: { paddingTop: 0 },
  header: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: 0,
    zIndex: 9,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 6,
  },
  controls: { position: 'absolute', top: 0, right: 0, left: 0, zIndex: 10, elevation: 7 },
  action: { position: 'absolute', top: 0, zIndex: 12, elevation: 14 },
});
