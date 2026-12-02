import { memo, useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native';

import { useAppSettings } from '../theme/AppSettings';
import { useNativeDriver } from '../theme/motion';
import { SHEET_CLOSE_MS } from '../theme/sheetMotion';

const OPEN_MS = 260;
const CLOSE_MS = 200;
const FADE_OUT_MS = 110;
const FADE_IN_MS = 190;

/** Whether things move at all: not with reduced motion (nor under Jest, which waits on no animation). */
function useMoves(): boolean {
  const { reducedMotionActive } = useAppSettings();
  return !reducedMotionActive && SHEET_CLOSE_MS > 0;
}

/** Content that slides open downward and closed again, moving what's below it along. Its children show only while open. */
export function Collapsible({ children, durationMs, fadeAfter = 0, open }: {
  children: ReactNode;
  /** How long opening and closing take, when not the usual. */
  durationMs?: number;
  /** The share of the opening that passes before the content starts to fade in. */
  fadeAfter?: number;
  open: boolean;
}) {
  const moves = useMoves();
  const [progress] = useState(() => new Animated.Value(open ? 1 : 0));
  const [mounted, setMounted] = useState(open);
  // Fully open, it's as tall as its content, whatever that becomes.
  const [settled, setSettled] = useState(open);
  const [height, setHeight] = useState<number | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setSettled(open && !moves);
    if (open) setMounted(true);
    else if (!moves) setMounted(false);
  }

  useEffect(() => {
    if (!moves) {
      progress.setValue(open ? 1 : 0);
      return undefined;
    }
    if (!mounted || height === null) return undefined;
    const animation = Animated.timing(progress, { toValue: open ? 1 : 0, duration: durationMs ?? (open ? OPEN_MS : CLOSE_MS), easing: Easing.inOut(Easing.cubic), useNativeDriver: false });
    animation.start(({ finished }) => {
      if (!finished) return;
      if (open) setSettled(true);
      else {
        setMounted(false);
        setHeight(null);
      }
    });
    return () => animation.stop();
    // The content's height is read as it opens or closes; changing it alone starts nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationMs, height === null, mounted, moves, open, progress]);

  if (!mounted) return null;
  return (
    <Animated.View style={settled ? undefined : { overflow: 'hidden', height: progress.interpolate({ inputRange: [0, 1], outputRange: [0, height ?? 0] }), opacity: fadeAfter > 0 ? progress.interpolate({ inputRange: [fadeAfter, 1], outputRange: [0, 1], extrapolate: 'clamp' }) : progress }}>
      <View onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)} style={settled ? undefined : { flexShrink: 0 }}>{children}</View>
    </Animated.View>
  );
}

/** Keeps showing what it last did while frozen. */
const Frozen = memo(function Frozen({ children }: { children: ReactNode; frozen: boolean }) {
  return children;
}, (_, next) => next.frozen);

/** Fades what it shows out, and the new in, each time `swapKey` changes; other updates show at once. */
export function FadeSwap({ children, style, swapKey }: { children: ReactNode; style?: StyleProp<ViewStyle>; swapKey: string }) {
  const moves = useMoves();
  const [opacity] = useState(() => new Animated.Value(1));
  const [shownKey, setShownKey] = useState(swapKey);
  if (!moves && shownKey !== swapKey) setShownKey(swapKey);
  const leaving = moves && shownKey !== swapKey;

  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: leaving ? 0 : 1, duration: leaving ? FADE_OUT_MS : FADE_IN_MS, easing: Easing.inOut(Easing.quad), useNativeDriver });
    fade.start(({ finished }) => {
      if (finished && leaving) setShownKey(swapKey);
    });
    return () => fade.stop();
  }, [leaving, opacity, swapKey]);

  return <Animated.View style={[style, { opacity }]}><Frozen frozen={leaving}>{children}</Frozen></Animated.View>;
}
