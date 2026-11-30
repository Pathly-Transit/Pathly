import AsyncStorage from '@react-native-async-storage/async-storage';

import { readCache, writeCache } from './deviceCache';
import type { Itinerary, TripDeparture } from './tripPlanning';

/**
 * The other departures of each ride of the trip under way, so they can still be picked after the
 * app restarts. Kept apart from the trip itself, whose record holds only what was selected.
 */
const keyFor = (uid: string) => `pathly.tripDepartures.v1:${uid}`;
/** No trip runs longer than this. */
const MAX_AGE_MS = 24 * 60 * 60_000;

type SavedMenus = { sessionId: string; menus: (TripDeparture[] | null)[] };

const menusOf = (itinerary: Itinerary) => itinerary.steps.flatMap((step) => (step.kind === 'transit' ? [step.departures ?? null] : []));

/** Saves a trip's departures; one that has none leaves nothing saved. */
export async function saveDepartures(uid: string, sessionId: string, itinerary: Itinerary): Promise<void> {
  const menus = menusOf(itinerary);
  if (menus.some((menu) => menu)) await writeCache<SavedMenus>(keyFor(uid), { sessionId, menus });
  else await clearDepartures(uid);
}

export async function clearDepartures(uid: string): Promise<void> {
  await AsyncStorage.removeItem(keyFor(uid)).catch(() => undefined);
}

const isDeparture = (value: unknown): value is TripDeparture => {
  const option = value as Partial<TripDeparture> | null;
  return typeof option?.departs === 'string' && Number.isFinite(Date.parse(option.departs))
    && typeof option.arrives === 'string' && Number.isFinite(Date.parse(option.arrives));
};

/** The restored trip with its rides' saved departures; as it was when none were saved for it. */
export async function withSavedDepartures(uid: string, sessionId: string, itinerary: Itinerary): Promise<Itinerary> {
  const saved = await readCache<SavedMenus>(keyFor(uid), MAX_AGE_MS);
  if (saved?.sessionId !== sessionId || !Array.isArray(saved.menus) || saved.menus.length !== menusOf(itinerary).length) return itinerary;
  let leg = 0;
  return {
    ...itinerary,
    steps: itinerary.steps.map((step) => {
      if (step.kind !== 'transit') return step;
      const menu = saved.menus[leg];
      leg += 1;
      return Array.isArray(menu) && menu.every(isDeparture) ? { ...step, departures: menu } : step;
    }),
  };
}
