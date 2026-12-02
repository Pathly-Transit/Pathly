import type { MapLine } from '../src/data/lineLayers';
import { lineStopDots } from '../src/data/lineStops';

const line = (key: string, color: string, kind: 'subway' | 'bus', stops: [string, number, number][]) => ({
  key, color, kind, stops: stops.map(([name, latitude, longitude]) => ({ name, latitude, longitude })),
}) as unknown as MapLine;
const center = { latitude: 40.75, longitude: -73.98 };
const lines = [
  line('subway:1', '#EE352E', 'subway', [['Shared', 40.75, -73.98], ['One', 40.752, -73.98], ['Far', 41.5, -73.98]]),
  line('subway:A', '#2850AD', 'subway', [['Shared', 40.7501, -73.98]]),
  line('mn:M1', '#00A', 'bus', [['Corner', 40.751, -73.981]]),
];

test('stops show once zoomed in enough to tell them apart', () => {
  expect(lineStopDots(lines, center, 11)).toEqual([]);
  // Worked out a level early; the map fades them in from their own zoom.
  expect(lineStopDots(lines, center, 13.5).map((dot) => dot.name)).toEqual(['Shared', 'One']);
  expect(lineStopDots(lines, center, 15.5).map((dot) => dot.name)).toContain('Corner');
});

test('lines stopping together share one dot', () => {
  const dots = lineStopDots(lines, center, 13.5);
  expect(dots.find((dot) => dot.name === 'Shared')?.color).toBeNull();
  expect(dots.find((dot) => dot.name === 'One')?.color).toBe('#EE352E');
});
