import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  CURRENT_LOCATION_LABEL,
  hasRoutableTripPlace,
  planTrip,
  type Itinerary,
  type ResumePlanRequest,
  type TripEndpoints,
  type TripFilters,
  type TripMode,
  type TripPlanProblem,
} from '../data/tripPlanning';
import type { RoutePreference, TripTimeChoice } from '../data/transit';
import type { Coordinates } from './useCurrentLocation';

export type TripPlanState =
  | { status: 'loading' }
  | { status: 'loaded'; itineraries: Itinerary[]; fetchedAt: number; refreshing: boolean; resumeRequest: ResumePlanRequest }
  | { status: 'problem'; problem: TripPlanProblem; field?: 'origin' | 'destination' };

type UseTripPlanOptions = {
  endpoints: TripEndpoints;
  time: TripTimeChoice;
  preference: RoutePreference;
  modes: readonly TripMode[];
  /** Whether ferries may be ridden (the Ferry mode switch). */
  ferry?: boolean;
  /** Ask for trips with less walking (Settings -> Travel preferences). */
  lessWalking?: boolean;
  /** Also offer walking the whole way up to this many minutes; null is off. */
  walkOnlyMaxMinutes?: number | null;
  filters?: TripFilters;
  /** The rider's real position, or null when unknown. */
  location: Coordinates | null;
  /** True while the first location fix is still coming; "Current location" trips wait for it. */
  locationPending: boolean;
};

/** A finished plan and the request (criteria key and refresh count) it answers. */
type Answer = { key: string; refresh: number; state: Exclude<TripPlanState, { status: 'loading' }> };

/**
 * Real itineraries for Route Results' criteria. Plans again when an endpoint, the time, the
 * modes, the filters, or what's looked for (fastest, cheapest, ...) change, and on
 * refresh, which keeps showing the current itineraries meanwhile. The rider's position is read
 * when planning, so routine GPS updates don't plan again.
 */
export function useTripPlan({ endpoints, time, preference, modes, ferry = true, lessWalking = false, walkOnlyMaxMinutes = null, filters = {}, location, locationPending }: UseTripPlanOptions) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const locationRef = useRef(location);
  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  // A Recent deliberately carries the coordinate that was called "Current location" when the
  // trip ran. That saved endpoint is routable on its own and must not wait forever for a new fix.
  const needsLiveOrigin = endpoints.origin === CURRENT_LOCATION_LABEL
    && !hasRoutableTripPlace(endpoints.origin, endpoints.originPlace);
  const waitsForLocation = needsLiveOrigin && locationPending;
  const key = JSON.stringify({
    origin: [endpoints.origin, endpoints.originPlace?.id],
    destination: [endpoints.destination, endpoints.destinationPlace?.id],
    time,
    preference,
    modes: [...modes].sort(),
    ferry,
    lessWalking,
    walkOnlyMaxMinutes,
    filters,
    hasLocation: needsLiveOrigin && location !== null,
  });
  // The refresh count the current criteria were first planned at: later counts are refreshes.
  const plannedAt = useRef<{ key: string; refresh: number } | null>(null);
  const currentKey = useRef(key);
  useLayoutEffect(() => { currentKey.current = key; }, [key]);
  const pendingRequest = useRef<{ key: string } | null>(null);

  useEffect(() => {
    if (waitsForLocation) return undefined;
    const refresh = plannedAt.current?.key === key && plannedAt.current.refresh !== refreshCount;
    plannedAt.current = { key, refresh: refreshCount };
    const pending = { key };
    pendingRequest.current = pending;
    let cancelled = false;
    void planTrip({ endpoints, location: locationRef.current, time, preference, modes, ferry, lessWalking, walkOnlyMaxMinutes, filters, refresh }).then((result) => {
      if (cancelled) return;
      setAnswer({
        key,
        refresh: refreshCount,
        state: result.ok
          ? { status: 'loaded', itineraries: result.itineraries, fetchedAt: result.fetchedAt, refreshing: false, resumeRequest: result.resumeRequest }
          : { status: 'problem', problem: result.problem, ...(result.field ? { field: result.field } : {}) },
      });
    }).finally(() => { if (pendingRequest.current === pending) pendingRequest.current = null; });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers every input that changes the plan
  }, [key, refreshCount, waitsForLocation]);

  const refresh = useCallback(() => {
    if (pendingRequest.current?.key === currentKey.current) return;
    setRefreshCount((count) => count + 1);
  }, []);

  let state: TripPlanState;
  if (waitsForLocation || !answer || answer.key !== key) state = { status: 'loading' };
  else if (answer.refresh !== refreshCount) state = answer.state.status === 'loaded' ? { ...answer.state, refreshing: true } : { status: 'loading' };
  else state = answer.state;
  return { state, refresh };
}
