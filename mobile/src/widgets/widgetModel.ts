import type { SavedRoute } from '../data/savedRoutes';
import type { DirectionPrediction } from '../data/transitLive';
import type { LiveSource } from '../data/transit';
import { badgeLabel, transitModeForAgency } from '../components/RouteBadge';

/**
 * The home screen widgets' data, shared by the iOS widget (targets/widget, which reads the same
 * JSON from the app group) and the Android widget (androidWidgets.tsx). Keep the field names in
 * step with targets/widget/WidgetModel.swift.
 */

/** One line at one stop, in one direction: a row of the wide widget (the first one is the small widget). */
export type WidgetRow = {
  agencyId: LiveSource['agencyId'];
  routeId: string;
  direction1StopId: string;
  direction0StopId: string;
  /** The GTFS direction this row shows departures toward. */
  directionId: 0 | 1;
  stopName: string;
  /** "to Bronx Zoo". */
  toward: string;
  /** What the badge says: "Q44", "7", "PJ". */
  badge: string;
  /** The subway's round sign, or every other mode's rounded rectangle. */
  badgeShape: 'circle' | 'rect';
  /** "#0039A6". */
  color: string;
  /** "#FFFFFF", or black on the yellow subway lines. */
  textColor: string;
};

/** How many departures each wide widget row shows. */
export type WidgetTimesCount = 1 | 2 | 3;
export const WIDGET_TIMES_OPTIONS: readonly WidgetTimesCount[] = [1, 2, 3];

/** The rider's choice in Settings -> Home screen widget. `rows: null` is "my starred lines". */
export type WidgetConfig = { rows: WidgetRow[] | null; times: WidgetTimesCount };
export const DEFAULT_WIDGET_CONFIG: WidgetConfig = { rows: null, times: 2 };

/** The wide widget fits this many rows (layout 1, no header row). */
export const MAX_WIDGET_ROWS = 3;

/** A departure as a moment, so the widget can count down without asking again. */
export type WidgetDeparture = { at: number; live: boolean };
export type WidgetSnapshot = {
  /** When these times were fetched (ms). */
  updatedAt: number;
  rows: { key: string; departures: WidgetDeparture[] }[];
};

/** Live minutes are trusted this long after a refresh; then the widget shows clock times in gray. */
export const WIDGET_FRESH_MS = 3 * 60_000;

/** Times further out than this show as a clock time even when fresh ("1:05 PM", not "65 min"). */
const MAX_MINUTES = 59;

/** The same row, wherever it's stored. */
export const widgetRowKey = (row: Pick<WidgetRow, 'agencyId' | 'routeId' | 'directionId' | 'direction1StopId' | 'direction0StopId'>) =>
  `${row.agencyId}:${row.routeId}:${row.directionId}:${row.directionId === 1 ? row.direction1StopId : row.direction0StopId}`;

const hex = (color: string) => (color.startsWith('#') ? color : `#${color}`).toUpperCase();

/** Light badge colors (the yellow N, Q, R, W) take black lettering, as the MTA's signs do. */
function isLight(color: string): boolean {
  const value = /^#?([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!value) return false;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6;
}

/** "to Bronx Zoo", from a saved stop's headsign ("Bronx Zoo" or already "to …"). */
const towardText = (headsign: string | null, fallback: string) => {
  const text = (headsign ?? '').trim() || fallback;
  return /^to\s/i.test(text) ? text : `to ${text}`;
};

/** Each saved line's stops as widget rows, starred lines first, in the order they were saved. */
export function widgetRowsFromSaved(saved: readonly SavedRoute[]): WidgetRow[] {
  const ordered = [...saved.filter((route) => route.favorite), ...saved.filter((route) => !route.favorite)];
  return ordered.flatMap((route) => {
    const mode = transitModeForAgency(route.agencyName);
    const badge = badgeLabel({ agency: route.agencyName, shortName: route.shortName });
    const color = hex(route.color || '#0B4F9C');
    const base = {
      agencyId: route.agencyId,
      routeId: route.routeId,
      direction1StopId: route.direction1?.stopId ?? '',
      direction0StopId: route.direction0?.stopId ?? '',
      badge: badge || route.shortName,
      badgeShape: mode === 'subway' ? 'circle' as const : 'rect' as const,
      color,
      textColor: mode === 'subway' && isLight(color) ? '#000000' : '#FFFFFF',
    };
    const rows: WidgetRow[] = [];
    for (const directionId of [1, 0] as const) {
      const stop = directionId === 1 ? route.direction1 : route.direction0;
      // Both stop ids go to the backend, so a direction's row needs the other's stop too (either will do).
      if (!stop?.stopId) continue;
      rows.push({
        ...base,
        direction1StopId: base.direction1StopId || stop.stopId,
        direction0StopId: base.direction0StopId || stop.stopId,
        directionId,
        stopName: stop.name || route.routeName,
        toward: towardText(stop.headsign, route.routeName),
      });
    }
    return rows;
  });
}

/** The rows the widgets show: the rider's own, or with none picked, their starred lines (one direction each). */
export function effectiveWidgetRows(config: WidgetConfig, saved: readonly SavedRoute[]): WidgetRow[] {
  if (config.rows) return config.rows.slice(0, MAX_WIDGET_ROWS);
  const starred = widgetRowsFromSaved(saved.filter((route) => route.favorite));
  const firstPerLine = starred.filter((row, index) => starred.findIndex((other) => other.agencyId === row.agencyId && other.routeId === row.routeId) === index);
  return firstPerLine.slice(0, MAX_WIDGET_ROWS);
}

/** A row's departures from one live answer: minutes from `fetchedAt` turned into moments. */
export function widgetDepartures(row: WidgetRow, predictions: { towardDirection1: readonly DirectionPrediction[]; towardDirection0: readonly DirectionPrediction[] }, fetchedAt: number): WidgetDeparture[] {
  const list = row.directionId === 1 ? predictions.towardDirection1 : predictions.towardDirection0;
  return list
    .map((prediction) => ({ at: fetchedAt + Math.round(prediction.minutes * 60_000), live: prediction.live }))
    .sort((a, b) => a.at - b.at)
    .slice(0, 6);
}

/** "2:14 PM" or, `withPeriod` off, "2:14". */
export function widgetClock(at: number, withPeriod = true): string {
  const date = new Date(at);
  const hour = date.getHours();
  const text = `${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;
  return withPeriod ? `${text} ${hour < 12 ? 'AM' : 'PM'}` : text;
}

export type WidgetTime = { text: string; tone: 'live' | 'scheduled' };
export type WidgetRowView = { row: WidgetRow; times: WidgetTime[]; empty: string | null };

const upcoming = (departures: readonly WidgetDeparture[], now: number) => departures.filter((departure) => departure.at >= now - 30_000);

/**
 * A wide widget row's times at `now`: fresh ones as minutes ("4, 13, 25 min"), green when live;
 * once the refresh is old, clock times in gray ("2:14, 2:23 PM"), which stay right until they pass.
 */
export function widgetRowView(row: WidgetRow, snapshot: WidgetSnapshot | null, now: number, count: WidgetTimesCount): WidgetRowView {
  const departures = upcoming(snapshot?.rows.find((entry) => entry.key === widgetRowKey(row))?.departures ?? [], now).slice(0, count);
  if (!snapshot) return { row, times: [], empty: 'Open Pathly' };
  if (departures.length === 0) return { row, times: [], empty: 'None soon' };
  const fresh = now - snapshot.updatedAt < WIDGET_FRESH_MS;
  const minutes = departures.map((departure) => Math.max(0, Math.round((departure.at - now) / 60_000)));
  const asMinutes = fresh && minutes.every((value) => value <= MAX_MINUTES);
  const last = departures.length - 1;
  return {
    row,
    empty: null,
    times: departures.map((departure, index) => {
      const text = asMinutes
        ? (index === last ? `${minutes[index]} min` : `${minutes[index]},`)
        : (index === last ? widgetClock(departure.at) : `${widgetClock(departure.at, false)},`);
      return { text, tone: fresh && departure.live ? 'live' : 'scheduled' };
    }),
  };
}

/**
 * The small widget at `now`: the next departure big, as live minutes right after a refresh or a
 * clock time otherwise, and under it either the next two times or when it last updated.
 */
export type WidgetSmallView = { row: WidgetRow; big: string; period: string | null; tone: 'live' | 'scheduled'; detail: string } | { row: WidgetRow | null; big: null; detail: string };
export function widgetSmallView(row: WidgetRow | undefined, snapshot: WidgetSnapshot | null, now: number): WidgetSmallView {
  if (!row) return { row: null, big: null, detail: 'Star a line in Pathly to see it here.' };
  if (!snapshot) return { row, big: null, detail: 'Open Pathly to load times.' };
  const departures = upcoming(snapshot.rows.find((entry) => entry.key === widgetRowKey(row))?.departures ?? [], now);
  const [next, ...later] = departures;
  if (!next) return { row, big: null, detail: 'No departures soon.' };
  const fresh = now - snapshot.updatedAt < WIDGET_FRESH_MS;
  const minutes = Math.max(0, Math.round((next.at - now) / 60_000));
  if (fresh && next.live && minutes <= MAX_MINUTES) {
    return { row, big: `${minutes} min`, period: null, tone: 'live', detail: `Updated at ${widgetClock(snapshot.updatedAt)}` };
  }
  const clock = widgetClock(next.at);
  const then = later.slice(0, 2).map((departure) => widgetClock(departure.at, false));
  return { row, big: clock.split(' ')[0]!, period: clock.split(' ')[1] ?? null, tone: 'scheduled', detail: then.length ? `then ${then.join(', ')}` : `Updated at ${widgetClock(snapshot.updatedAt)}` };
}

/** The refresh pill's words: when it last updated. */
export const widgetStamp = (snapshot: WidgetSnapshot | null) => (snapshot ? widgetClock(snapshot.updatedAt) : 'Refresh');

/** What the home screen widgets are drawn from (widgetBridge hands it to each platform). */
export type WidgetState = {
  rows: readonly WidgetRow[];
  times: WidgetTimesCount;
  snapshot: WidgetSnapshot | null;
  /** The rider's own Pathling as SVG (beanAvatarSvg), or null for the default one. */
  pathling: string | null;
};
