import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import { DEFAULT_WIDGET_CONFIG, MAX_WIDGET_ROWS, WIDGET_TIMES_OPTIONS, type WidgetConfig, type WidgetRow, type WidgetSnapshot } from './widgetModel';

/**
 * Where the widgets' data lives on this device: the rider's widget settings, the rows the widgets
 * show (their own, or their starred lines), and the last times fetched. The widget is the phone's,
 * not the account's, so these aren't synced. The platform bridge (widgetBridge) copies them where
 * the home screen can read them.
 */
const CONFIG_KEY = 'pathly.widget.config.v1';
const ROWS_KEY = 'pathly.widget.rows.v1';
const SNAPSHOT_KEY = 'pathly.widget.snapshot.v1';
const PATHLING_KEY = 'pathly.widget.pathling.v1';

const isRow = (value: unknown): value is WidgetRow => {
  const row = value as Partial<WidgetRow> | null;
  return !!row && typeof row.agencyId === 'string' && typeof row.routeId === 'string' && (row.directionId === 0 || row.directionId === 1)
    && typeof row.direction1StopId === 'string' && typeof row.direction0StopId === 'string' && typeof row.badge === 'string';
};

export function normalizeWidgetConfig(value: unknown): WidgetConfig {
  const saved = value as Partial<WidgetConfig> | null;
  const times = WIDGET_TIMES_OPTIONS.includes(saved?.times as never) ? saved!.times! : DEFAULT_WIDGET_CONFIG.times;
  const rows = Array.isArray(saved?.rows) ? saved!.rows!.filter(isRow).slice(0, MAX_WIDGET_ROWS) : null;
  return { rows, times };
}

const readJson = async (key: string): Promise<unknown> => {
  try {
    const text = await AsyncStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

let configCache: WidgetConfig | null = null;
const listeners = new Set<(config: WidgetConfig) => void>();

export async function loadWidgetConfig(): Promise<WidgetConfig> {
  configCache ??= normalizeWidgetConfig(await readJson(CONFIG_KEY));
  return configCache;
}

export async function saveWidgetConfig(config: WidgetConfig): Promise<void> {
  configCache = normalizeWidgetConfig(config);
  listeners.forEach((listener) => listener(configCache!));
  await AsyncStorage.setItem(CONFIG_KEY, JSON.stringify(configCache));
}

/** The widget settings, kept current across screens. Null until loaded. */
export function useWidgetConfig(): WidgetConfig | null {
  const [config, setConfig] = useState<WidgetConfig | null>(configCache);
  useEffect(() => {
    let live = true;
    listeners.add(setConfig);
    loadWidgetConfig().then((loaded) => { if (live) setConfig(loaded); }).catch(() => undefined);
    return () => {
      live = false;
      listeners.delete(setConfig);
    };
  }, []);
  return config;
}

export async function loadWidgetRows(): Promise<WidgetRow[]> {
  const rows = await readJson(ROWS_KEY);
  return Array.isArray(rows) ? rows.filter(isRow) : [];
}

export const saveWidgetRows = (rows: readonly WidgetRow[]) => AsyncStorage.setItem(ROWS_KEY, JSON.stringify(rows));

export async function loadWidgetSnapshot(): Promise<WidgetSnapshot | null> {
  const snapshot = await readJson(SNAPSHOT_KEY) as WidgetSnapshot | null;
  return snapshot && typeof snapshot.updatedAt === 'number' && Array.isArray(snapshot.rows) ? snapshot : null;
}

export const saveWidgetSnapshot = (snapshot: WidgetSnapshot) => AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));

/** The rider's own Pathling as SVG, kept so the Android widget can draw it without the app open. */
export async function loadWidgetPathling(): Promise<string | null> {
  try {
    const svg = await AsyncStorage.getItem(PATHLING_KEY);
    return svg?.startsWith('<svg') ? svg : null;
  } catch {
    return null;
  }
}
export const saveWidgetPathling = (svg: string) => AsyncStorage.setItem(PATHLING_KEY, svg);

/** For tests: forget the in-memory settings. */
export function resetWidgetStoreForTests() {
  configCache = null;
  listeners.clear();
}
