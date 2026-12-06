import { detourGeometry, detourNotice, skippedRiderStop, skippedStopNotice, withDetour } from '../src/data/lineDetour';
import { splitAroundSkipped } from '../src/data/lineDetours';
import { departureRun } from '../src/data/lineRuns';
import type { LineDetour } from '../src/data/transitLive';

// The F southbound in Brooklyn, running due south; the A heads east from Jay St.
const usual = [
  { stopId: 'F18S', name: 'York St', lat: 40.70, lon: -73.99, offsetMinutes: 0 },
  { stopId: 'A41S', name: 'Jay St', lat: 40.69, lon: -73.99, offsetMinutes: 2 },
  { stopId: 'F20S', name: 'Bergen St', lat: 40.68, lon: -73.99, offsetMinutes: 4 },
  { stopId: 'F21S', name: 'Carroll St', lat: 40.67, lon: -73.99, offsetMinutes: 6 },
];
const path = usual.map(({ lat, lon }) => ({ lat, lon }));
const toEuclid: LineDetour = {
  directionId: 1,
  from: 'A41S',
  to: null,
  stops: [
    { stopId: 'A41S', name: 'Jay St', lat: 40.69, lon: -73.99 },
    { stopId: 'A42S', name: 'Hoyt-Schermerhorn Sts', lat: 40.69, lon: -73.98 },
    { stopId: 'A55S', name: 'Euclid Av', lat: 40.69, lon: -73.87 },
  ],
  path: [{ lat: 40.69, lon: -73.99 }, { lat: 40.69, lon: -73.98 }, { lat: 40.69, lon: -73.87 }],
};

describe('withDetour', () => {
  it('runs the line along the detour after the stop trains leave it at', () => {
    const run = withDetour({ stops: usual, path }, [toEuclid], 1)!;
    expect(run.stops.map((stop) => stop.name)).toEqual(['York St', 'Jay St', 'Hoyt-Schermerhorn Sts', 'Euclid Av']);
    expect(run.skippedStops.map((stop) => stop.name)).toEqual(['Bergen St', 'Carroll St']);
    expect(run.path?.at(-1)).toEqual({ lat: 40.69, lon: -73.87 });
    // The skipped stretch runs from Jay St to the end of the usual line.
    expect(run.skippedPath[0]).toEqual({ lat: 40.69, lon: -73.99 });
    expect(run.skippedPath.at(-1)).toEqual({ lat: 40.67, lon: -73.99 });
  });

  it('keeps the usual line after a detour that rejoins it', () => {
    const around: LineDetour = { ...toEuclid, to: 'F21S', stops: [toEuclid.stops[0]!, toEuclid.stops[1]!, { stopId: 'F21S', name: 'Carroll St', lat: 40.67, lon: -73.99 }], path: [] };
    const run = withDetour({ stops: usual }, [around], 1)!;
    expect(run.stops.map((stop) => stop.name)).toEqual(['York St', 'Jay St', 'Hoyt-Schermerhorn Sts', 'Carroll St']);
    expect(run.skippedStops.map((stop) => stop.name)).toEqual(['Bergen St']);
  });

  it('leaves the other direction, and a run without the detour\'s ends, as usual', () => {
    expect(withDetour({ stops: usual, path }, [toEuclid], 0)).toBeNull();
    expect(withDetour({ stops: usual.slice(2), path }, [toEuclid], 1)).toBeNull();
    expect(withDetour({ stops: usual, path }, undefined, 1)).toBeNull();
  });

  it('says where trains run and what they skip', () => {
    const notice = detourNotice(withDetour({ stops: usual, path }, [toEuclid], 1)!);
    expect(notice.title).toBe('Running via Hoyt-Schermerhorn Sts to Euclid Av');
    expect(notice.detail).toBe('Trains are skipping Bergen St to Carroll St right now. The usual line is drawn faint on the map.');
  });
});

describe('detourGeometry', () => {
  const geometry = { headsign: 'Coney Island', stops: usual, path };

  it('is the line as trains run today, for the stop list, its times and GO', () => {
    const today = detourGeometry(geometry, [toEuclid], 1)!;
    expect(today.geometry.stops.map((stop) => stop.name)).toEqual(['York St', 'Jay St', 'Hoyt-Schermerhorn Sts', 'Euclid Av']);
    expect(today.geometry.headsign).toBe('Coney Island');
    expect(detourGeometry(geometry, [toEuclid], 0)).toBeNull();
  });

  it('finds the rider\'s stop among the skipped ones by station or name, and says not to wait there', () => {
    const { detour } = detourGeometry(geometry, [toEuclid], 1)!;
    expect(skippedRiderStop(detour, 'F20N', undefined)?.name).toBe('Bergen St');
    expect(skippedRiderStop(detour, undefined, 'Carroll St')?.name).toBe('Carroll St');
    expect(skippedRiderStop(detour, 'F18S', 'York St')).toBeNull();
    const notice = skippedStopNotice(skippedRiderStop(detour, 'F20S', 'Bergen St')!, detour);
    expect(notice.title).toBe("Trains aren't stopping at Bergen St right now");
    expect(notice.warning).toBe(true);
  });
});

describe('splitAroundSkipped', () => {
  const line = [40.70, 40.69, 40.68, 40.67].map((latitude) => ({ latitude, longitude: -73.99 }));

  it('draws the line as usual up to where trains leave it, and the rest as skipped', () => {
    const { kept, skipped } = splitAroundSkipped(line, [[{ lat: 40.69, lon: -73.99 }, { lat: 40.67, lon: -73.99 }]]);
    expect(kept).toEqual([line.slice(0, 2)]);
    expect(skipped).toEqual([line.slice(1)]);
  });

  it('keeps a line without a skipped stretch whole', () => {
    expect(splitAroundSkipped(line, [])).toEqual({ kept: [line], skipped: [] });
  });
});

describe('bus detours seen from GPS, and stops passed without calling', () => {
  // A bus street running east, a stop every 0.005 degrees.
  const busStops = [0, 1, 2, 3, 4].map((index) => ({ stopId: `30${index}`, name: `${index + 1} Av`, lat: 40.7, lon: -74 + index * 0.005, offsetMinutes: index * 2 }));
  const busPath = busStops.map(({ lat, lon }) => ({ lat, lon }));
  const end = (index: number) => ({ stopId: busStops[index]!.stopId, name: busStops[index]!.name, lat: busStops[index]!.lat, lon: busStops[index]!.lon });
  const around: LineDetour = {
    directionId: 0, from: '301', to: '303', kind: 'gps',
    stops: [end(1), end(3)],
    path: [{ lat: 40.7, lon: -73.994 }, { lat: 40.703, lon: -73.99 }, { lat: 40.7, lon: -73.986 }],
    skipped: [end(2)],
  };

  it('marks the stop buses drive around as skipped, and draws where they went', () => {
    const run = withDetour({ stops: busStops, path: busPath }, [around], 0)!;
    expect(run.stops.map((stop) => `${stop.name}${stop.skipped ? ' (skipped)' : ''}`)).toEqual(['1 Av', '2 Av', '3 Av (skipped)', '4 Av', '5 Av']);
    expect(run.detourStops).toEqual([]);
    expect(run.path?.some((point) => point.lat === 40.703)).toBe(true);
    expect(run.skippedPath.length).toBeGreaterThan(1);
    const notice = detourNotice(run, 'bus');
    expect(notice.title).toBe('Detouring around 3 Av');
    expect(notice.detail).toContain('Live buses are leaving the route and skipping 3 Av right now.');
    expect(skippedStopNotice(run.skippedStops[0]!, run, 'bus').title).toBe("Buses aren't stopping at 3 Av right now");
  });

  it('passes stops the feed marks skipped on the usual track: nothing drawn faint', () => {
    const passing: LineDetour = { ...around, kind: 'skipped', path: busPath.slice(1, 4) };
    const run = withDetour({ stops: busStops, path: busPath }, [passing], 0)!;
    expect(run.stops.filter((stop) => stop.skipped).map((stop) => stop.name)).toEqual(['3 Av']);
    expect(run.stops).toHaveLength(5);
    expect(run.skippedPath).toEqual([]);
    expect(detourNotice(run, 'rail').title).toBe('Not stopping at 3 Av');
    expect(detourNotice(run, 'rail').detail).toBe('Live trains are passing it without stopping right now.');
  });

  it('keeps a bus stop id ending in N or S as itself, not a subway platform', () => {
    const odd = [{ ...busStops[0]!, stopId: '12N' }, { ...busStops[1]!, stopId: '12S' }, busStops[2]!];
    const detour: LineDetour = { ...around, from: '12S', to: null, stops: [{ ...end(1), stopId: '12S' }], skipped: [end(2)] };
    expect(withDetour({ stops: odd }, [detour], 0)!.stops.map((stop) => stop.stopId)).toEqual(['12N', '12S', '302']);
  });
});

describe("skipped stops in a departure's run", () => {
  it("stay in the stops after the rider's, though no live time reaches them", () => {
    const stops = [0, 1, 2, 3].map((index) => ({ stopId: `s${index}`, name: `S${index}`, lat: 40.7, lon: -74 + index / 100, offsetMinutes: index * 2, ...(index === 2 ? { skipped: true as const } : {}) }));
    const run = departureRun({ headsign: 'East', stops }, 's0', 'S0', { s1: 3, s3: 9 });
    expect(run.stops.map((stop) => stop.stopId)).toEqual(['s0', 's1', 's2', 's3']);
  });
});
