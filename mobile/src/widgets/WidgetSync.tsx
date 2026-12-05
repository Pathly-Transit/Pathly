import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '../auth/AuthContext';
import { subscribeToSavedRoutes, type SavedRoute } from '../data/savedRoutes';
import { refreshWidgetData, setWidgetRows } from './refreshWidgets';
import { WIDGETS_SUPPORTED } from './widgetBridge';
import { effectiveWidgetRows } from './widgetModel';
import { useWidgetConfig } from './widgetStore';

/**
 * Keeps the home screen widgets in step with the app, drawing nothing: their rows follow Settings
 * (or the rider's starred lines), and their times are fetched when the app opens and again as it
 * goes to the background, so the widget is fresh when the rider looks at the home screen.
 */
export function WidgetSync() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const config = useWidgetConfig();
  const [saved, setSaved] = useState<{ uid: string; routes: SavedRoute[] } | null>(null);

  useEffect(() => {
    if (!WIDGETS_SUPPORTED || !uid) return undefined;
    return subscribeToSavedRoutes(uid, (routes) => setSaved({ uid, routes }));
  }, [uid]);

  const routes = saved && saved.uid === uid ? saved.routes : null;
  useEffect(() => {
    // Wait for the saved lines, so starred-line rows aren't cleared while they load.
    if (!WIDGETS_SUPPORTED || !config || (!config.rows && !routes)) return;
    setWidgetRows(effectiveWidgetRows(config, routes ?? [])).catch(() => undefined);
  }, [config, routes]);

  useEffect(() => {
    if (!WIDGETS_SUPPORTED || !uid) return undefined;
    refreshWidgetData().catch(() => undefined);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'active') refreshWidgetData().catch(() => undefined);
    });
    return () => subscription.remove();
  }, [uid]);

  return null;
}
