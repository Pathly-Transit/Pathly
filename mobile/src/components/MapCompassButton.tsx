import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { isTurned, MapBearingContext } from '../map/mapBearing';
import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { useNativeDriver } from '../theme/motion';
import { MAP_CONTROL_SIZE } from './MapControlButton';
import { PressableScale } from './PressableScale';

const FADE_MS = 180;
const NEVER = () => () => undefined;

/**
 * Shown while the map is turned from north: its needle keeps pointing north as the map turns, and
 * pressing it turns the map back. Placed with the page's other map buttons.
 */
export function MapCompassButton() {
  const store = useContext(MapBearingContext);
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { reducedMotionActive } = useAppSettings();
  const turned = useSyncExternalStore(store?.subscribe ?? NEVER, () => (store ? isTurned(store.get()) : false));
  const [mounted, setMounted] = useState(turned);
  if (turned && !mounted) setMounted(true);
  const [needle] = useState(() => new Animated.Value(-(store?.get() ?? 0)));
  const [presence] = useState(() => new Animated.Value(0));

  // Straight from the map's own turning, with no render in between.
  useEffect(() => {
    if (!store) return undefined;
    const follow = () => needle.setValue(-store.get());
    follow();
    return store.subscribe(follow);
  }, [needle, store]);

  useEffect(() => {
    const duration = reducedMotionActive ? 0 : FADE_MS;
    const fade = Animated.timing(presence, { toValue: turned ? 1 : 0, duration, easing: Easing.out(Easing.quad), useNativeDriver });
    fade.start();
    const gone = turned ? null : setTimeout(() => setMounted(false), duration);
    return () => {
      fade.stop();
      if (gone) clearTimeout(gone);
    };
  }, [presence, reducedMotionActive, turned]);

  if (!store || !mounted) return null;
  return (
    <Animated.View pointerEvents={turned ? 'auto' : 'none'} style={{ opacity: presence, transform: [{ scale: presence.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }}>
      <PressableScale accessibilityHint="Turns the map back to north" accessibilityLabel="Face north" accessibilityRole="button" onPress={store.reset} style={styles.button} testID="map-compass">
        <Animated.View style={{ transform: [{ rotate: needle.interpolate({ inputRange: [-360, 360], outputRange: ['-360deg', '360deg'] }) }] }}>
          <Svg height={28} viewBox="0 0 28 28" width={28}>
            <Path d="M14 2 L19 14 L9 14 Z" fill={NORTH_RED} />
            <Path d="M14 26 L19 14 L9 14 Z" fill={colors.mutedInk} />
          </Svg>
        </Animated.View>
      </PressableScale>
    </Animated.View>
  );
}

/** A compass needle's usual red end. */
const NORTH_RED = '#D93025';

const createStyles = (colors: Palette) => StyleSheet.create({
  // MapControlButton's size and shadow, so it looks like the map's other buttons.
  button: {
    width: MAP_CONTROL_SIZE,
    height: MAP_CONTROL_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: MAP_CONTROL_SIZE / 2,
    backgroundColor: colors.mapControl,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 4,
  },
});
