import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { PopOnActivate, useNativeDriver } from '../theme/motion';
import { SHEET_CLOSE_MS } from '../theme/sheetMotion';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';

type MapControlButtonProps = {
  accessibilityLabel: string;
  /** Working (a refresh under way): its glyph turns until it's done. */
  busy?: boolean;
  /** Back is a plain chevron; every other control fills its glyph when selected. */
  icon: IconName;
  onPress: () => void;
  /** Shown as on (the map is following the rider, the route is framed). */
  selected?: boolean;
  /** The save star: gold when saved, with a pop. */
  variant?: 'default' | 'save';
  /** Colors the saved star its route's way: filled in `onColor` on a `color` button. Unsaved, it's the usual outline. */
  tint?: { color: string; onColor: string };
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

const TURN_MS = 800;

/** Turns while `active`, finishing the turn it's on once it's not. */
function Turning({ active, children }: { active: boolean; children: ReactNode }) {
  const { reducedMotionActive } = useAppSettings();
  const [turn] = useState(() => new Animated.Value(0));
  const turning = useRef(false);
  const wanted = useRef(active);
  const moves = !reducedMotionActive && SHEET_CLOSE_MS > 0;
  useEffect(() => {
    wanted.current = active && moves;
    if (!wanted.current || turning.current) return;
    const once = () => {
      turn.setValue(0);
      turning.current = wanted.current;
      if (!turning.current) return;
      Animated.timing(turn, { toValue: 1, duration: TURN_MS, easing: Easing.linear, useNativeDriver }).start(({ finished }) => {
        if (finished) once();
        else turning.current = false;
      });
    };
    once();
  }, [active, moves, turn]);
  useEffect(() => () => {
    wanted.current = false;
    turn.stopAnimation();
  }, [turn]);
  return <Animated.View style={{ opacity: active && reducedMotionActive ? 0.4 : 1, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>{children}</Animated.View>;
}

/**
 * The round floating button every map page uses, so Back, Save, Locate and Fit look and behave
 * the same everywhere. Pages lay them out the same way too: Back alone at top left, and a column
 * at top right of Save, then Locate, then Fit route.
 */
export function MapControlButton({ accessibilityLabel, busy, icon, onPress, selected = false, style, testID, tint, variant = 'default' }: MapControlButtonProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const saved = variant === 'save' && selected;
  const glyphColor = saved ? (tint ? tint.onColor : colors.highlightInk) : colors.primary;
  const glyph = <Icon color={glyphColor} filled={selected} name={icon} size={icon === 'back' ? 26 : 22} />;
  return (
    <PressableScale
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={icon === 'back' ? undefined : { selected, ...(busy !== undefined ? { busy } : {}) }}
      onPress={onPress}
      style={[styles.button, selected && (saved ? styles.saved : styles.selected), saved && tint ? { backgroundColor: tint.color } : null, style]}
      testID={testID}
    >
      {variant === 'save' ? <PopOnActivate active={selected}>{glyph}</PopOnActivate> : busy !== undefined ? <Turning active={busy}>{glyph}</Turning> : glyph}
    </PressableScale>
  );
}

export const MAP_CONTROL_SIZE = 46;

const createStyles = (colors: Palette) => StyleSheet.create({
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
  selected: { backgroundColor: colors.blueSoft },
  saved: { backgroundColor: colors.highlightSoft },
});
