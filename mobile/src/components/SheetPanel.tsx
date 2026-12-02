import { createContext, memo, use, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type ViewProps } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useAppSettings, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { useNativeDriver } from '../theme/motion';
import { SHEET_CLOSE_MS, SHEET_OPEN_MS } from '../theme/sheetMotion';

/** The open sheet's animation: 0 below the screen, 1 in place. */
type Sheet = { progress: Animated.Value; onMeasured: () => void };
const SheetContext = createContext<Sheet | null>(null);
/** Set inside a SheetPresence: whether its sheet is open, and what to do once it has dropped away. */
const PresenceContext = createContext<{ open: boolean; onClosed: () => void } | null>(null);

// Sheets on their way down. iOS closes a popup opened over one of them along with it, so anything
// else that pops up waits for them.
const closing = new Set<symbol>();
const waiting = new Set<() => void>();
function settle(sheet: symbol): void {
  if (closing.delete(sheet) && closing.size === 0) [...waiting].forEach((resume) => resume());
}

/** Whether a popup that's asked for can show: true once no bottom sheet is still dropping away. */
export function useSheetsClosed(asked: boolean): boolean {
  const [ready, setReady] = useState(false);
  if (!asked && ready) setReady(false);
  useEffect(() => {
    if (!asked) return undefined;
    const show = () => setReady(true);
    waiting.add(show);
    if (closing.size === 0) show();
    return () => {
      waiting.delete(show);
    };
  }, [asked]);
  return asked && ready;
}

/** What a sheet showed stays as it was while it drops away, though what opened it is gone. */
const Held = memo(function Held({ children }: { children: ReactNode; open: boolean }) {
  return children;
}, (_, next) => !next.open);

type SheetModalProps = {
  /** Drawn over the dimmed page behind the panel, like the vehicle a sheet is about. */
  backdrop?: ReactNode;
  backdropLabel?: string;
  backdropTestID: string;
  /** Holds one SheetPanel. */
  children: ReactNode;
  onClose: () => void;
  visible: boolean;
};

/**
 * A popup from the bottom of the screen: the page behind dims all the way to its edges while the
 * panel slides up from below the screen, and both go back the same way. With reduced motion both
 * are simply there, then gone.
 */
export function SheetModal({ backdrop, backdropLabel = 'Close', backdropTestID, children, onClose, visible }: SheetModalProps) {
  const styles = useThemedStyles(createStyles);
  const { reducedMotionActive } = useAppSettings();
  const presence = use(PresenceContext);
  const asked = visible && (presence?.open ?? true);
  const open = useSheetsClosed(asked);
  const still = reducedMotionActive || SHEET_CLOSE_MS === 0;
  const [progress] = useState(() => new Animated.Value(0));
  const [id] = useState(() => Symbol('sheet'));
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open && !still);
  }
  const [measured, setMeasured] = useState(false);
  const shown = open || leaving;
  if (!shown && measured) setMeasured(false);
  const onClosed = presence?.onClosed;

  useEffect(() => {
    if (!open || (!measured && !still)) return undefined;
    if (still) {
      progress.setValue(1);
      return undefined;
    }
    // Eased to a stop rather than sprung: an overshoot would lift the sheet off the screen's edge.
    const animation = Animated.timing(progress, { toValue: 1, duration: SHEET_OPEN_MS, easing: Easing.out(Easing.cubic), useNativeDriver });
    // Not stopped when it closes: that animation takes the value over, and a stop here would end it.
    animation.start();
    return undefined;
  }, [measured, open, progress, still]);

  // Before paint and other popups' effects, so they see this one is still on its way.
  useLayoutEffect(() => {
    if (!leaving) return undefined;
    closing.add(id);
    const animation = Animated.timing(progress, { toValue: 0, duration: SHEET_CLOSE_MS, easing: Easing.in(Easing.cubic), useNativeDriver });
    animation.start(() => setLeaving(false));
    return () => {
      animation.stop();
      settle(id);
    };
  }, [id, leaving, progress]);

  const gone = !asked && !shown;
  useEffect(() => {
    if (!gone) return;
    progress.setValue(0);
    onClosed?.();
  }, [gone, onClosed, progress]);

  const [sheet] = useState<Sheet>(() => ({ progress, onMeasured: () => setMeasured(true) }));
  return (
    <Modal animationType="none" navigationBarTranslucent={true} onRequestClose={onClose} statusBarTranslucent={true} transparent={true} visible={shown}>
      <View pointerEvents={open ? 'auto' : 'none'} style={styles.viewport}>
        <Animated.View style={[styles.scrim, { opacity: progress }]}>
          <Pressable accessibilityLabel={backdropLabel} onPress={onClose} style={styles.fill} testID={backdropTestID}>{backdrop}</Pressable>
        </Animated.View>
        <SheetContext value={sheet}>
          <Held open={asked}>{children}</Held>
        </SheetContext>
      </View>
    </Modal>
  );
}

/** Keeps a sheet that's mounted only while it's open on screen until it has dropped away. */
export function SheetPresence({ children }: { children: ReactNode }) {
  const open = children != null && children !== false;
  const [held, setHeld] = useState<ReactNode>(null);
  if (open && held !== children) setHeld(children);
  const [onClosed] = useState(() => () => setHeld(null));
  return <PresenceContext value={{ open, onClosed }}>{open ? children : held}</PresenceContext>;
}

/** Room between a panel's content and Android's navigation bar, which the sheet reaches under. */
const BOTTOM_GAP = 12;

/** A SheetModal's panel. */
export function SheetPanel({ children, onLayout, style, ...rest }: ViewProps) {
  const sheet = use(SheetContext);
  const insets = use(SafeAreaInsetsContext);
  const { height: screenHeight } = useWindowDimensions();
  // Moved by exactly its own height, so it starts right below the screen's edge.
  const [height, setHeight] = useState<number | null>(null);
  const measured = useRef(false);
  const measure = (event: LayoutChangeEvent) => {
    onLayout?.(event);
    setHeight(event.nativeEvent.layout.height);
    if (measured.current) return;
    measured.current = true;
    sheet?.onMeasured();
  };
  const [fallback] = useState(() => new Animated.Value(1));
  const progress = sheet?.progress ?? fallback;
  const below = height ?? screenHeight;
  const translateY = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [below, 0] }), [below, progress]);
  const padding = StyleSheet.flatten(style)?.paddingBottom;
  const inset = insets?.bottom ? insets.bottom + (Platform.OS === 'android' ? BOTTOM_GAP : 0) : 0;
  return (
    <Animated.View {...rest} onLayout={measure} style={[style, typeof padding === 'number' && inset > padding && { paddingBottom: inset }, { transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  viewport: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.scrim },
  fill: { flex: 1 },
});
