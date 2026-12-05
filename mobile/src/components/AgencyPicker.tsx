import { StyleSheet, Text, View } from 'react-native';

import { RIDER_AGENCIES, type RiderAgencyId } from '../data/riderAgencies';
import { useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { radii } from '../theme/shape';
import { fontFamilies } from '../theme/typography';
import { PressableScale } from './PressableScale';

/**
 * The agencies a rider takes most, as pills: tapping one fills it in, tapping again clears it. A pill
 * keeps its size either way, so the others never move. Used by onboarding and Settings -> Preferences.
 */
export function AgencyPicker({ align = 'center', onChange, selected, testID = 'agency-picker' }: { align?: 'center' | 'start'; onChange: (next: RiderAgencyId[]) => void; selected: readonly RiderAgencyId[]; testID?: string }) {
  const styles = useThemedStyles(createStyles);
  const toggle = (id: RiderAgencyId) => onChange(RIDER_AGENCIES.map((agency) => agency.id).filter((other) => (other === id ? !selected.includes(id) : selected.includes(other))));
  return (
    <View style={[styles.pills, align === 'start' && styles.pillsStart]} testID={testID}>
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
            <Text style={[styles.pillText, on && styles.pillTextOn]}>{agency.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  pills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  pillsStart: { justifyContent: 'flex-start', gap: 8 },
  pill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderWidth: 1.5, borderColor: colors.border, borderRadius: radii.pill, backgroundColor: colors.surface },
  pillOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  pillText: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 15 },
  pillTextOn: { color: colors.onPrimary },
});
