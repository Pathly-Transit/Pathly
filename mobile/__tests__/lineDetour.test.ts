import { detourGeometry, detourNotice, skippedRiderStop, skippedStopNotice, withDetour } from '../src/data/lineDetour';
import { splitAroundSkipped } from '../src/data/lineDetours';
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
