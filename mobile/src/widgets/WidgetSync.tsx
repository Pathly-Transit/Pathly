import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '../auth/AuthContext';
import { beanAvatarSvg } from '../avatars/beanAvatar';
import { subscribeToSavedRoutes, type SavedRoute } from '../data/savedRoutes';
import { refreshWidgetData, setWidgetPathling, setWidgetRows } from './refreshWidgets';
import { WIDGETS_SUPPORTED } from './widgetBridge';
import { WidgetPathlingImage } from './WidgetPathlingImage';
import { effectiveWidgetRows } from './widgetModel';
import { useWidgetConfig } from './widgetStore';

/**
 * Keeps the home screen widgets in step with the app: their rows follow Settings
 * (or the rider's starred lines), and their times are fetched when the app opens and again as it
 * goes to the background, so the widget is fresh when the rider looks at the home screen. It also hands them
 * the rider's own Pathling.
 */
export function WidgetSync() {
  const { avatar, avatarLoading, user } = useAuth();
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

  // The rider's own Pathling peeks over the widgets, once it has loaded.
  const pathling = uid && !avatarLoading ? beanAvatarSvg(avatar) : null;
  useEffect(() => {
    if (!WIDGETS_SUPPORTED || !pathling) return;
    setWidgetPathling(pathling).catch(() => undefined);
  }, [pathling]);

  return WIDGETS_SUPPORTED && pathling ? <WidgetPathlingImage svg={pathling} /> : null;
}
