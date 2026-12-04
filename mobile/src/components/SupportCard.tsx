import { StyleSheet, Text } from 'react-native';

import { useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { radii } from '../theme/shape';
import { fontFamilies, typography } from '../theme/typography';
import { Icon } from './Icon';
import { Mascot } from './Mascot';
import { PressableScale } from './PressableScale';
import { SwipePopup } from './SwipePopup';

/** The arrival's small tip ask (see useSupportPrompt): centered over the screen, swiped away in any direction. */
export function SupportCard({ onDismiss, onDonate }: { onDismiss: () => void; onDonate: () => void }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  return (
    <SwipePopup onDismiss={onDismiss} testID="support-card">
      <Mascot mood="happy" motion="pop" size={72} />
      <Text style={styles.title}>You made it!</Text>
      <Text style={styles.body}>Pathly is free and made by students. A small tip keeps it running.</Text>
      <PressableScale accessibilityRole="link" onPress={onDonate} style={styles.primary} testID="support-donate">
        <Icon color={colors.onHighlight} filled={true} name="heart" size={15} />
        <Text style={styles.primaryText}>Leave a tip</Text>
      </PressableScale>
      <PressableScale accessibilityRole="button" hitSlop={6} onPress={onDismiss} style={styles.secondary} testID="support-dismiss">
        <Text style={styles.secondaryText}>Not now</Text>
      </PressableScale>
    </SwipePopup>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  title: { marginTop: 10, color: colors.ink, ...typography.bodyStrong, fontSize: 18, textAlign: 'center' },
  body: { marginTop: 4, color: colors.mutedInk, ...typography.metadata, textAlign: 'center' },
  primary: { alignSelf: 'stretch', minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, borderRadius: radii.pill, backgroundColor: colors.highlight },
  primaryText: { color: colors.onHighlight, fontFamily: fontFamilies.extraBold, fontSize: 15 },
  secondary: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, marginTop: 4 },
  secondaryText: { color: colors.mutedInk, fontFamily: fontFamilies.bold, fontSize: 13 },
});
