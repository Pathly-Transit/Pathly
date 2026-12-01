import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { RoutePreference } from '../data/transit';
import type { TripFilters } from '../data/tripPlanning';
import { WALK_LIMIT_OPTIONS } from '../data/userPreferences';
import { useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { radii } from '../theme/shape';
import { typography } from '../theme/typography';
import { SheetModal, SheetPanel } from './SheetPanel';
import { AnimatedSwitch } from './AnimatedSwitch';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';
import type { TransitMode } from './RouteBadge';

type Option<Id> = { id: Id; label: string; icon: IconName };

function OptionsSheet({ children, onClose, testID, title }: { children: ReactNode; onClose: () => void; testID: string; title: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <SheetModal backdropLabel="Close" backdropTestID={`${testID}-backdrop`} onClose={onClose} visible={true}>
      <SheetPanel accessibilityViewIsModal={true} style={styles.sheet} testID={testID}>
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={onClose} testID={`${testID}-close`}><Icon name="close" size={26} /></PressableScale>
        </View>
        {children}
      </SheetPanel>
    </SheetModal>
  );
}

/** Route Results' modes: every one starts on, and switching one off leaves it out of the results. */
export function ModesSheet({ enabled, modes, onClose, onToggle }: { enabled: readonly TransitMode[]; modes: readonly Option<TransitMode>[]; onClose: () => void; onToggle: (mode: TransitMode) => void }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  return (
    <OptionsSheet onClose={onClose} testID="modes-panel" title="Modes">
      {modes.map((mode) => {
        const on = enabled.includes(mode.id);
        return (
          // The whole row is the control, so the switch only shows its state.
          <Pressable
            key={mode.id}
            accessibilityLabel={`${mode.label} routes`}
            accessibilityRole="switch"
            accessibilityState={{ checked: on }}
            onPress={() => onToggle(mode.id)}
            style={styles.row}
            testID={`mode-${mode.id}`}
          >
            <View style={styles.iconCircle}><Icon color={colors.primary} name={mode.icon} size={18} /></View>
            <Text style={styles.rowText}>{mode.label}</Text>
            <AnimatedSwitch value={on} />
          </Pressable>
        );
      })}
      {enabled.length === 1 ? <Text style={styles.note} testID="modes-last-note">Keep at least one mode on.</Text> : null}
    </OptionsSheet>
  );
}

const TRANSFER_CHOICES: readonly { value: number | undefined; label: string }[] = [
  { value: undefined, label: 'Any' },
  { value: 0, label: 'Direct' },
  { value: 1, label: 'Up to 1' },
  { value: 2, label: 'Up to 2' },
];

type Chip<Value> = { value: Value; label: string };

function ChipRow<Value extends number | undefined>({ chips, label, onSelect, selected, testPrefix }: { chips: readonly Chip<Value>[]; label: string; onSelect: (value: Value) => void; selected: Value; testPrefix: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.chipBlock}>
      <Text style={styles.rowText}>{label}</Text>
      <View style={styles.chips}>
        {chips.map((chip) => {
          const on = chip.value === selected;
          return (
            <PressableScale
              accessibilityLabel={`${label}, ${chip.label}`}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              key={chip.label}
              onPress={() => onSelect(chip.value)}
              style={[styles.chip, on && styles.chipOn]}
              testID={`${testPrefix}-${chip.value ?? 'any'}`}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{chip.label}</Text>
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

type FiltersSheetProps = {
  filters: TripFilters;
  onChangeFilters: (filters: TripFilters) => void;
  onClose: () => void;
  onSelect: (preference: RoutePreference) => void;
  options: readonly (Option<RoutePreference> & { detail: string })[];
  selected: RoutePreference;
};

/**
 * Route Results' filters: what to look for (picking one applies it and closes, so changing it takes
 * one tap), and limits on the trips, applied as they're set.
 */
export function FiltersSheet({ filters, onChangeFilters, onClose, onSelect, options, selected }: FiltersSheetProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  return (
    <OptionsSheet onClose={onClose} testID="filter-panel" title="Filters">
      <ScrollView bounces={false} style={styles.filterList}>
      {options.map((option) => {
        const on = option.id === selected;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onSelect(option.id)}
            style={styles.row}
            testID={`preference-${option.id}`}
          >
            <View style={[styles.iconCircle, on && styles.iconCircleOn]}><Icon color={on ? colors.onPrimary : colors.primary} name={option.icon} size={18} /></View>
            <View style={styles.rowCopy}>
              <Text style={[styles.rowText, styles.rowTextStacked, on && styles.rowTextOn]}>{option.label}</Text>
              <Text style={styles.rowDetail}>{option.detail}</Text>
            </View>
            {on ? <Icon color={colors.primary} name="check" size={20} /> : null}
          </Pressable>
        );
      })}
      <ChipRow chips={TRANSFER_CHOICES} label="Transfers" onSelect={(maxTransfers) => onChangeFilters({ ...filters, maxTransfers })} selected={filters.maxTransfers} testPrefix="filter-transfers" />
      <ChipRow
        chips={WALK_LIMIT_OPTIONS.map((minutes) => ({ value: minutes ?? undefined, label: minutes === null ? 'Any' : `${minutes} min` }))}
        label="Walking, at most"
        onSelect={(maxWalkMinutes) => onChangeFilters({ ...filters, maxWalkMinutes })}
        selected={filters.maxWalkMinutes}
        testPrefix="filter-walk"
      />
      <Pressable
        accessibilityLabel="Step-free"
        accessibilityRole="switch"
        accessibilityState={{ checked: filters.stepFree === true }}
        onPress={() => onChangeFilters({ ...filters, stepFree: filters.stepFree ? undefined : true })}
        style={styles.row}
        testID="filter-step-free"
      >
        <View style={styles.rowCopy}>
          <Text style={[styles.rowText, styles.rowTextStacked]}>Step-free</Text>
          <Text style={styles.rowDetail}>Only stations with an elevator or ramp</Text>
        </View>
        <AnimatedSwitch value={filters.stepFree === true} />
      </Pressable>
      <Pressable
        accessibilityLabel="Express buses"
        accessibilityRole="switch"
        accessibilityState={{ checked: filters.expressBus !== false }}
        onPress={() => onChangeFilters({ ...filters, expressBus: filters.expressBus === false ? undefined : false })}
        style={styles.row}
        testID="filter-express-bus"
      >
        <View style={styles.rowCopy}>
          <Text style={[styles.rowText, styles.rowTextStacked]}>Express buses</Text>
          <Text style={styles.rowDetail}>$7.25 with no free transfer</Text>
        </View>
        <AnimatedSwitch value={filters.expressBus !== false} />
      </Pressable>
      </ScrollView>
    </OptionsSheet>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  sheet: { width: '100%', maxWidth: 540, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 18, paddingBottom: 30, backgroundColor: colors.surface },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 6 },
  title: { flex: 1, color: colors.ink, ...typography.sectionHeading, fontSize: 18 },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  iconCircle: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 17, backgroundColor: colors.blueSoft },
  iconCircleOn: { backgroundColor: colors.primary },
  rowText: { flex: 1, minWidth: 0, color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  rowTextOn: { color: colors.primary },
  rowCopy: { flex: 1, minWidth: 0 },
  rowTextStacked: { flex: 0 },
  rowDetail: { color: colors.mutedInk, ...typography.metadata },
  filterList: { maxHeight: 520 },
  chipBlock: { gap: 10, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1, borderColor: colors.border, borderRadius: radii.pill, backgroundColor: colors.surface },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.blueSoft },
  chipText: { color: colors.ink, ...typography.bodyStrong, fontSize: 13 },
  chipTextOn: { color: colors.primary },
  note: { marginTop: 10, color: colors.mutedInk, ...typography.metadata },
});
