import { createContext, useContext, useEffect, useState } from 'react';

/** How far a page's map is turned from north, shared between the map and its compass button. */
export type MapBearing = {
  get: () => number;
  set: (bearing: number) => void;
  subscribe: (listener: () => void) => () => void;
  /** The map itself, while there is one: turns it back to north. */
  setReset: (reset: (() => void) | null) => void;
  reset: () => void;
};

export function createMapBearing(): MapBearing {
  let bearing = 0;
  let onReset: (() => void) | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => bearing,
    set: (next) => {
      const wrapped = ((next % 360) + 360) % 360;
      if (wrapped === bearing) return;
      bearing = wrapped;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setReset: (reset) => {
      onReset = reset;
    },
    reset: () => onReset?.(),
  };
}

export const MapBearingContext = createContext<MapBearing | null>(null);

/** One map page's bearing. */
export function useMapBearingStore(): MapBearing {
  const [store] = useState(createMapBearing);
  return store;
}

/** Turned less than this counts as facing north. */
const NORTH_DEGREES = 1;

export function isTurned(bearing: number): boolean {
  return Math.min(bearing, 360 - bearing) > NORTH_DEGREES;
}

/** For the map: ties it to its page's compass (if it has one), returning where to report its bearing. */
export function usePublishedBearing(reset: () => void): MapBearing | null {
  const store = useContext(MapBearingContext);
  useEffect(() => {
    if (!store) return undefined;
    store.setReset(reset);
    return () => {
      store.setReset(null);
      store.set(0);
    };
    // `reset` only reads refs, so the first one stays good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  return store;
}
