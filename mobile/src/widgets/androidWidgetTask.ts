import type { WidgetTaskHandlerProps } from 'react-native-android-widget';

import { auth } from '../lib/firebase';
import { renderAndroidWidget } from './androidWidgets';
import { refreshWidgetData } from './refreshWidgets';
import { loadWidgetConfig, loadWidgetPathling, loadWidgetRows, loadWidgetSnapshot } from './widgetStore';

/** When Android asks a widget to update (about every 30 minutes) and its times are older than this, fetch new ones. */
const STALE_ON_UPDATE_MS = 10 * 60_000;

/**
 * Runs, without the app open, when a Pathly widget is added, updated, resized or tapped. Draws it
 * from the stored times, and fetches new ones when Refresh is tapped or the stored ones are old.
 */
export async function androidWidgetTask({ clickAction, renderWidget, widgetAction, widgetInfo }: WidgetTaskHandlerProps): Promise<void> {
  if (widgetAction === 'WIDGET_DELETED') return;
  const [rows, config, snapshot, pathling] = await Promise.all([loadWidgetRows(), loadWidgetConfig(), loadWidgetSnapshot(), loadWidgetPathling()]);
  const draw = (refreshing: boolean, current = snapshot) => renderWidget(renderAndroidWidget(widgetInfo.widgetName, { rows, times: config.times, snapshot: current, pathling, now: Date.now(), refreshing }));

  const refreshing = widgetAction === 'WIDGET_CLICK' ? clickAction === 'REFRESH' : !snapshot || Date.now() - snapshot.updatedAt > STALE_ON_UPDATE_MS;
  draw(refreshing && widgetAction === 'WIDGET_CLICK');
  if (!refreshing || rows.length === 0) return;
  try {
    // The rider's sign-in is restored from storage before live times can be asked for.
    await auth?.authStateReady?.();
    const fresh = await refreshWidgetData({ force: true });
    draw(false, fresh ?? snapshot);
  } catch {
    draw(false);
  }
}

