import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { parseTripRunRef, sameTripRunRef } from '../data/tripRunRef';
import { readCache, writeCache } from '../data/deviceCache';
import { keepLastPredictions, tripLiveRequests } from '../data/tripTiming';
import type { Itinerary } from '../data/tripPlanning';
import type { TripLegObservation, TripLiveRequest, TripLiveResponse } from '../data/tripLiveTypes';
import { auth, callable } from '../lib/firebase';
import { useAppActive } from './useAppActive';

export const TRIP_STATUS_POLL_MS = 30_000;
/** A refresh that failed (a tunnel, a dropped connection) is tried again this soon. */
export const TRIP_STATUS_RETRY_MS = 10_000;
/** A request the connection dropped under shouldn't hold up the next one. */
const TRIP_STATUS_TIMEOUT_MS = 15_000;
/** The trip under way's last live times, so reopening the app without a connection still has them. */
const TRIP_STATUS_CACHE_KEY = 'pathly.tripLive.v1';
const TRIP_STATUS_CACHE_MAX_AGE_MS = 6 * 60 * 60_000;
const loadStatus = callable<TripLiveRequest, TripLiveResponse>('getTripLiveStatus', undefined, TRIP_STATUS_TIMEOUT_MS);

/** Accept only observations for this exact request; retrieval time never renews source age. */
export function matchedTripStatus(value: unknown, request: TripLiveRequest): TripLiveResponse | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as TripLiveResponse;
  if (data.version !== 1 || !Number.isFinite(data.fetchedAt) || !Array.isArray(data.legs) || data.legs.length > 12) return null;
  const counts = new Map<string, number>();
  for (const leg of data.legs) if (leg && typeof leg.legKey === 'string') counts.set(leg.legKey, (counts.get(leg.legKey) ?? 0) + 1);
  const legs: TripLegObservation[] = [];
  for (const leg of data.legs) {
    const selected = request.legs.find((item) => item.legKey === leg?.legKey);
    if (!selected || counts.get(leg.legKey) !== 1 || !parseTripRunRef(leg.runRef) || !sameTripRunRef(selected.runRef, leg.runRef)
      || !['fresh', 'stale', 'unknown'].includes(leg.state)
      || !['predicted', 'cancelled', 'skips-stop', 'no-data', 'unavailable'].includes(leg.status)
      || (leg.observedAt !== null && !Number.isFinite(leg.observedAt))
      || (leg.expiresAt !== null && !Number.isFinite(leg.expiresAt))
      || (leg.departs !== undefined && !Number.isFinite(Date.parse(leg.departs)))
      || (leg.arrives !== undefined && !Number.isFinite(Date.parse(leg.arrives)))) continue;
    legs.push(leg);
  }
  return { version: 1, fetchedAt: data.fetchedAt, legs };
}

/** One bounded selected-run read per tick, independent from search and routine GPS fixes. */
export function useTripLiveStatus({ uid, sessionId, itinerary, enabled = true }: {
  uid: string | null | undefined;
  sessionId?: string | null;
  itinerary: Itinerary | null | undefined;
  enabled?: boolean;
}) {
  const appActive = useAppActive();
  const [now, setNow] = useState(() => Date.now());
  const legs = useMemo(() => itinerary ? tripLiveRequests(itinerary).slice(0, 12) : [], [itinerary]);
  const key = JSON.stringify([uid ?? null, sessionId ?? itinerary?.id ?? null, legs]);
  useEffect(() => {
    if (!enabled || !uid || !appActive || legs.length === 0) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [enabled, uid, appActive, legs.length]);
  const [loaded, setLoaded] = useState<{ key: string; data: TripLiveResponse | null; refreshing: boolean } | null>(null);
  const inFlight = useRef<{ key: string; promise: Promise<TripLiveResponse | null> } | null>(null);
  const refreshRef = useRef<((asked?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (!enabled || !uid || !appActive || legs.length === 0) return undefined;
    let cancelled = false;
    let working: object | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const request: TripLiveRequest = { version: 1, legs };
    const isCurrent = () => !cancelled && auth.currentUser?.uid === uid;
    // Asked for by the rider, it doesn't wait on a request the connection may have dropped under.
    const refresh = async (asked = false) => {
      if ((working && !asked) || !isCurrent()) return;
      if (asked) inFlight.current = null;
      // Age the previous source as soon as foreground refresh starts, even if the RPC is slow.
      setNow(Date.now());
      const attempt = {};
      working = attempt;
      clearTimeout(retry);
      setLoaded((previous) => ({ key, data: previous?.key === key ? previous.data : null, refreshing: true }));
      try {
        // Resume can share an identical request still pending when the app was backgrounded.
        if (inFlight.current?.key !== key) {
          const pending = { key, promise: loadStatus(request).then(({ data }) => matchedTripStatus(data, request)) };
          inFlight.current = pending;
          void pending.promise.finally(() => { if (inFlight.current === pending) inFlight.current = null; }).catch(() => undefined);
        }
        const data = await inFlight.current!.promise;
        if (isCurrent() && working === attempt) {
          setLoaded((previous) => {
            const last = previous?.key === key ? previous.data : null;
            return { key, data: data ? keepLastPredictions(last, data) : last, refreshing: false };
          });
        }
      } catch {
        if (isCurrent() && working === attempt) setLoaded((previous) => ({ key, data: previous?.key === key ? previous.data : null, refreshing: false }));
        if (!cancelled && working === attempt) retry = setTimeout(() => { void refresh(); }, TRIP_STATUS_RETRY_MS);
      } finally { if (working === attempt) working = null; }
    };
    refreshRef.current = refresh;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, TRIP_STATUS_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); clearTimeout(retry); if (refreshRef.current === refresh) refreshRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key covers selected run references and owner; GPS is deliberately excluded
  }, [key, enabled, appActive]);

  // Only a trip under way is kept; an empty answer never replaces one with times in it.
  const keep = sessionId != null && loaded?.key === key && loaded.data?.legs.some((leg) => leg.status === 'predicted') ? loaded.data : null;
  useEffect(() => {
    if (keep) void writeCache(TRIP_STATUS_CACHE_KEY, { key, data: keep });
  }, [keep, key]);
  useEffect(() => {
    if (!enabled || !uid || sessionId == null || legs.length === 0) return undefined;
    let cancelled = false;
    void readCache<{ key: string; data: TripLiveResponse }>(TRIP_STATUS_CACHE_KEY, TRIP_STATUS_CACHE_MAX_AGE_MS).then((saved) => {
      if (cancelled || saved?.key !== key) return;
      const data = matchedTripStatus(saved.data, { version: 1, legs });
      if (!data) return;
      setLoaded((current) => current?.key === key
        ? { ...current, data: current.data ? keepLastPredictions(data, current.data) : data }
        : { key, data, refreshing: false });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key covers the owner, trip and runs
  }, [key, enabled]);

  const refresh = useCallback((): Promise<void> => refreshRef.current?.(true) ?? Promise.resolve(), []);
  return { statuses: loaded?.key === key ? loaded.data : null, refreshing: loaded?.key === key && loaded.refreshing, now, refresh };
}
