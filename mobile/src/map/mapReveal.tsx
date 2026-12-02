import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';

import { useAppSettings } from '../theme/AppSettings';
import { useNativeDriver } from '../theme/motion';

/** After loading, long enough for the first framing to be drawn. */
const PAINT_MS = 150;
/** The longest a loaded map waits for what it's framed by (the rider's fix, live vehicles). */
const SETTLE_MAX_MS = 1200;
/** A map that never says it loaded (no connection) is shown as it is. */
const LOAD_MAX_MS = 2500;
const FADE_MS = 180;

/**
 * A map stays covered by its own land color until its camera is where it should be, so a page never
 * shows it moving into place. `settling`: what frames it is still on its way.
 */
export function useMapReveal(settling: boolean, onShown?: () => void): { shown: boolean; shownRef: RefObject<boolean>; setReady: () => void } {
  const [ready, setIsReady] = useState(false);
  const [shown, setShown] = useState(false);
  const shownRef = useRef(false);
  const latestOnShown = useRef(onShown);
  useEffect(() => {
    latestOnShown.current = onShown;
  });
  useEffect(() => {
    if (shown) return undefined;
    const timer = setTimeout(() => {
      shownRef.current = true;
      setShown(true);
      latestOnShown.current?.();
    }, !ready ? LOAD_MAX_MS : settling ? SETTLE_MAX_MS : PAINT_MS);
    return () => clearTimeout(timer);
  }, [ready, settling, shown]);
  const setReady = useCallback(() => setIsReady(true), []);
  return { shown, shownRef, setReady };
}

/** The land-colored cover itself, fading away once the map is shown. */
export function MapCover({ color, shown }: { color: string; shown: boolean }) {
  const { reducedMotionActive } = useAppSettings();
  const [opacity] = useState(() => new Animated.Value(1));
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!shown) return undefined;
    const fade = Animated.timing(opacity, { toValue: 0, duration: reducedMotionActive ? 0 : FADE_MS, easing: Easing.out(Easing.quad), useNativeDriver });
    fade.start(({ finished }) => {
      if (finished) setGone(true);
    });
    return () => fade.stop();
  }, [opacity, reducedMotionActive, shown]);
  if (gone) return null;
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity }]} testID="map-cover" />;
}
