import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../theme/AppSettings';
import { Icon } from './Icon';

/**
 * Whether a stop is step-free, as a sign: the International Symbol of Access, white on blue, or
 * white on red with a slash through it where the stop isn't (so it doesn't rest on color alone).
 */
export function StepFreeBadge({ accessible, label, size = 18, style, testID }: {
  accessible: boolean;
  /** Read out in place of the sign. */
  label?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const { colors } = useTheme();
  const fill = accessible ? '#1F5FBF' : '#C62828';
  return (
    <View
      accessibilityLabel={label ?? (accessible ? 'Wheelchair accessible' : 'Not wheelchair accessible')}
      accessible={true}
      style={[styles.badge, { width: size, height: size, borderRadius: size / 4, backgroundColor: fill }, style]}
      testID={testID}
    >
      <Icon color={colors.white} name="wheelchair" size={size * 0.78} />
      {accessible ? null : <View pointerEvents="none" style={[styles.slash, { width: size * 1.1, height: Math.max(3, size / 9), borderColor: fill }]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  // A white line edged in the sign's red, so it stands off the white wheelchair.
  slash: { position: 'absolute', borderTopWidth: 0.75, borderBottomWidth: 0.75, backgroundColor: '#FFFFFF', transform: [{ rotate: '45deg' }] },
});
