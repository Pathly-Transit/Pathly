import { requestWidgetUpdate } from 'react-native-android-widget';

import { ANDROID_SMALL_WIDGET, ANDROID_WIDE_WIDGET, renderAndroidWidget } from './androidWidgets';
import type { WidgetState } from './widgetModel';

/** Redraws every Pathly widget on the home screen from this state. */
export async function publishToWidgets(state: WidgetState): Promise<void> {
  const props = { rows: state.rows, times: state.times, snapshot: state.snapshot, pathling: state.pathling, now: Date.now() };
  await Promise.all([ANDROID_SMALL_WIDGET, ANDROID_WIDE_WIDGET].map((widgetName) => requestWidgetUpdate({
    widgetName,
    renderWidget: () => renderAndroidWidget(widgetName, props),
  }).catch(() => undefined)));
}

export const WIDGETS_SUPPORTED = true;
