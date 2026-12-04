import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { LINE_LAYER_AREAS, LINE_LAYER_GROUPS, lineLayerRouteKey, type LineLayerChoice, type LineLayerGroupId, type LineLayerRoute } from '../data/lineLayers';
import { searchLineIndex, useLineIndex, type IndexedLine } from '../data/lineIndex';
import { pickedAgencyIds } from '../data/riderAgencies';
import { lineInWords } from '../data/subwayExpress';
import { useUserPreferences } from '../data/userPreferences';
import { useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { radii } from '../theme/shape';
import { typography } from '../theme/typography';
import { AgencyLogo } from './AgencyLogo';
import { SheetModal, SheetPanel } from './SheetPanel';
import { AnimatedSwitch } from './AnimatedSwitch';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';
import { badgeLabel, RouteBadge, transitModeForAgency } from './RouteBadge';

type LineLayersSheetProps = {
  visible: boolean;
  choice: LineLayerChoice;
  onChange: (choice: LineLayerChoice) => void;
  onClose: () => void;
};

/** Every agency's logo fits this box, so the names beside them line up. */
const LOGO_BOX = { width: 64, height: 26 };

/** An agency's lines are at most this many in the search results. */
const MAX_RESULTS = 12;

/** The badge colors of an indexed line ("0039A6" or "#0039A6"). */
const hexColor = (color: string) => (/^#/.test(color) ? color : `#${color}`);

/**
 * The maps' line layers: every line an agency runs (agencies grouped by the area they serve, the
 * rider's own areas first), or single lines found by search. Lines switched on by themselves are
 * listed under the search so they're quick to switch off. Every map draws them; on a line's or a
 * trip's own map they're faint, under it.
 */
export function LineLayersSheet({ choice, onChange, onClose, visible }: LineLayersSheetProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { agencies } = useUserPreferences().preferences;
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const index = useLineIndex(visible);
  const preferred = useMemo(() => pickedAgencyIds(agencies), [agencies]);
  const results = useMemo(() => (index && trimmed ? searchLineIndex(index, trimmed, preferred).slice(0, MAX_RESULTS) : []), [index, preferred, trimmed]);
  const shownRoutes = new Set(choice.routes.map(lineLayerRouteKey));
  const setGroups = (ids: readonly LineLayerGroupId[], on: boolean) => onChange({
    ...choice,
    groups: on ? [...choice.groups, ...ids.filter((id) => !choice.groups.includes(id))] : choice.groups.filter((group) => !ids.includes(group)),
  });
  const toggleRoute = (route: LineLayerRoute, on: boolean) => onChange({
    ...choice,
    routes: on
      ? [...choice.routes, { agencyId: route.agencyId, routeId: route.routeId, shortName: route.shortName, color: route.color }]
      : choice.routes.filter((shown) => lineLayerRouteKey(shown) !== lineLayerRouteKey(route)),
  });
  const anyOn = choice.groups.length > 0 || choice.routes.length > 0;
  // The rider's own agencies' areas first; the rest busiest first.
  const areas = useMemo(() => {
    const picked = (id: string) => LINE_LAYER_GROUPS.some((group) => group.area === id && group.agencies.some((agencyId) => preferred.has(agencyId)));
    return [...LINE_LAYER_AREAS.filter((area) => picked(area.id)), ...LINE_LAYER_AREAS.filter((area) => !picked(area.id))];
  }, [preferred]);
  const indexed = (route: { agencyId: string; routeId: string }) => index?.find((line) => line.agencyId === route.agencyId && line.routeId === route.routeId);

  const lineRow = (line: LineLayerRoute, details: IndexedLine | undefined, testID: string) => {
    const key = lineLayerRouteKey(line);
    const agency = details?.agencyDisplayName ?? '';
    const label = badgeLabel({ agency, shortName: line.shortName });
    return (
      <View key={key} style={styles.row}>
        <View style={styles.badge}><RouteBadge agency={agency} color={hexColor(line.color)} mode={agency ? transitModeForAgency(agency) : undefined} shortName={label} size="small" /></View>
        <View style={styles.rowCopy}>
          <Text numberOfLines={1} style={styles.rowText}>{details?.routeName || lineInWords(label)}</Text>
          {agency ? <Text numberOfLines={1} style={styles.rowDetail}>{agency}</Text> : null}
        </View>
        <AnimatedSwitch accessibilityLabel={`Show the ${lineInWords(line.shortName)} line`} onValueChange={(value) => toggleRoute(line, value)} testID={testID} value={shownRoutes.has(key)} />
      </View>
    );
  };

  return (
    <SheetModal backdropLabel="Close" backdropTestID="line-layers-backdrop" onClose={onClose} visible={visible}>
      <SheetPanel accessibilityViewIsModal={true} style={styles.sheet} testID="line-layers-sheet">
        <View style={styles.header}>
          <Text style={styles.title}>Map routes</Text>
          {anyOn ? (
            <PressableScale accessibilityRole="button" hitSlop={8} onPress={() => onChange({ groups: [], routes: [] })} testID="line-layers-clear">
              <Text style={styles.clear}>Hide all</Text>
            </PressableScale>
          ) : null}
          <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={onClose} testID="line-layers-close"><Icon name="close" size={26} /></PressableScale>
        </View>
        <View style={styles.search}>
          <Icon color={colors.mutedInk} name="search" size={18} />
          <TextInput
            accessibilityLabel="Search lines"
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setQuery}
            placeholder="Search for a line, like E, Q44 or Babylon"
            placeholderTextColor={colors.mutedInk}
            returnKeyType="search"
            style={styles.searchInput}
            testID="line-layers-search"
            value={query}
          />
          {query ? (
            <PressableScale accessibilityLabel="Clear search" accessibilityRole="button" hitSlop={8} onPress={() => setQuery('')} testID="line-layers-search-clear">
              <Icon color={colors.mutedInk} name="close" size={18} />
            </PressableScale>
          ) : null}
        </View>
        <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={styles.list}>
          {trimmed ? (
            <View testID="line-layers-results">
              {!index ? <Text style={styles.empty}>Loading lines…</Text> : null}
              {index && results.length === 0 ? <Text style={styles.empty} testID="line-layers-no-results">No lines match</Text> : null}
              {results.map((line) => lineRow({ agencyId: line.agencyId, routeId: line.routeId, shortName: line.shortName, color: hexColor(line.color) }, line, `line-layer-route-${lineLayerRouteKey(line)}`))}
            </View>
          ) : (
            <>
              {/* Lines switched on by themselves, quick to switch off. */}
              {choice.routes.length > 0 ? (
                <View testID="line-layers-on">
                  <Text accessibilityRole="header" style={styles.sectionTitle}>Your lines on the map</Text>
                  {choice.routes.map((route) => lineRow(route, indexed(route), `line-layer-route-${lineLayerRouteKey(route)}`))}
                </View>
              ) : null}
              {/* Every line an agency runs, switched on all at once; agencies by the area they serve. */}
              {areas.map((area) => {
                const groups = LINE_LAYER_GROUPS.filter((group) => group.area === area.id);
                const ids = groups.map((group) => group.id);
                const allOn = ids.every((id) => choice.groups.includes(id));
                return (
                  <View key={area.id}>
                    <View style={styles.sectionHeader}>
                      <Text accessibilityRole="header" style={[styles.sectionTitle, styles.sectionTitleFlex]} testID={`line-layers-area-${area.id}`}>{area.label}</Text>
                      {groups.length > 1 ? (
                        <PressableScale
                          accessibilityLabel={`${allOn ? 'Hide' : 'Show'} every line in ${area.label}`}
                          accessibilityRole="button"
                          hitSlop={8}
                          onPress={() => setGroups(ids, !allOn)}
                          testID={`line-layers-area-${area.id}-all`}
                        >
                          <Text style={styles.sectionAction}>{allOn ? 'Hide all' : 'Show all'}</Text>
                        </PressableScale>
                      ) : null}
                    </View>
                    {groups.map((group) => (
                      <View key={group.id} style={styles.row}>
                        <View style={styles.logo}><AgencyLogo agencyId={group.logo} fit={LOGO_BOX} style={styles.logoInner} testID={`line-layer-logo-${group.id}`} /></View>
                        <Text style={styles.rowText}>{group.label}</Text>
                        <AnimatedSwitch accessibilityLabel={`Show every ${group.label} line`} onValueChange={(value) => setGroups([group.id], value)} testID={`line-layer-group-${group.id}`} value={choice.groups.includes(group.id)} />
                      </View>
                    ))}
                  </View>
                );
              })}
            </>
          )}
        </ScrollView>
      </SheetPanel>
    </SheetModal>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  sheet: { width: '100%', maxWidth: 540, maxHeight: '80%', alignSelf: 'center', paddingHorizontal: 18, paddingTop: 18, paddingBottom: 30, backgroundColor: colors.surface },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  title: { flex: 1, color: colors.ink, ...typography.sectionHeading, fontSize: 18 },
  clear: { color: colors.primary, ...typography.bodyStrong, fontSize: 14 },
  search: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, paddingHorizontal: 12, borderRadius: radii.pill, backgroundColor: colors.background },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 10, color: colors.ink, ...typography.body, fontSize: 15 },
  list: { flexGrow: 0, marginTop: 6 },
  empty: { paddingVertical: 16, color: colors.mutedInk, ...typography.body, textAlign: 'center' },
  sectionHeader: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 },
  sectionTitle: { marginTop: 18, marginBottom: 4, color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  sectionTitleFlex: { flex: 1 },
  sectionAction: { marginBottom: 4, color: colors.primary, ...typography.bodyStrong, fontSize: 13 },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  // Logos differ in shape: each sits centered in the same box, so the names line up.
  logo: { width: 64, height: 32, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  logoInner: { alignSelf: 'center' },
  badge: { minWidth: 44, alignItems: 'center' },
  rowCopy: { flex: 1, minWidth: 0 },
  rowText: { flex: 1, minWidth: 0, color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  rowDetail: { color: colors.mutedInk, ...typography.metadata, fontSize: 12 },
});
