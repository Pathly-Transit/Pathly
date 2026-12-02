import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { IndexedLine } from '../data/lineIndex';
import { useRouteColor } from '../data/routeColors';
import { lineInWords } from '../data/subwayExpress';
import { useViewportSize } from '../hooks/useViewportSize';
import { useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { fontFamilies } from '../theme/typography';
import { DetailMapPage } from './DetailMapPage';
import { FitText } from './FitText';
import { MapControlButton } from './MapControlButton';
import { mapPageMapHeight } from './mapSheetLayout';
import { Mascot } from './Mascot';
import { PressableScale } from './PressableScale';
import { badgeLabel, RouteBadge, transitModeForAgency } from './RouteBadge';
import { MapSkeleton, StopListSkeleton } from './Skeleton';

type LineOpeningViewProps = { failed: boolean; line: IndexedLine; onBack: () => void; onRetry: () => void };

/** A searched line's page from the moment it's tapped until its stops are known (RouteDetailView then takes over). */
export function LineOpeningView({ failed, line, onBack, onRetry }: LineOpeningViewProps) {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { height } = useViewportSize();
  const color = useRouteColor()(line.color);
  const route = { agency: line.agencyDisplayName, shortName: line.shortName };
  return (
    <DetailMapPage
      contentStyle={styles.content}
      contentTestID="line-opening-content"
      controls={(
        <View pointerEvents="box-none" style={styles.topBar}>
          <MapControlButton accessibilityLabel="Back" icon="back" onPress={onBack} testID="route-back" />
        </View>
      )}
      controlsScrollWithMap={true}
      map={<MapSkeleton />}
      mapHeight={mapPageMapHeight(height)}
      mapOverlay={(
        <View pointerEvents="none" style={[styles.badge, { top: insets.top + 64 }]}>
          <RouteBadge agency={route.agency} color={color} mode={transitModeForAgency(route.agency)} shortName={badgeLabel(route)} size="large" />
        </View>
      )}
      mapTestID="line-opening-map"
      scrollTestID="line-opening-scroll"
      showHeader={false}
      testID="line-opening"
    >
      <FitText accessibilityRole="header" style={styles.title}>{line.routeName || lineInWords(badgeLabel(route))}</FitText>
      {failed ? (
        <View accessibilityLiveRegion="polite" style={styles.failed} testID="line-opening-failed">
          <Mascot mood="worried" size={64} />
          <Text style={styles.failedText}>{"This line couldn't be loaded. Check your connection and try again."}</Text>
          <PressableScale accessibilityRole="button" onPress={onRetry} style={styles.retry} testID="line-opening-retry">
            <Text style={styles.retryText}>Retry</Text>
          </PressableScale>
        </View>
      ) : <StopListSkeleton color={color} />}
    </DetailMapPage>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  topBar: { flexDirection: 'row', paddingTop: 8, paddingHorizontal: 14 },
  content: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 36 },
  badge: { position: 'absolute', left: 14 },
  title: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 22 },
  failed: { alignItems: 'center', gap: 12, paddingTop: 28 },
  failedText: { color: colors.mutedInk, fontFamily: fontFamilies.semibold, fontSize: 14, textAlign: 'center' },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 22, borderRadius: 22, backgroundColor: colors.primary },
  retryText: { color: colors.onPrimary, fontFamily: fontFamilies.bold, fontSize: 14 },
});
