import type { WidgetState } from './widgetModel';

/** No home screen widgets on the web: nothing to publish. iOS and Android have their own bridge. */
export async function publishToWidgets(_state: WidgetState): Promise<void> {
  return undefined;
}

/** The platform has home screen widgets (Settings shows their page). */
export const WIDGETS_SUPPORTED = false;
