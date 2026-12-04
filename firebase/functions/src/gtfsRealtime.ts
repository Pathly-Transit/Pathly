import { transit_realtime } from 'gtfs-realtime-bindings';
import { fetchUpstream } from './njTransitApi';
import { logUpstreamRequest } from './upstreamUsage';

// One real GTFS-RT fetch already contains every route on that feed — getRouteStatus calls this
// once per *route* it's asked about, though, so polling N routes on the same agency in one
// client poll cycle would otherwise mean N identical fetches of the exact same feed. That's
// wasteful generally, and a real problem for rate-limited providers: Swiftly (NICE Bus/Suffolk
// County Transit) allows 180 requests/15min, which a handful of simultaneously-tracked routes
// (the demo catalog plus whatever's dynamically nearby) can exceed easily without this. Caching
// the in-flight *promise* (not just the resolved value) per feed URL, briefly, means every
// route asking for the same feed within one poll cycle shares a single real request — this
// benefits every agency, not just rate-limited ones, so it's not Swiftly-specific.
const FEED_CACHE_TTL_MS = 25_000; // spans successive 15-second client polls without serving data for long
const FEED_FAILURE_CACHE_TTL_MS = 10_000;
const FEED_TIMEOUT_MS = 15_000;
export const GTFS_SOURCE_MAX_AGE_MS = 90_000;
export const GTFS_FUTURE_TOLERANCE_MS = 30_000;

/** Retrieval time is deliberately separate from the agency's measurement time. */
export type RealtimeFeed = {
  entities: transit_realtime.FeedEntity[];
  fetchedAt: number;
  /** Epoch milliseconds; null when the producer omitted a valid header timestamp. */
  observedAt: number | null;
  /** Differential feeds need a stateful consumer; these endpoints only consume full snapshots. */
  differential: boolean;
};

export type SourceFreshness = {
  state: 'fresh' | 'stale' | 'unknown';
  observedAt: number | null;
  expiresAt: number | null;
};

/**
 * The MTA's railroads send each stop's track ("A", "19") in their own extension of a stop's update
 * (field 1005, its field 1), which gtfs-realtime-bindings doesn't decode.
 */
const RAILROAD_STOP_FIELD = 1005;
const stopTracks = new WeakMap<object, string>();

/** The track a stop's update names, on feeds that name them. */
export const trackOf = (update: transit_realtime.StopTimeUpdate): string | undefined => stopTracks.get(update);

type ProtoField = { field: number; bytes?: Uint8Array };

function protoFields(bytes: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      if (at >= bytes.length) throw new Error('truncated feed');
      const byte = bytes[at]!;
      at += 1;
      // Past 32 bits only a number's own value is lost, and only lengths and tags are read here.
      if (shift < 28) value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const type = tag % 8;
    if (type === 0) {
      varint();
      fields.push({ field });
    } else if (type === 2) {
      const length = varint();
      fields.push({ field, bytes: bytes.subarray(at, at + length) });
      at += length;
    } else if (type === 1 || type === 5) {
      at += type === 1 ? 8 : 4;
      fields.push({ field });
    } else {
      throw new Error('unreadable feed');
    }
  }
  return fields;
}

const messagesIn = (bytes: Uint8Array, field: number) => protoFields(bytes).flatMap((entry) => (entry.field === field && entry.bytes ? [entry.bytes] : []));

/** Notes the tracks in a railroad's feed against its decoded stop updates, which come in the same order. */
function readTracks(buffer: Uint8Array, entities: readonly transit_realtime.FeedEntity[]): void {
  messagesIn(buffer, 2).forEach((entity, entityIndex) => {
    const updates = entities[entityIndex]?.tripUpdate?.stopTimeUpdate ?? [];
    const trip = messagesIn(entity, 3)[0];
    if (!trip || updates.length === 0) return;
    messagesIn(trip, 2).forEach((stop, stopIndex) => {
      const railroad = messagesIn(stop, RAILROAD_STOP_FIELD)[0];
      const track = railroad ? messagesIn(railroad, 1)[0] : undefined;
      const update = updates[stopIndex];
      const name = track ? Buffer.from(track).toString('utf8').trim() : '';
      if (update && /^[A-Za-z0-9]{1,4}$/.test(name)) stopTracks.set(update, name);
    });
  });
}

/** protobuf uint64 values may be Long objects; zero/default values do not prove freshness. */
export function timestampMilliseconds(value: unknown): number | null {
  if (value == null) return null;
  const seconds = Number(String(value));
  return Number.isFinite(seconds) && seconds > 0 && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : null;
}

/** A recent HTTP response cannot make an old feed or old trip measurement current. */
export function sourceFreshness(feedObservedAt: number | null, tripObservedAt: number | null, nowMs = Date.now()): SourceFreshness {
  const timestamps = [feedObservedAt, tripObservedAt].filter((value): value is number => value !== null && Number.isFinite(value));
  if (timestamps.length === 0 || timestamps.some((value) => value > nowMs + GTFS_FUTURE_TOLERANCE_MS)) {
    return { state: 'unknown', observedAt: null, expiresAt: null };
  }
  const observedAt = Math.min(...timestamps);
  const expiresAt = observedAt + GTFS_SOURCE_MAX_AGE_MS;
  return { state: expiresAt > nowMs ? 'fresh' : 'stale', observedAt, expiresAt };
}

/** A moving vehicle's prediction is too old once its own progress went unmeasured for this long. */
export const MOVING_TRIP_MAX_AGE_MS = 5 * 60_000;

/**
 * How fresh a full feed's prediction for one trip is. Some producers (LIRR) only re-stamp a trip
 * when its prediction changes, so a train that hasn't left carries an old time though the feed
 * repeats it every few seconds: a fresh feed vouches for it. A trip under way must also have been
 * measured lately (`settled` false), so a vehicle that went silent doesn't stay live.
 */
export function predictionFreshness(feedObservedAt: number | null, tripObservedAt: number | null, settled: boolean, nowMs = Date.now()): SourceFreshness {
  const strict = sourceFreshness(feedObservedAt, tripObservedAt, nowMs);
  if (strict.state === 'unknown' || feedObservedAt === null || tripObservedAt === null) return strict;
  const feed = sourceFreshness(feedObservedAt, null, nowMs);
  return feed.state === 'fresh' && (settled || nowMs - tripObservedAt <= MOVING_TRIP_MAX_AGE_MS) ? feed : strict;
}

const feedCache = new Map<string, { expiresAt: number; promise: Promise<RealtimeFeed> }>();

/**
 * Fetches and decodes one live GTFS-RT feed. No API key needed for any MTA feed (LIRR,
 * subway); Swiftly-hosted feeds (NICE Bus, Suffolk County Transit) need an `Authorization`
 * header, passed via `headers` rather than hand-building a request per agency.
 */
export function fetchRealtimeFeed(feedUrl: string, headers?: Record<string, string>): Promise<RealtimeFeed> {
  const cached = feedCache.get(feedUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const promise = (async () => {
    const startedAt = Date.now();
    let response: Response;
    try {
      response = await fetchUpstream(feedUrl, { headers, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
    } catch (error) {
      logUpstreamRequest(feedUrl, 'feed', startedAt, undefined, error);
      throw error;
    }
    logUpstreamRequest(feedUrl, 'feed', startedAt, response);
    // Without the query string: MTA Bus Time takes its API key there, and errors reach the logs.
    if (!response.ok) throw new Error(`GTFS-RT request to ${feedUrl.split('?')[0]} failed: ${response.status}`);
    const buffer = new Uint8Array(await response.arrayBuffer());
    const feed = transit_realtime.FeedMessage.decode(buffer);
    if (/%2Fgtfs-(lirr|mnr)$/.test(feedUrl)) {
      try {
        readTracks(buffer, feed.entity);
      } catch {
        // The times are still good without the tracks.
      }
    }
    return {
      entities: feed.entity,
      fetchedAt: Date.now(),
      observedAt: timestampMilliseconds(feed.header.timestamp),
      differential: feed.header.incrementality === 1,
    };
  })();
  const entry = { expiresAt: Date.now() + FEED_CACHE_TTL_MS, promise };
  feedCache.set(feedUrl, entry);
  // Cache a provider failure briefly too. Otherwise a parallel route-poll burst would turn one
  // 429/503 into one upstream retry per route and make a quota outage worse. The identity check
  // prevents a slow, expired request from shortening a newer cache entry.
  void promise.catch(() => {
    if (feedCache.get(feedUrl)?.promise === promise) {
      entry.expiresAt = Date.now() + FEED_FAILURE_CACHE_TTL_MS;
    }
  });
  return promise;
}

/** Compatibility for existing route/alert consumers, sharing the exact same upstream cache. */
export async function fetchFeedEntities(feedUrl: string, headers?: Record<string, string>): Promise<transit_realtime.FeedEntity[]> {
  return (await fetchRealtimeFeed(feedUrl, headers)).entities;
}
