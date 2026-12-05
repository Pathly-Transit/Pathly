import { fetchRoutesLiveData } from '../data/transitLive';
import { publishToWidgets } from './widgetBridge';
import { widgetDepartures, widgetRowKey, type WidgetRow, type WidgetSnapshot } from './widgetModel';
import { loadWidgetConfig, loadWidgetPathling, loadWidgetRows, loadWidgetSnapshot, saveWidgetPathling, saveWidgetRows, saveWidgetSnapshot } from './widgetStore';

/** A refresh more often than this reuses the last one (the app calls it on every trip to the background). */
const MIN_REFRESH_MS = 60_000;

let lastRefresh = 0;
let pending: Promise<WidgetSnapshot | null> | null = null;

/** Sends the stored rows, settings and times to the home screen widgets as they are. */
export async function publishWidgetState(): Promise<void> {
  const [rows, config, snapshot, pathling] = await Promise.all([loadWidgetRows(), loadWidgetConfig(), loadWidgetSnapshot(), loadWidgetPathling()]);
  await publishToWidgets({ rows, times: config.times, snapshot, pathling });
}

/** Puts the rider's own Pathling (as SVG) on the widgets, redrawing them when it changed. */
export async function setWidgetPathling(svg: string): Promise<void> {
  if (await loadWidgetPathling() === svg) return;
  await saveWidgetPathling(svg);
  await publishWidgetState();
}

/** Sets the rows the widgets show (from Settings, or the rider's starred lines) and redraws them. */
export async function setWidgetRows(rows: readonly WidgetRow[]): Promise<void> {
  const current = await loadWidgetRows();
  const same = current.length === rows.length && current.every((row, index) => widgetRowKey(row) === widgetRowKey(rows[index]!) && row.stopName === rows[index]!.stopName);
  if (same) return;
  await saveWidgetRows(rows);
  await refreshWidgetData({ force: true }).catch(() => publishWidgetState());
}

/**
 * Fetches live times for the widget rows, stores them, and redraws the widgets. A row whose line
 * failed keeps its last times. Without `force`, a refresh within a minute of the last is skipped.
 */
export async function refreshWidgetData({ force = false }: { force?: boolean } = {}): Promise<WidgetSnapshot | null> {
  if (pending) return pending;
  if (!force && Date.now() - lastRefresh < MIN_REFRESH_MS) return loadWidgetSnapshot();
  pending = (async () => {
    try {
      const [rows, config, previous, pathling] = await Promise.all([loadWidgetRows(), loadWidgetConfig(), loadWidgetSnapshot(), loadWidgetPathling()]);
      if (rows.length === 0) {
        await publishToWidgets({ rows, times: config.times, snapshot: previous, pathling });
        return previous;
      }
      const results = await fetchRoutesLiveData(rows.map((row) => ({
        agencyId: row.agencyId,
        routeId: row.routeId,
        direction1StopId: row.direction1StopId,
        direction0StopId: row.direction0StopId,
        direction1Index: 0,
      })));
      lastRefresh = Date.now();
      const snapshot: WidgetSnapshot = {
        updatedAt: lastRefresh,
        rows: rows.map((row, index) => {
          const key = widgetRowKey(row);
          const result = results[index];
          return { key, departures: result ? widgetDepartures(row, result.predictions, result.fetchedAt) : previous?.rows.find((entry) => entry.key === key)?.departures ?? [] };
        }),
      };
      await saveWidgetSnapshot(snapshot);
      await publishToWidgets({ rows, times: config.times, snapshot, pathling });
      return snapshot;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** For tests. */
export function resetWidgetRefreshForTests() {
  lastRefresh = 0;
  pending = null;
}
