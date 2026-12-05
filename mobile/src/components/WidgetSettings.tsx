import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAuth } from '../auth/AuthContext';
import { subscribeToSavedRoutes, type SavedRoute } from '../data/savedRoutes';
import { useTheme, useThemedStyles } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { fontFamilies, typography } from '../theme/typography';
import { effectiveWidgetRows, MAX_WIDGET_ROWS, WIDGET_TIMES_OPTIONS, widgetRowKey, widgetRowsFromSaved, widgetRowView, type WidgetRow, type WidgetSnapshot } from '../widgets/widgetModel';
import { loadWidgetSnapshot, saveWidgetConfig, useWidgetConfig } from '../widgets/widgetStore';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';
import { Card, ChoiceRow } from './SettingsKit';

const timesLabel = (count: number) => (count === 1 ? '1 time' : `${count} times`);

/** A widget row's line sign, as the widget draws it. */
function RowBadge({ row }: { row: WidgetRow }) {
  const styles = useThemedStyles(createStyles);
  const round = row.badgeShape === 'circle';
  return (
    <View style={[styles.badge, round ? styles.badgeRound : styles.badgeRect, { backgroundColor: row.color }]}>
      <Text numberOfLines={1} style={[styles.badgeText, { color: row.textColor, fontSize: round ? 14 : 12 }]}>{row.badge}</Text>
    </View>
  );
}

/**
 * Settings -> Home screen widget: which lines the widgets show, in order (the small widget shows
 * the first), and how many times each wide row shows. With none picked, they show the rider's
 * starred lines. Rows come from saved lines and the stops saved with them.
 */
export function WidgetSettings({ onFeedback }: { onFeedback: (message: string) => void }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const uid = useAuth().user?.uid ?? null;
  const config = useWidgetConfig();
  const [saved, setSaved] = useState<{ uid: string; routes: SavedRoute[] } | null>(null);
  const [adding, setAdding] = useState(false);
  // The preview's times, as of when they were loaded.
  const [latest, setLatest] = useState<{ snapshot: WidgetSnapshot | null; at: number } | null>(null);

  useEffect(() => (uid ? subscribeToSavedRoutes(uid, (routes) => setSaved({ uid, routes })) : undefined), [uid]);
  useEffect(() => {
    let live = true;
    loadWidgetSnapshot().then((loaded) => { if (live) setLatest({ snapshot: loaded, at: Date.now() }); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  if (!config) return null;
  const routes = saved && saved.uid === uid ? saved.routes : [];
  const rows = effectiveWidgetRows(config, routes);
  const shown = new Set(rows.map(widgetRowKey));
  const candidates = widgetRowsFromSaved(routes).filter((row) => !shown.has(widgetRowKey(row)));
  const setRows = (next: WidgetRow[], message: string) => {
    saveWidgetConfig({ ...config, rows: next }).catch(() => undefined);
    onFeedback(message);
  };
  const move = (index: number) => {
    const next = rows.slice();
    [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
    setRows(next, `${rows[index]!.badge} moved up`);
  };

  return (
    <>
      <Text style={styles.intro}>
        Add Pathly from your home screen&apos;s widget gallery. The small widget shows your first row, and the wide one shows up to {MAX_WIDGET_ROWS}. Tap Refresh on either for new times.
      </Text>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Rows, in order</Text>
      <Card>
        {rows.length === 0 ? <Text style={styles.empty} testID="widget-rows-empty">Star a line, or add one below, to see it on your widget.</Text> : null}
        {rows.map((row, index) => (
          <View key={widgetRowKey(row)} style={styles.row} testID={`widget-row-${index}`}>
            <View style={styles.badgeBox}><RowBadge row={row} /></View>
            <View style={styles.rowCopy}>
              <Text numberOfLines={1} style={styles.rowTitle}>{row.stopName}</Text>
              <Text numberOfLines={1} style={styles.rowDetail}>{row.toward}</Text>
            </View>
            <PressableScale
              accessibilityLabel={`Move ${row.badge} ${row.toward} up`}
              accessibilityRole="button"
              accessibilityState={{ disabled: index === 0 }}
              disabled={index === 0}
              hitSlop={4}
              onPress={() => move(index)}
              style={[styles.iconButton, index === 0 && styles.iconButtonOff]}
              testID={`widget-row-${index}-up`}
            >
              <Icon color={colors.mutedInk} name="collapse" size={20} />
            </PressableScale>
            <PressableScale
              accessibilityLabel={`Remove ${row.badge} ${row.toward}`}
              accessibilityRole="button"
              hitSlop={4}
              onPress={() => setRows(rows.filter((_, other) => other !== index), `${row.badge} removed from your widget`)}
              style={styles.iconButton}
              testID={`widget-row-${index}-remove`}
            >
              <Icon color={colors.red} name="dismiss" size={20} />
            </PressableScale>
          </View>
        ))}
        {rows.length < MAX_WIDGET_ROWS ? (
          <PressableScale accessibilityRole="button" accessibilityState={{ expanded: adding }} onPress={() => setAdding(!adding)} style={styles.addRow} testID="widget-add-row">
            <Icon color={colors.primary} name="add" size={20} />
            <Text style={styles.addText}>Add a row</Text>
          </PressableScale>
        ) : null}
        {adding && rows.length < MAX_WIDGET_ROWS ? (
          <View testID="widget-add-list">
            {candidates.length === 0 ? <Text style={styles.empty}>Star a line, or turn on its alerts, and its stops show up here.</Text> : null}
            {candidates.map((row) => (
              <PressableScale
                accessibilityRole="button"
                key={widgetRowKey(row)}
                onPress={() => {
                  setRows([...rows, row], `${row.badge} added to your widget`);
                  setAdding(false);
                }}
                style={styles.row}
                testID={`widget-add-${widgetRowKey(row)}`}
              >
                <View style={styles.badgeBox}><RowBadge row={row} /></View>
                <View style={styles.rowCopy}>
                  <Text numberOfLines={1} style={styles.rowTitle}>{row.stopName}</Text>
                  <Text numberOfLines={1} style={styles.rowDetail}>{row.toward}</Text>
                </View>
              </PressableScale>
            ))}
          </View>
        ) : null}
      </Card>
      <Text style={styles.note}>
        {config.rows ? 'Your own rows.' : 'Your starred lines, until you change them here.'} Starred lines are listed first when you add a row.
      </Text>
      {config.rows ? (
        <PressableScale accessibilityRole="button" onPress={() => { saveWidgetConfig({ ...config, rows: null }).catch(() => undefined); onFeedback('Your widget shows your starred lines'); }} style={styles.linkButton} testID="widget-use-starred">
          <Text style={styles.link}>Show my starred lines instead</Text>
        </PressableScale>
      ) : null}
      <View style={styles.spacer} />
      <Card>
        <ChoiceRow
          label="Times per row"
          onSelect={(label) => {
            const times = WIDGET_TIMES_OPTIONS.find((count) => timesLabel(count) === label);
            if (!times) return;
            saveWidgetConfig({ ...config, times }).catch(() => undefined);
            onFeedback(`The wide widget shows ${label} a row`);
          }}
          options={WIDGET_TIMES_OPTIONS.map(timesLabel)}
          selected={timesLabel(config.times)}
          testPrefix="widget-times"
        />
      </Card>
      {rows.length > 0 ? (
        <>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Preview</Text>
          <View style={styles.preview} testID="widget-preview">
            {rows.map((row) => {
              const view = widgetRowView(row, latest?.snapshot ?? null, latest?.at ?? 0, config.times);
              return (
                <View key={widgetRowKey(row)} style={styles.previewRow}>
                  <View style={styles.badgeBox}><RowBadge row={row} /></View>
                  <Text numberOfLines={1} style={styles.previewLabel}>{row.stopName}, {row.toward}</Text>
                  {view.empty ? <Text style={styles.previewEmpty}>{view.empty}</Text> : null}
                  {view.times.map((time, index) => <Text key={index} style={[styles.previewTime, time.tone === 'live' && styles.previewLive]}>{time.text}</Text>)}
                </View>
              );
            })}
          </View>
        </>
      ) : null}
    </>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  intro: { marginTop: 4, marginBottom: 6, color: colors.mutedInk, ...typography.body },
  sectionTitle: { marginTop: 18, marginBottom: 8, color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  row: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 6, borderBottomWidth: 1, borderBottomColor: colors.border },
  badgeBox: { width: 46, alignItems: 'center' },
  badge: { alignItems: 'center', justifyContent: 'center' },
  badgeRound: { width: 28, height: 28, borderRadius: 14 },
  badgeRect: { minWidth: 40, height: 26, paddingHorizontal: 6, borderRadius: 7 },
  badgeText: { fontFamily: fontFamilies.black },
  rowCopy: { minWidth: 0, flex: 1 },
  rowTitle: { color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  rowDetail: { color: colors.mutedInk, ...typography.metadata },
  iconButton: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  iconButtonOff: { opacity: 0.3 },
  addRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  addText: { color: colors.primary, fontFamily: fontFamilies.black, fontSize: 15 },
  empty: { padding: 15, color: colors.mutedInk, ...typography.metadata },
  note: { marginTop: 8, color: colors.mutedInk, ...typography.metadata },
  linkButton: { minHeight: 44, justifyContent: 'center' },
  link: { color: colors.primary, ...typography.bodyStrong, fontSize: 14 },
  spacer: { height: 12 },
  preview: { gap: 2, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 20, backgroundColor: colors.surface },
  previewRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 6 },
  previewLabel: { minWidth: 0, flex: 1, color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 12 },
  previewEmpty: { color: colors.mutedInk, ...typography.metadata },
  previewTime: { color: colors.mutedInk, fontFamily: fontFamilies.black, fontSize: 13 },
  previewLive: { color: colors.green },
});
