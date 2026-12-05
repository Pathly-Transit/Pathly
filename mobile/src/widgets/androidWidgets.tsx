import type { ReactNode } from 'react';
import { FlexWidget, OverlapWidget, SvgWidget, TextWidget } from 'react-native-android-widget';

import { widgetRowView, widgetSmallView, widgetStamp, type WidgetRow, type WidgetSnapshot, type WidgetTimesCount } from './widgetModel';

/**
 * Pathly's Android home screen widgets, drawn the way the iOS ones are (targets/widget): the
 * small one shows one line at one stop, the wide one up to three rows. The rider's Pathling peeks
 * over the top of both; tapping the refresh button fetches new times (androidWidgetTask.ts).
 */
export const ANDROID_SMALL_WIDGET = 'PathlySmall';
export const ANDROID_WIDE_WIDGET = 'PathlyWide';

type Hex = `#${string}`;
type Palette = { card: Hex; ink: Hex; muted: Hex; live: Hex; buttonBg: Hex; buttonInk: Hex; divider: Hex };
const LIGHT: Palette = { card: '#FFFFFF', ink: '#1F2937', muted: '#657386', live: '#15803D', buttonBg: '#E6F3FF', buttonInk: '#0B4F9C', divider: '#DCE7F2' };
const DARK: Palette = { card: '#1B1C1F', ink: '#F2F4F7', muted: '#A0A8B4', live: '#4ADE80', buttonBg: '#22324A', buttonInk: '#8DBBFF', divider: '#2A2D33' };

const FONT = { bold: 'Nunito_800ExtraBold', black: 'Nunito_900Black' };

/** The default Pathling, peeking: its face and hair over the card's top edge. */
/** The default Pathling, until the app hands over the rider's own. */
const PATHLING_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M76 27C96 27 108 43 108 64C108 94 87 115 59 115C36 115 23 102 23 85C23 70 34 65 39 53C44 39 52 27 76 27Z" fill="#DFD3B6"/><circle cx="51" cy="59" r="5" fill="#242728"/><circle cx="83" cy="59" r="5" fill="#242728"/><path d="M56 31Q60 9 91 16Q88 29 74 28Q82 23 82 21Q65 22 56 31Z" fill="#242728"/></svg>';
const refreshSvg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>`;

/** The Pathling's strip above the card. */
const STRIP = 22;
const PATHLING = 44;

const asHex = (color: string): Hex => (color.startsWith('#') ? color : `#${color}`) as Hex;

function Badge({ row }: { row: WidgetRow }) {
  const round = row.badgeShape === 'circle';
  return (
    <FlexWidget
      style={{
        height: round ? 26 : 24,
        width: round ? 26 : 'wrap_content',
        paddingHorizontal: round ? 0 : 6,
        borderRadius: round ? 13 : 6,
        backgroundColor: asHex(row.color),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <TextWidget style={{ color: asHex(row.textColor), fontFamily: FONT.black, fontSize: round ? 14 : 12 }} text={row.badge} />
    </FlexWidget>
  );
}

/** The card under the peeking Pathling; `pill` sits in the strip at the right. */
function Peeking({ children, palette, pathling, pill }: { children: ReactNode; palette: Palette; pathling: string | null | undefined; pill?: ReactNode }) {
  return (
    <OverlapWidget clickAction="OPEN_APP" style={{ height: 'match_parent', width: 'match_parent' }}>
      <SvgWidget style={{ height: PATHLING, width: PATHLING, marginLeft: 12 }} svg={pathling ?? PATHLING_SVG} />
      {pill}
      <FlexWidget
        clickAction="OPEN_APP"
        style={{ height: 'match_parent', width: 'match_parent', marginTop: STRIP, backgroundColor: palette.card, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'column' }}
      >
        {children}
      </FlexWidget>
    </OverlapWidget>
  );
}

type WidgetProps = { rows: readonly WidgetRow[]; times: WidgetTimesCount; snapshot: WidgetSnapshot | null; pathling?: string | null; now: number; dark?: boolean; refreshing?: boolean };

/** One line at one stop: the next departure big, live minutes in green right after a refresh. */
export function SmallWidget({ dark = false, now, pathling, refreshing = false, rows, snapshot }: WidgetProps) {
  const palette = dark ? DARK : LIGHT;
  const view = widgetSmallView(rows[0], snapshot, now);
  return (
    <Peeking palette={palette} pathling={pathling}>
      {view.row ? (
        <FlexWidget style={{ width: 'match_parent', flexDirection: 'row', alignItems: 'center', flexGap: 8 }}>
          <Badge row={view.row} />
          <FlexWidget style={{ flex: 1 }}><TextWidget maxLines={1} style={{ color: palette.muted, fontFamily: FONT.bold, fontSize: 12 }} text={view.row.toward} truncate="END" /></FlexWidget>
        </FlexWidget>
      ) : null}
      {view.row ? <TextWidget maxLines={2} style={{ marginTop: 4, color: palette.ink, fontFamily: FONT.bold, fontSize: 13 }} text={view.row.stopName} truncate="END" /> : null}
      <FlexWidget style={{ flex: 1, width: 'match_parent' }} />
      {view.big ? (
        <FlexWidget style={{ flexDirection: 'row', alignItems: 'flex-end', flexGap: 5 }}>
          <TextWidget style={{ color: refreshing ? palette.muted : view.tone === 'live' ? palette.live : palette.ink, fontFamily: FONT.black, fontSize: 28 }} text={view.big} />
          {view.period ? <TextWidget style={{ marginBottom: 4, color: palette.ink, fontFamily: FONT.bold, fontSize: 13 }} text={view.period} /> : null}
        </FlexWidget>
      ) : null}
      <FlexWidget style={{ width: 'match_parent', flexDirection: 'row', alignItems: 'center', flexGap: 6 }}>
        <FlexWidget style={{ flex: 1 }}><TextWidget maxLines={2} style={{ color: palette.muted, fontFamily: FONT.bold, fontSize: 11 }} text={refreshing ? 'Updating…' : view.detail} truncate="END" /></FlexWidget>
        <FlexWidget accessibilityLabel="Refresh live times" clickAction="REFRESH" style={{ height: 30, width: 30, borderRadius: 15, backgroundColor: palette.buttonBg, alignItems: 'center', justifyContent: 'center' }}>
          <SvgWidget style={{ height: 16, width: 16 }} svg={refreshSvg(palette.buttonInk)} />
        </FlexWidget>
      </FlexWidget>
    </Peeking>
  );
}

/** Up to three rows, each a line at a stop with its next times; the refresh pill shares the Pathling's strip. */
export function WideWidget({ dark = false, now, pathling, refreshing = false, rows, snapshot, times }: WidgetProps) {
  const palette = dark ? DARK : LIGHT;
  const pill = (
    <FlexWidget style={{ width: 'match_parent', flexDirection: 'row', justifyContent: 'flex-end', paddingRight: 14 }}>
      <FlexWidget
        accessibilityLabel="Refresh live times"
        clickAction="REFRESH"
        style={{ height: 22, paddingHorizontal: 9, borderRadius: 11, backgroundColor: palette.card, flexDirection: 'row', alignItems: 'center', flexGap: 5 }}
      >
        <TextWidget style={{ color: palette.buttonInk, fontFamily: FONT.bold, fontSize: 12 }} text={refreshing ? 'Updating…' : widgetStamp(snapshot)} />
        <SvgWidget style={{ height: 13, width: 13 }} svg={refreshSvg(palette.buttonInk)} />
      </FlexWidget>
    </FlexWidget>
  );
  return (
    <Peeking palette={palette} pathling={pathling} pill={pill}>
      {rows.length === 0 ? (
        <TextWidget style={{ marginTop: 10, color: palette.muted, fontFamily: FONT.bold, fontSize: 13 }} text="Star a line in Pathly, or pick rows in Settings, to see it here." />
      ) : rows.map((row, index) => {
        const view = widgetRowView(row, snapshot, now, times);
        return (
          <FlexWidget
            key={`${row.agencyId}:${row.routeId}:${row.directionId}`}
            style={{ flex: 1, width: 'match_parent', flexDirection: 'row', alignItems: 'center', flexGap: 10, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: palette.divider }}
          >
            <FlexWidget style={{ width: 44, alignItems: 'center' }}><Badge row={row} /></FlexWidget>
            <FlexWidget style={{ flex: 1, flexDirection: 'column' }}>
              <TextWidget maxLines={1} style={{ color: palette.ink, fontFamily: FONT.bold, fontSize: 13 }} text={row.stopName} truncate="END" />
              <TextWidget maxLines={1} style={{ color: palette.muted, fontFamily: FONT.bold, fontSize: 11 }} text={row.toward} truncate="END" />
            </FlexWidget>
            <FlexWidget style={{ flexDirection: 'row', alignItems: 'center', flexGap: 4 }}>
              {view.empty ? <TextWidget style={{ color: palette.muted, fontFamily: FONT.bold, fontSize: 12 }} text={view.empty} /> : null}
              {view.times.map((time, at) => (
                <TextWidget key={at} style={{ color: time.tone === 'live' ? palette.live : palette.muted, fontFamily: FONT.black, fontSize: 15 }} text={time.text} />
              ))}
            </FlexWidget>
          </FlexWidget>
        );
      })}
    </Peeking>
  );
}

/** The widget named `name`, light and dark. */
export function renderAndroidWidget(name: string, props: Omit<WidgetProps, 'dark'>) {
  const Widget = name === ANDROID_SMALL_WIDGET ? SmallWidget : WideWidget;
  return { light: <Widget {...props} />, dark: <Widget {...props} dark={true} /> };
}
