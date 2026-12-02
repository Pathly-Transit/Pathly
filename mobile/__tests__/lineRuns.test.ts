import { departureRun } from '../src/data/lineRuns';
import type { RouteGeometry } from '../src/data/routeGeometry';

const stop = (id: string, index: number) => ({ stopId: id, name: id, lat: 40.7 + index / 100, lon: -73.9, offsetMinutes: index * 2 });
// A line that makes every stop by default, with a branch off C.
const geometry = {
  stops: ['a', 'b', 'c', 'd', 'e'].map(stop),
  path: [],
  branches: [{ stops: ['a', 'b', 'c', 'x', 'y'].map(stop), path: [] }],
} as unknown as RouteGeometry;
const ids = (run: { stops: readonly { stopId: string }[] }) => run.stops.map(({ stopId }) => stopId);

describe("a departure's own stops", () => {
  it('are the usual ones without times of its own', () => {
    expect(ids(departureRun(geometry, 'b', 'b'))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('leave out what an express skips', () => {
    const run = departureRun(geometry, 'b', 'b', { c: 3, e: 8 });
    expect(ids(run)).toEqual(['a', 'b', 'c', 'e']);
    expect(run.boardIndex).toBe(1);
  });

  it('follow its branch', () => {
    expect(ids(departureRun(geometry, 'b', 'b', { c: 3, x: 5, y: 8 }))).toEqual(['a', 'b', 'c', 'x', 'y']);
  });

  it('are the usual ones when its stop ids say nothing', () => {
    expect(ids(departureRun(geometry, 'b', 'b', { q: 3, r: 5 }))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
