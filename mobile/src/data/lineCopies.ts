import AsyncStorage from '@react-native-async-storage/async-storage';

import { readCache, writeCache } from './deviceCache';
import type { RouteGeometry } from './routeGeometry';

/**
 * The lines opened last, kept on the device (map, stops and transfers), so one opened before shows
 * at once while the server's copy loads behind it.
 */
const KEY = 'pathly.line.v1:';
/** Which lines are kept, latest first. Android's storage is a few megabytes in all. */
const INDEX_KEY = 'pathly.lines.v1';
export const MAX_LINE_COPIES = 40;
/** A line changes a few times a year; an older copy isn't shown. */
export const LINE_COPY_MS = 7 * 24 * 60 * 60_000;

let index: Promise<string[]> | null = null;
let writes: Promise<unknown> = Promise.resolve();

export async function readLineCopy(line: string): Promise<RouteGeometry | null> {
  const copy = await readCache<RouteGeometry>(KEY + line, LINE_COPY_MS);
  return copy && Array.isArray(copy.stops) && copy.stops.length > 0 ? copy : null;
}

/** Keeps a line, and forgets the one opened longest ago past the limit. */
export function saveLineCopy(line: string, geometry: RouteGeometry): Promise<void> {
  const saved = writes.then(async () => {
    index ??= readCache<string[]>(INDEX_KEY, Number.MAX_SAFE_INTEGER).then((lines) => (Array.isArray(lines) ? lines : []));
    const lines = [line, ...(await index).filter((other) => other !== line)];
    const forgotten = lines.splice(MAX_LINE_COPIES);
    index = Promise.resolve(lines);
    await writeCache(KEY + line, geometry);
    await writeCache(INDEX_KEY, lines);
    await Promise.all(forgotten.map((other) => AsyncStorage.removeItem(KEY + other).catch(() => undefined)));
  });
  writes = saved.catch(() => undefined);
  return saved.catch(() => undefined);
}

/** Unit-test isolation only. */
export function resetLineCopiesForTests(): void {
  index = null;
  writes = Promise.resolve();
}
