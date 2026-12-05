import { useState } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';

import { useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { typography } from '../theme/typography';

type StepSliderProps = {
  /** Read aloud with the value, e.g. "Walking". */
  accessibilityLabel: string;
  /** How many stops along the track. */
  count: number;
  value: number;
  /** Called with each stop the thumb reaches while dragging, and where a tap lands. */
  onChange: (index: number) => void;
  /** Words for a stop, for screen readers ("Up to 15 minutes"). */
  describe: (index: number) => string;
  /** Under each end of the track: "Less", "Any amount". */
  ends: readonly [string, string];
  testID?: string;
};

const THUMB = 28;

/**
 * A slider that snaps to a few stops: drag the thumb or tap along the track. Screen readers adjust
 * it a stop at a time.
 */
export function StepSlider({ accessibilityLabel, count, describe, ends, onChange, testID, value }: StepSliderProps) {
  const styles = useThemedStyles(createStyles);
  const [width, setWidth] = useState(0);
  const last = Math.max(1, count - 1);
  const track = Math.max(0, width - THUMB);
  const at = (index: number) => (track * index) / last;

  const pick = (event: GestureResponderEvent) => {
    if (track <= 0) return;
    const index = Math.max(0, Math.min(last, Math.round(((event.nativeEvent.locationX - THUMB / 2) / track) * last)));
    if (index !== value) onChange(index);
  };

  return (
    <View>
      <View
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="adjustable"
        accessibilityValue={{ text: describe(value) }}
        accessible={true}
        onAccessibilityAction={({ nativeEvent }) => {
          const next = nativeEvent.actionName === 'increment' ? Math.min(last, value + 1) : Math.max(0, value - 1);
          if (next !== value) onChange(next);
        }}
        onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={pick}
        onResponderMove={pick}
        onResponderTerminationRequest={() => false}
        onStartShouldSetResponder={() => true}
        style={styles.area}
        testID={testID}
      >
        {/* Children don't take touches, so locationX is always along the whole track. */}
        <View pointerEvents="none" style={styles.rail}>
          <View style={[styles.fill, { width: at(value) }]} />
        </View>
        {Array.from({ length: count }, (_, index) => (
          <View key={index} pointerEvents="none" style={[styles.tick, index <= value && styles.tickOn, { left: at(index) + THUMB / 2 - 3 }]} />
        ))}
        <View pointerEvents="none" style={[styles.thumb, { left: at(value) }]} />
      </View>
      <View style={styles.ends}>
        <Text style={styles.endText}>{ends[0]}</Text>
        <Text style={styles.endText}>{ends[1]}</Text>
      </View>
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  area: { height: 44, justifyContent: 'center' },
  rail: { height: 6, marginHorizontal: THUMB / 2, overflow: 'hidden', borderRadius: 3, backgroundColor: colors.border },
  fill: { height: 6, backgroundColor: colors.primary },
  tick: { position: 'absolute', top: 19, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.mutedInk, opacity: 0.45 },
  tickOn: { backgroundColor: colors.onPrimary, opacity: 0.9 },
  thumb: {
    position: 'absolute', top: 8, width: THUMB, height: THUMB, borderRadius: THUMB / 2, borderWidth: 3, borderColor: colors.primary,
    backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.16, shadowRadius: 4, elevation: 3,
  },
  ends: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  endText: { color: colors.mutedInk, ...typography.metadata },
});
