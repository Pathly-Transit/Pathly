import AsyncStorage from '@react-native-async-storage/async-storage';

import { readCache, writeCache } from './deviceCache';
import type { AlternativeRide, Itinerary, TripDeparture } from './tripPlanning';

/**
 * The other departures of each ride of the trip under way, and the other lines that go its way, so they can still be picked after the
 * app restarts. Kept apart from the trip itself, whose record holds only what was selected.
 */
const keyFor = (uid: string) => `pathly.tripDepartures.v1:${uid}`;
/** No trip runs longer than this. */
const MAX_AGE_MS = 24 * 60 * 60_000;

type SavedMenus = { sessionId: string; menus: (TripDeparture[] | null)[]; lines?: (AlternativeRide[] | null)[] };

const menusOf = (itinerary: Itinerary) => itinerary.steps.flatMap((step) => (step.kind === 'transit' ? [step.departures ?? null] : []));

const linesOf = (itinerary: Itinerary) => itinerary.steps.flatMap((step) => (step.kind === 'transit' ? [step.alternatives ?? null] : []));

/** Saves a trip's departures; one that has none leaves nothing saved. */
export async function saveDepartures(uid: string, sessionId: string, itinerary: Itinerary): Promise<void> {
  const menus = menusOf(itinerary);
  const lines = linesOf(itinerary);
  if (menus.some((menu) => menu) || lines.some((line) => line)) await writeCache<SavedMenus>(keyFor(uid), { sessionId, menus, ...(lines.some((line) => line) ? { lines } : {}) });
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

const isPlace = (value: unknown): boolean => {
  const place = value as Partial<AlternativeRide['from']> | null;
  return typeof place?.name === 'string' && Number.isFinite(Date.parse(String(place.time))) && Number.isFinite(place.location?.lat) && Number.isFinite(place.location?.lng);
};
const isRide = (value: unknown): value is AlternativeRide => {
  const ride = value as Partial<AlternativeRide> | null;
  return ride?.kind === 'transit' && typeof ride.line?.name === 'string' && typeof ride.agency?.name === 'string' && isPlace(ride.from) && isPlace(ride.to)
    && Array.isArray(ride.path) && (ride.stops === undefined || (Array.isArray(ride.stops) && ride.stops.every(isPlace)))
    && (ride.departures === undefined || (Array.isArray(ride.departures) && ride.departures.every(isDeparture)));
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
      const lines = Array.isArray(saved.lines) ? saved.lines[leg] : null;
      leg += 1;
      return {
        ...step,
        ...(Array.isArray(menu) && menu.every(isDeparture) ? { departures: menu } : {}),
        ...(Array.isArray(lines) && lines.every(isRide) ? { alternatives: lines } : {}),
      };
    }),
  };
}
