import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { NavigationCheckpoint } from '../data/enrouteNavigation';
import { ThemedStatusBar, useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { typography } from '../theme/typography';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { MAP_CONTROL_SIZE, MapControlButton } from './MapControlButton';
import { PressableScale } from './PressableScale';
import { Collapsible } from './SmoothChange';
import { radii } from '../theme/shape';

/**
 * A trip under way is followed on its own Trip Details page (PlannedTripDetailView, or
 * RideGuideView for Route View's GO). What's left here: the page for a saved trip whose exact
 * route can't be restored yet, and the admin's checkpoint stepper shown on the live trip page.
 */

export type EnrouteLocationState = 'located' | 'loading' | 'unavailable' | 'stale' | 'poor-accuracy' | 'off-route';

type EnrouteRecoveryViewProps = {
  destination: string;
  loading?: boolean;
  onBack: () => void;
  onEnd: () => void;
  onRetry: () => void;
};

type TripDemoControlsProps = {
  checkpoints: readonly NavigationCheckpoint[];
  /** Where the trip is now, so the stepper starts there. */
  initialIndex: number;
  onCheckpoint: (checkpoint: NavigationCheckpoint, index: number) => void;
  onReset: () => void;
};

/**
 * Admin only: moves the mock location through the trip's checkpoints, to walk a trip without walking
 * it. A small bar on the map, so the map shows each move as it's made; its middle opens the list.
 */
export function TripDemoControls({ checkpoints, initialIndex, onCheckpoint, onReset }: TripDemoControlsProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [demoIndex, setDemoIndex] = useState(Math.max(0, initialIndex));
  const [open, setOpen] = useState(false);
  const moveDemo = (index: number) => {
    const bounded = Math.max(0, Math.min(checkpoints.length - 1, index));
    const checkpoint = checkpoints[bounded];
    if (!checkpoint) return;
    setDemoIndex(bounded);
    onCheckpoint(checkpoint, bounded);
  };
  const first = demoIndex === 0;
  const last = demoIndex >= checkpoints.length - 1;
  return (
    <View pointerEvents="box-none" testID="trip-demo-controls">
      <View style={styles.demoBar}>
        <PressableScale accessibilityLabel="Previous demo checkpoint" accessibilityRole="button" disabled={first} hitSlop={6} onPress={() => moveDemo(demoIndex - 1)} style={[styles.demoStep, first && styles.disabled]} testID="trip-demo-previous">
          <Icon color={colors.primary} name="back" size={20} />
        </PressableScale>
        <PressableScale
          accessibilityHint={open ? 'Hides the checkpoints' : 'Lists every checkpoint'}
          accessibilityLabel={`Checkpoint ${demoIndex + 1} of ${checkpoints.length}, ${checkpoints[demoIndex]?.label ?? ''}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((value) => !value)}
          style={styles.demoCurrent}
          testID="trip-demo-toggle"
        >
          <Text numberOfLines={1} style={styles.demoLabel}>{checkpoints[demoIndex]?.label ?? ''}</Text>
          <View style={styles.demoCountRow}>
            <Text style={styles.demoCount}>{`${demoIndex + 1} of ${checkpoints.length}`}</Text>
            <Icon color={colors.mutedInk} name={open ? 'collapse' : 'expand'} size={12} />
          </View>
        </PressableScale>
        <PressableScale accessibilityLabel="Next demo checkpoint" accessibilityRole="button" disabled={last} hitSlop={6} onPress={() => moveDemo(demoIndex + 1)} style={[styles.demoStep, last && styles.disabled]} testID="trip-demo-next">
          <Icon color={colors.primary} name="forward" size={20} />
        </PressableScale>
      </View>
      <Collapsible open={open}>
        <View style={styles.demoList}>
          <ScrollView nestedScrollEnabled={true} style={styles.demoScroll}>
            {checkpoints.map((checkpoint, index) => {
              const selected = index === demoIndex;
              return (
                <PressableScale
                  key={checkpoint.key}
                  accessibilityLabel={`Move mock location to ${checkpoint.label}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => moveDemo(index)}
                  pressedScale={0.99}
                  style={[styles.demoRow, selected && styles.demoRowSelected]}
                  testID={`trip-demo-checkpoint-${index}`}
                >
                  <View style={[styles.demoDot, index < demoIndex && styles.demoDotPassed, selected && styles.demoDotSelected]} />
                  <Text numberOfLines={1} style={[styles.demoRowText, selected && styles.demoRowTextSelected]}>{checkpoint.label}</Text>
                </PressableScale>
              );
            })}
          </ScrollView>
          <PressableScale accessibilityLabel="Reset trip simulation" accessibilityRole="button" onPress={() => {
            setDemoIndex(0);
            setOpen(false);
            onReset();
          }} style={styles.demoReset} testID="trip-demo-reset">
            <Icon color={colors.primary} name="refresh" size={15} />
            <Text style={styles.demoResetText}>Start over</Text>
          </PressableScale>
        </View>
      </Collapsible>
    </View>
  );
}

/** Safe relaunch state when the exact selected itinerary cannot currently be reproduced. */
export function EnrouteRecoveryView({ destination, loading = false, onBack, onEnd, onRetry }: EnrouteRecoveryViewProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  return (
    <View style={styles.recoveryViewport} testID="enroute-recovery-view">
      <ThemedStatusBar />
      <SafeAreaView edges={['top', 'bottom']} style={styles.recoverySafeArea}>
        <MapControlButton accessibilityLabel="Back to Home; trip recovery will stay available" icon="back" onPress={onBack} testID="enroute-recovery-back" />
        <View accessibilityLiveRegion="polite" style={styles.recoveryCard}>
          <View style={styles.recoveryIcon}><Icon color={colors.warning} name="alert" size={30} /></View>
          <Text style={styles.recoveryTitle}>We can’t restore the exact route yet</Text>
          <Text style={styles.recoveryBody}>{`Your trip to ${destination} is still saved. Retry when you’re online, or end it without switching you to a different route.`}</Text>
          <PressableScale
            accessibilityLabel="Retry restoring the exact route"
            accessibilityRole="button"
            disabled={loading}
            onPress={onRetry}
            style={[styles.recoveryPrimary, loading && styles.disabled]}
            testID="enroute-recovery-retry"
          >
            {loading ? <ActivityIndicator color={colors.onPrimary} /> : <Icon color={colors.onPrimary} name="refresh" size={19} />}
            <Text style={styles.recoveryPrimaryText}>{loading ? 'Retrying…' : 'Retry exact route'}</Text>
          </PressableScale>
          <PressableScale accessibilityRole="button" onPress={() => setConfirmingEnd(true)} style={styles.recoveryEnd} testID="enroute-recovery-end">
            <Text style={styles.recoveryEndText}>End this trip</Text>
          </PressableScale>
        </View>
      </SafeAreaView>
      <ConfirmDialog
        body="This saved trip will end."
        confirmLabel="End trip"
        destructive={true}
        onCancel={() => setConfirmingEnd(false)}
        onConfirm={() => {
          setConfirmingEnd(false);
          onEnd();
        }}
        testID="enroute-recovery-end-confirm"
        title="End this trip?"
        visible={confirmingEnd}
      />
    </View>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  recoveryViewport: { flex: 1, alignItems: 'center', backgroundColor: colors.background },
  recoverySafeArea: { width: '100%', maxWidth: 540, flex: 1, padding: 16, backgroundColor: colors.canvas },
  recoveryCard: { marginTop: 80, alignItems: 'center', padding: 24, borderWidth: 1, borderColor: colors.border, borderRadius: radii.card, backgroundColor: colors.surface },
  recoveryIcon: { width: 60, height: 60, alignItems: 'center', justifyContent: 'center', borderRadius: 30, backgroundColor: colors.amberSoft },
  recoveryTitle: { marginTop: 18, color: colors.ink, ...typography.sectionHeading, fontSize: 22, textAlign: 'center' },
  recoveryBody: { marginTop: 10, color: colors.mutedInk, ...typography.body, lineHeight: 22, textAlign: 'center' },
  recoveryPrimary: { minHeight: 50, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 22, borderRadius: radii.pill, backgroundColor: colors.primary },
  recoveryPrimaryText: { color: colors.onPrimary, ...typography.bodyStrong },
  recoveryEnd: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8, paddingHorizontal: 20 },
  recoveryEndText: { color: colors.red, ...typography.bodyStrong },
  demoBar: { height: MAP_CONTROL_SIZE, flexDirection: 'row', alignItems: 'center', borderRadius: MAP_CONTROL_SIZE / 2, backgroundColor: colors.mapControl, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.14, shadowRadius: 8, elevation: 4 },
  demoStep: { width: 42, height: MAP_CONTROL_SIZE, alignItems: 'center', justifyContent: 'center' },
  demoCurrent: { minWidth: 0, flex: 1, height: MAP_CONTROL_SIZE, alignItems: 'center', justifyContent: 'center' },
  demoLabel: { maxWidth: '100%', color: colors.ink, ...typography.bodyStrong, fontSize: 13, lineHeight: 17 },
  demoCountRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  demoCount: { color: colors.mutedInk, ...typography.metadata, fontSize: 11, lineHeight: 14 },
  demoList: { marginTop: 8, overflow: 'hidden', borderRadius: 18, backgroundColor: colors.mapControl, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.14, shadowRadius: 8, elevation: 4 },
  demoScroll: { maxHeight: 176, paddingVertical: 4 },
  demoRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  demoRowSelected: { backgroundColor: colors.blueSoft },
  demoDot: { width: 9, height: 9, borderWidth: 2, borderColor: colors.border, borderRadius: 5 },
  demoDotPassed: { borderColor: colors.mutedInk, backgroundColor: colors.mutedInk },
  demoDotSelected: { borderColor: colors.primary, backgroundColor: colors.primary },
  demoRowText: { flex: 1, color: colors.ink, ...typography.metadata, fontSize: 13 },
  demoRowTextSelected: { ...typography.bodyStrong, fontSize: 13 },
  demoReset: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  demoResetText: { color: colors.primary, ...typography.bodyStrong, fontSize: 13 },
  disabled: { opacity: 0.4 },
});
