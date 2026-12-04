import { StyleSheet, Text, View } from 'react-native';

import { RIDER_AGENCIES, type RiderAgencyId } from '../data/riderAgencies';
import { useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { radii } from '../theme/shape';
import { fontFamilies } from '../theme/typography';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';

/**
 * The agencies a rider takes most, as pills centered on the page: tapping one checks it (filled, with
 * a check), tapping again unchecks it. Used by onboarding and Settings -> Preferences.
 */
export function AgencyPicker({ onChange, selected, testID = 'agency-picker' }: { onChange: (next: RiderAgencyId[]) => void; selected: readonly RiderAgencyId[]; testID?: string }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const toggle = (id: RiderAgencyId) => onChange(RIDER_AGENCIES.map((agency) => agency.id).filter((other) => (other === id ? !selected.includes(id) : selected.includes(other))));
  return (
    <View style={styles.pills} testID={testID}>
      {RIDER_AGENCIES.map((agency) => {
        const on = selected.includes(agency.id);
        return (
          <PressableScale
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            key={agency.id}
            onPress={() => toggle(agency.id)}
            style={[styles.pill, on && styles.pillOn]}
            testID={`${testID}-${agency.id}`}
          >
            {on ? <Icon color={colors.onPrimary} name="check" size={15} /> : null}
            <Text style={[styles.pillText, on && styles.pillTextOn]}>{agency.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  pills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  pill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, borderWidth: 1.5, borderColor: colors.border, borderRadius: radii.pill, backgroundColor: colors.surface },
  pillOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  pillText: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 15 },
  pillTextOn: { color: colors.onPrimary },
});
