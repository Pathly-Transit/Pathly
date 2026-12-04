import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import type { BeanMood } from '../avatars/beanAvatar';
import { useAppSettings, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { useNativeDriver } from '../theme/motion';
import { radii } from '../theme/shape';
import { fontFamilies, typography } from '../theme/typography';
import { Icon } from './Icon';
import { Mascot } from './Mascot';
import { PressableScale } from './PressableScale';
import { SwipePopup } from './SwipePopup';

export { swipeDismissTarget } from './SwipePopup';

const STARS = [1, 2, 3, 4, 5] as const;
/** Long enough to see the stars fill before the next question. */
const AFTER_RATING_MS = 650;

/** The Pathling's face for a rating: none yet, then glad, fine or sorry. */
export function ratingMood(stars: number | null): BeanMood {
  if (stars === null) return 'own';
  if (stars >= 4) return 'happy';
  return stars === 3 ? 'curious' : 'sad';
}

const thanks = (stars: number) => (stars >= 4 ? { title: 'Thank you!', body: 'Anything you would change?' }
  : stars === 3 ? { title: 'Thanks!', body: 'What would make it better?' }
  : { title: 'Sorry about that', body: 'Tell us what went wrong and we’ll fix it.' });

type SupportPopupProps = {
  /** Swiped away or closed: it asks again some weeks later. */
  onDismiss: () => void;
  onFeedback: () => void;
  onNeverAsk: () => void;
  /** A star tapped, 1 to 5. */
  onRate?: (stars: number) => void;
};

/**
 * The home screen's occasional ask (useSupportPopup): the rider's Pathling over five stars to tap,
 * then a nudge to leave feedback or not be asked again. Swipes away in any direction.
 */
export function SupportPopup({ onDismiss, onFeedback, onNeverAsk, onRate }: SupportPopupProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { reducedMotionActive } = useAppSettings();
  const [stars, setStars] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [pops] = useState(() => STARS.map(() => new Animated.Value(1)));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const rate = (value: number) => {
    setStars(value);
    onRate?.(value);
    if (!reducedMotionActive) {
      // The stars fill one after another, each with a small pop.
      Animated.stagger(55, pops.slice(0, value).map((pop) => Animated.sequence([
        Animated.timing(pop, { toValue: 1.25, duration: 90, useNativeDriver }),
        Animated.spring(pop, { toValue: 1, speed: 20, bounciness: 12, useNativeDriver }),
      ]))).start();
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setAsking(true), reducedMotionActive ? 0 : AFTER_RATING_MS);
  };

  const reply = stars === null ? null : thanks(stars);
  return (
    <SwipePopup onDismiss={onDismiss} testID="support-popup">
      <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={onDismiss} style={styles.close} testID="support-popup-close">
        <Icon color={colors.mutedInk} name="close" size={16} />
      </PressableScale>
      <Mascot key={ratingMood(stars)} mood={ratingMood(stars)} motion="pop" size={72} />
      {asking && reply ? (
        <View style={styles.step} testID="support-popup-ask">
          <Text style={styles.title}>{reply.title}</Text>
          <Text style={styles.body}>{reply.body}</Text>
          <PressableScale accessibilityHint="Opens the feedback form" accessibilityRole="link" onPress={onFeedback} style={styles.primary} testID="support-popup-feedback">
            <Icon color={colors.onPrimary} filled={true} name="edit" size={15} />
            <Text style={styles.primaryText}>Leave feedback</Text>
          </PressableScale>
          <PressableScale accessibilityHint="Turns these popups off. You can turn them back on in Settings, Notifications." accessibilityRole="button" hitSlop={6} onPress={onNeverAsk} style={styles.secondary} testID="support-popup-never">
            <Text style={styles.secondaryText}>{'Don’t ask again'}</Text>
          </PressableScale>
        </View>
      ) : (
        <View style={styles.step}>
          <Text style={styles.title}>How’s Pathly treating you?</Text>
          <View accessibilityLabel="Rate Pathly" accessibilityRole="adjustable" style={styles.stars}>
            {STARS.map((value, index) => {
              const filled = stars !== null && value <= stars;
              return (
                <PressableScale
                  accessibilityLabel={`${value} star${value === 1 ? '' : 's'}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: stars === value }}
                  disabled={stars !== null}
                  hitSlop={4}
                  key={value}
                  onPress={() => rate(value)}
                  style={styles.star}
                  testID={`support-popup-star-${value}`}
                >
                  <Animated.View style={{ transform: [{ scale: pops[index]! }] }}>
                    <Icon color={filled ? colors.highlight : colors.border} filled={filled} name="favorite" size={36} />
                  </Animated.View>
                </PressableScale>
              );
            })}
          </View>
        </View>
      )}
    </SwipePopup>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  close: { position: 'absolute', top: 10, right: 10, zIndex: 1, width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  step: { width: '100%', alignItems: 'center', marginTop: 10 },
  title: { color: colors.ink, ...typography.bodyStrong, fontSize: 18, textAlign: 'center' },
  body: { marginTop: 4, color: colors.mutedInk, ...typography.metadata, textAlign: 'center' },
  stars: { flexDirection: 'row', gap: 4, marginTop: 12, marginBottom: 8 },
  star: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  primary: { alignSelf: 'stretch', minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, borderRadius: radii.pill, backgroundColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontFamily: fontFamilies.extraBold, fontSize: 15 },
  secondary: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, marginTop: 4 },
  secondaryText: { color: colors.mutedInk, fontFamily: fontFamilies.bold, fontSize: 13 },
});
