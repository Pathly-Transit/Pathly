import { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, PanResponder, Pressable, StyleSheet, View } from 'react-native';

import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { fontFamilies } from '../theme/typography';
import { FitText } from './FitText';

const HEIGHT = 46;
/** With the platform signs' names over the last stops. */
const SIGNED_HEIGHT = 62;
const PADDING = 4;
/** A gentle swipe across the switch this far (pt) changes direction, as a tap on the other side does. */
const SWIPE_THRESHOLD = 12;
/** A quick flick changes direction even when shorter (points per ms). */
const FLICK_VELOCITY = 0.15;

type DirectionSwitchProps = {
  /** 0 is the left side, 1 the right. */
  activeIndex: number;
  color: string;
  /** Each side's destination, shown on it. */
  labels: readonly [string, string];
  /** What the platform signs call each side, shown large with its destination under it; null where there's no sign. */
  signs?: readonly [string | null, string | null];
  onChange: (index: number) => void;
  /** The chosen side's text, when the screen already picked one for this line color. */
  textColor?: string;
};

/** Dark text on light line colors (the N/Q/R's yellow), white on the rest. */
function textOn(color: string, light: string, dark: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return light;
  const value = parseInt(match[1]!, 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 170 ? dark : light;
}

/**
 * A line's two directions as one wide oval: each half names a destination, and the knob, in the
 * line's color, glides under the chosen one. Tap a side or swipe across the switch.
 */
export function DirectionSwitch({ activeIndex, color, labels, onChange, signs, textColor }: DirectionSwitchProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { reducedMotionActive } = useAppSettings();
  const [width, setWidth] = useState(0);
  const [position] = useState(() => new Animated.Value(activeIndex));
  const height = signs?.some(Boolean) ? SIGNED_HEIGHT : HEIGHT;
  const half = Math.max(0, (width - PADDING * 2) / 2);

  useEffect(() => {
    if (reducedMotionActive) {
      position.setValue(activeIndex);
      return;
    }
    // One smooth glide, no overshoot.
    Animated.timing(position, { toValue: activeIndex, duration: 260, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }).start();
  }, [activeIndex, position, reducedMotionActive]);

  // A sideways swipe anywhere on the switch drags the knob along and picks the side it points to.
  // It claims the drag before the page's scroller (capture), even at a slight angle, and keeps it.
  const swipe = useMemo(() => {
    const settle = () => Animated.spring(position, { toValue: activeIndex, speed: 18, bounciness: 4, useNativeDriver: true }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, gesture) => Math.abs(gesture.dx) > 6 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 0.7,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, gesture) => {
        if (half > 0) position.setValue(Math.min(1, Math.max(0, activeIndex + gesture.dx / half)));
      },
      onPanResponderRelease: (_, gesture) => {
        const target = gesture.dx >= SWIPE_THRESHOLD || gesture.vx > FLICK_VELOCITY ? 1 : gesture.dx <= -SWIPE_THRESHOLD || gesture.vx < -FLICK_VELOCITY ? 0 : activeIndex;
        if (target !== activeIndex) onChange(target);
        else settle();
      },
      onPanResponderTerminate: settle,
    });
  }, [activeIndex, half, onChange, position]);

  const translateX = position.interpolate({ inputRange: [0, 1], outputRange: [0, half], extrapolate: 'clamp' });
  const selectedText = textColor ?? textOn(color, colors.white, '#111111');

  return (
    <View
      {...swipe.panHandlers}
      accessibilityRole="radiogroup"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.track, { height, borderRadius: height / 2 }]}
      testID="route-direction-switch"
    >
      {half > 0 ? <Animated.View pointerEvents="none" style={[styles.knob, { width: half, height: height - PADDING * 2, borderRadius: (height - PADDING * 2) / 2, backgroundColor: color, transform: [{ translateX }] }]} /> : null}
      {labels.map((label, index) => {
        const selected = index === activeIndex;
        const sign = signs?.[index] ?? null;
        const textStyle = { color: selected ? selectedText : colors.mutedInk };
        return (
          <Pressable
            key={index}
            accessibilityLabel={`Show ${sign ? `${sign}, ${label}` : label} predictions`}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(index)}
            style={[styles.side, { height: height - PADDING * 2 }]}
            testID={`route-direction-switch-${index}`}
          >
            {sign ? <FitText minimumScale={0.5} style={[styles.label, textStyle]} testID={selected ? 'route-detail-sign' : undefined}>{sign}</FitText> : null}
            <FitText minimumScale={0.5} style={[sign ? styles.lastStop : styles.label, textStyle]} testID={selected ? 'route-detail-destination' : undefined}>
              {label}
            </FitText>
          </Pressable>
        );
      })}
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  track: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    padding: PADDING,
    backgroundColor: colors.surfaceMuted,
  },
  knob: {
    position: 'absolute',
    top: PADDING,
    left: PADDING,
  },
  side: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  label: {
    fontFamily: fontFamilies.extraBold,
    fontSize: 16,
    textAlign: 'center',
  },
  lastStop: {
    fontFamily: fontFamilies.bold,
    fontSize: 12,
    textAlign: 'center',
  },
});
