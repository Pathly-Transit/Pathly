import { useEffect, useRef } from 'react';

import type { ActiveTripRuntime } from '../data/enrouteNavigation';
import { nextIfMissed } from '../data/leaveWithin';
import type { Itinerary } from '../data/tripPlanning';
import { useClock } from './useClock';
import type { ActiveTripCoordinator } from './useActiveTrip';

const RETRY_MS = 30_000;

/** Moves a trip under way to the next departure when the rider didn't leave in time for its first ride. */
export function useMissedDeparture(active: ActiveTripRuntime | null, expected: Itinerary | null, remainingWalkSeconds: number | undefined, change: ActiveTripCoordinator['changeDepartures']) {
  const now = useClock(15_000);
  const tried = useRef<{ fingerprint: string; at: number } | null>(null);
  useEffect(() => {
    if (!active || !expected) return;
    const { fingerprint } = active.selection;
    if (tried.current?.fingerprint === fingerprint && now - tried.current.at < RETRY_MS) return;
    const itinerary = nextIfMissed(active.itinerary, expected, active.cursor, remainingWalkSeconds, now);
    if (!itinerary) return;
    tried.current = { fingerprint, at: now };
    void change({ sessionId: active.sessionId, selectionFingerprint: fingerprint, itinerary });
  }, [active, change, expected, now, remainingWalkSeconds]);
}
