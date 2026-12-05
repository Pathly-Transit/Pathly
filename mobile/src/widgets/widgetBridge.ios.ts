import { ExtensionStorage } from '@bacons/apple-targets';

import { auth } from '../lib/firebase';
import type { WidgetState } from './widgetModel';

/** Shared with the widget extension (app.config.js and targets/widget/expo-target.config.js). */
export const WIDGET_APP_GROUP = 'group.com.mpaxos.pathly';

const storage = new ExtensionStorage(WIDGET_APP_GROUP);

/**
 * Hands the widget extension (targets/widget) its rows, the last times and what it needs to
 * refresh them itself: the signed-in rider's Firebase refresh token, kept in the app group that
 * only Pathly and its widget can read. The widget trades it for a short-lived ID token to call
 * getRoutesLiveStatus, as the app does.
 */
export async function publishToWidgets({ rows, snapshot, times }: WidgetState): Promise<void> {
  storage.set('widget.rows', JSON.stringify(rows));
  storage.set('widget.times', times);
  if (snapshot) storage.set('widget.snapshot', JSON.stringify(snapshot));
  const user = auth?.currentUser;
  storage.set('widget.auth', user?.refreshToken
    ? JSON.stringify({
      refreshToken: user.refreshToken,
      apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY ?? '',
      projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? '',
    })
    : undefined);
  ExtensionStorage.reloadWidget();
}

/** The rider's own Pathling as a base64 PNG (WidgetPathlingImage draws it), for the widget's peeking Pathling. */
export function publishPathlingImage(base64Png: string): void {
  storage.set('widget.pathling', base64Png);
  ExtensionStorage.reloadWidget();
}

export const WIDGETS_SUPPORTED = true;
