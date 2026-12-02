import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { typography } from '../theme/typography';
import { Icon } from './Icon';

const SHIFT_MS = 160;
const DROP_MS = 140;
const ROW_HEIGHT = 54;

type ReorderListProps<Item extends string> = {
  items: readonly Item[];
  /** Beside an item's name. */
  icon: (item: Item) => ReactNode;
  /** Told the new order once a row is dropped in another place. */
  onReorder: (items: Item[], moved: Item) => void;
  testPrefix: string;
};

/** `items` with the one at `from` moved to `to`. */
export function reordered<Item>(items: readonly Item[], from: number, to: number): Item[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(Math.max(0, Math.min(items.length - 1, to)), 0, moved);
  return next;
}

/**
 * A ranked list: hold a row's handle (three lines) and the whole row comes along, the others making
 * room as it passes. Screen readers move a row with the handle's up and down actions.
 */
export function ReorderList<Item extends string>({ items, icon, onReorder, testPrefix }: ReorderListProps<Item>) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { reducedMotionActive } = useAppSettings();
  const [dragging, setDragging] = useState<Item | null>(null);
  // How far each row is from its place in the list, for as long as one is being dragged.
  const [offsets] = useState(() => new Map<Item, Animated.Value>());
  const offsetOf = (item: Item) => {
    const known = offsets.get(item);
    if (known) return known;
    const value = new Animated.Value(0);
    offsets.set(item, value);
    return value;
  };
  const rowHeight = useRef(ROW_HEIGHT);
  // A new order puts every row in its place.
  useLayoutEffect(() => {
    for (const value of offsets.values()) {
      value.stopAnimation();
      value.setValue(0);
    }
  }, [items, offsets]);

  return (
    <View>
      {items.map((item, index) => (
        <Animated.View
          key={item}
          onLayout={({ nativeEvent }) => { if (nativeEvent.layout.height > 0) rowHeight.current = nativeEvent.layout.height; }}
          style={[styles.row, dragging === item && styles.rowDragging, { transform: [{ translateY: offsetOf(item) }] }]}
          testID={`${testPrefix}-rank-${index + 1}`}
        >
          <Text style={styles.number}>{index + 1}</Text>
          {icon(item)}
          <Text numberOfLines={1} style={styles.name}>{item}</Text>
          <DragHandle
            label={item}
            onDrag={(dy) => {
              const to = Math.max(0, Math.min(items.length - 1, index + Math.round(dy / rowHeight.current)));
              // The row itself stays within the list.
              offsetOf(item).setValue(Math.max(-index * rowHeight.current, Math.min((items.length - 1 - index) * rowHeight.current, dy)));
              items.forEach((other, place) => {
                if (other === item) return;
                const shift = place > index && place <= to ? -rowHeight.current : place < index && place >= to ? rowHeight.current : 0;
                Animated.timing(offsetOf(other), { toValue: shift, duration: reducedMotionActive ? 0 : SHIFT_MS, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
              });
              return to;
            }}
            onDrop={(to) => {
              Animated.timing(offsetOf(item), { toValue: (to - index) * rowHeight.current, duration: reducedMotionActive ? 0 : DROP_MS, easing: Easing.out(Easing.quad), useNativeDriver: false }).start(() => {
                setDragging(null);
                if (to !== index) onReorder(reordered(items, index, to), item);
              });
            }}
            onGrab={() => setDragging(item)}
            onStep={(step) => {
              const to = index + step;
              if (to >= 0 && to < items.length) onReorder(reordered(items, index, to), item);
            }}
            place={index}
            color={colors.mutedInk}
            testID={`${testPrefix}-drag-${item}`}
          />
        </Animated.View>
      ))}
    </View>
  );
}

/** `onDrag` answers which place the row would drop into. */
function DragHandle({ color, label, onDrag, onDrop, onGrab, onStep, place, testID }: {
  color: string;
  label: string;
  onDrag: (dy: number) => number;
  onDrop: (to: number) => void;
  onGrab: () => void;
  onStep: (step: -1 | 1) => void;
  place: number;
  testID: string;
}) {
  const styles = useThemedStyles(createStyles);
  // The drag under way goes on with the list as it is, whatever re-renders meanwhile.
  const latest = useRef({ onDrag, onDrop, onGrab, place });
  useLayoutEffect(() => {
    latest.current = { onDrag, onDrop, onGrab, place };
  });
  const target = useRef(place);
  // Made once and kept: a new responder mid-drag would lose the gesture. Its handlers read the refs
  // only when the rider's finger moves, never while rendering.
  // eslint-disable-next-line react-hooks/refs -- the refs are read in the handlers, not here
  const [responder] = useState(() => PanResponder.create({
    // The handle takes the touch at once and keeps it, so the page under it doesn't scroll away.
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      target.current = latest.current.place;
      latest.current.onGrab();
    },
    onPanResponderMove: (_, gesture) => {
      target.current = latest.current.onDrag(gesture.dy);
    },
    onPanResponderRelease: () => latest.current.onDrop(target.current),
    onPanResponderTerminate: () => latest.current.onDrop(target.current),
  }));
  return (
    <View
      {...responder.panHandlers}
      accessibilityActions={[{ name: 'decrement', label: 'Move up' }, { name: 'increment', label: 'Move down' }]}
      accessibilityLabel={`Reorder ${label}`}
      accessibilityRole="adjustable"
      accessibilityValue={{ text: `Number ${place + 1}` }}
      accessible={true}
      onAccessibilityAction={({ nativeEvent }) => onStep(nativeEvent.actionName === 'decrement' ? -1 : 1)}
      style={styles.handle}
      testID={testID}
    >
      <Icon color={color} name="drag" size={24} />
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  row: { minHeight: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 15, paddingRight: 4, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface },
  rowDragging: { zIndex: 2, borderBottomColor: 'transparent', shadowColor: colors.shadow, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 10, elevation: 8 },
  number: { minWidth: 18, color: colors.mutedInk, textAlign: 'center', ...typography.metadata },
  name: { minWidth: 0, flex: 1, color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  // `touchAction` is the web's: a finger on the handle drags the row instead of scrolling the page.
  handle: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', ...(Platform.OS === 'web' ? { touchAction: 'none', cursor: 'grab' } : null) } as ViewStyle,
});
