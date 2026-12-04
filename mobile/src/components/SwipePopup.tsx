import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, PanResponder, Pressable, StyleSheet, View } from 'react-native';

import { useAppSettings, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { useNativeDriver } from '../theme/motion';
import { radii } from '../theme/shape';
import { useSheetsClosed } from './SheetPanel';

/** How far a drag must go (in any direction) to throw the popup away, or how fast. */
const SWIPE_DISTANCE = 80;
const SWIPE_VELOCITY = 0.55;
/** Moving back toward the middle at least this fast at release means "keep it". */
const RETURN_VELOCITY = 0.05;
/** How far a thrown popup flies before it's gone: past any phone's edge. */
const THROW_DISTANCE = 900;
/** Dragged this far, it has faded all the way. */
const FADE_DISTANCE = 420;

/**
 * Where a released drag throws the popup, or null to spring it back: any direction counts, along
 * the way the drag went. A drag pulled back toward the middle before letting go stays, however far
 * it went first.
 */
export function swipeDismissTarget(dx: number, dy: number, vx = 0, vy = 0): { x: number; y: number } | null {
  const distance = Math.hypot(dx, dy);
  const speed = Math.hypot(vx, vy);
  // Heading back toward the middle: the rider changed their mind.
  if (distance > 0 && speed >= RETURN_VELOCITY && (dx * vx + dy * vy) / distance < -RETURN_VELOCITY) return null;
  const outward = distance > 0 ? (dx * vx + dy * vy) / distance : speed;
  if (distance < SWIPE_DISTANCE && outward < SWIPE_VELOCITY) return null;
  // A quick flick goes where it was flicked; a slow drag goes where it was dragged.
  const [x, y] = speed >= SWIPE_VELOCITY ? [vx, vy] : [dx, dy];
  const length = Math.hypot(x, y) || 1;
  return { x: (x / length) * THROW_DISTANCE, y: (y / length) * THROW_DISTANCE };
}

/** How long the throw takes so it leaves at the speed it was let go (px per ms), eased to a stop. */
export function throwDuration(distance: number, speed: number): number {
  // An ease-out cubic starts at 3x its average speed.
  return Math.round(Math.min(360, Math.max(180, (3 * distance) / Math.max(speed, 0.1))));
}

type SwipePopupProps = {
  children: ReactNode;
  /** Swiped away in any direction, the overlay tapped, or Back pressed. */
  onDismiss: () => void;
  testID: string;
  visible?: boolean;
};

/**
 * The app's small popups (feedback, tips, reminders): a card centered over a dimmed overlay. It
 * follows the finger in any direction, tilting a little and fading as it goes; let go far or fast
 * enough and it's thrown off at that speed, pulled back toward the middle and it springs home. It
 * can be caught again while it springs back. Taps inside still reach its buttons.
 */
export function SwipePopup({ children, onDismiss, testID, visible = true }: SwipePopupProps) {
  const styles = useThemedStyles(createStyles);
  const { reducedMotionActive } = useAppSettings();
  const [offset] = useState(() => new Animated.ValueXY({ x: 0, y: 0 }));
  // Where the card is, read when a drag starts so a card caught mid-spring doesn't jump.
  const position = useRef({ x: 0, y: 0 });
  const start = useRef({ x: 0, y: 0 });
  const thrown = useRef(false);
  useEffect(() => {
    const id = offset.addListener((value) => { position.current = value; });
    return () => offset.removeListener(id);
  }, [offset]);
  // Shown again (the same popup reused), it starts back in the middle.
  useEffect(() => {
    if (!visible) return;
    thrown.current = false;
    offset.setValue({ x: 0, y: 0 });
  }, [offset, visible]);

  const responder = useMemo(() => {
    const springHome = () => Animated.spring(offset, { toValue: { x: 0, y: 0 }, speed: 16, bounciness: 6, useNativeDriver }).start();
    return PanResponder.create({
      // A tap still reaches the buttons; only a real drag moves the popup.
      onMoveShouldSetPanResponder: (_event, gesture) => !thrown.current && (Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6),
      onPanResponderGrant: () => {
        offset.stopAnimation();
        start.current = { ...position.current };
      },
      onPanResponderMove: (_event, gesture) => offset.setValue({ x: start.current.x + gesture.dx, y: start.current.y + gesture.dy }),
      onPanResponderRelease: (_event, gesture) => {
        const dx = start.current.x + gesture.dx;
        const dy = start.current.y + gesture.dy;
        const target = swipeDismissTarget(dx, dy, gesture.vx, gesture.vy);
        if (!target) {
          springHome();
          return;
        }
        thrown.current = true;
        if (reducedMotionActive) {
          onDismiss();
          return;
        }
        const remaining = Math.hypot(target.x - dx, target.y - dy);
        Animated.timing(offset, {
          toValue: target,
          duration: throwDuration(remaining, Math.hypot(gesture.vx, gesture.vy)),
          easing: Easing.out(Easing.cubic),
          useNativeDriver,
        }).start(() => onDismiss());
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderTerminate: springHome,
    });
  }, [offset, onDismiss, reducedMotionActive]);
  // Fades and tilts as it's dragged away, whichever way.
  const distance = Animated.add(Animated.multiply(offset.x, offset.x), Animated.multiply(offset.y, offset.y));
  const fade = distance.interpolate({ inputRange: [0, FADE_DISTANCE * FADE_DISTANCE], outputRange: [1, 0], extrapolate: 'clamp' });
  const tilt = offset.x.interpolate({ inputRange: [-300, 0, 300], outputRange: ['-8deg', '0deg', '8deg'], extrapolate: 'clamp' });

  const shown = useSheetsClosed(visible);
  return (
    <Modal animationType="fade" onRequestClose={onDismiss} statusBarTranslucent={true} transparent={true} visible={shown}>
      <View style={styles.center}>
        <Pressable accessibilityLabel="Close" accessibilityRole="button" onPress={onDismiss} style={styles.overlay} testID={`${testID}-overlay`} />
        <Animated.View
          accessibilityHint="Swipe away to close"
          accessibilityViewIsModal={true}
          style={[styles.card, { opacity: fade, transform: [...offset.getTranslateTransform(), { rotate: tilt }] }]}
          testID={testID}
          {...responder.panHandlers}
        >
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.scrim },
  card: {
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 14,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 10,
  },
});
