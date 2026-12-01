import { compassOrdered, type RouteDetail } from '../src/data/transit';

type Direction = { direction: string; stopId?: string; heading?: number };
const route = (first: Direction, second: Direction, liveSource?: { agencyId: string; routeId: string }) => ({
  directions: [first, second], predictions: [], ...(liveSource ? { liveSource } : {}),
}) as unknown as RouteDetail;
const left = (detail: RouteDetail) => compassOrdered(detail).directions[0]!.direction;

test('subway platforms put uptown on the left', () => {
  const subway = (routeId: string) => ({ agencyId: 'subway', routeId });
  expect(left(route({ direction: 'South Ferry', stopId: '127S' }, { direction: 'Van Cortlandt Park', stopId: '127N' }, subway('1')))).toBe('Van Cortlandt Park');
  expect(left(route({ direction: 'Van Cortlandt Park', stopId: '127N' }, { direction: 'South Ferry', stopId: '127S' }, subway('1')))).toBe('Van Cortlandt Park');
});

test('lines that run across put west on the left', () => {
  const subway = (routeId: string) => ({ agencyId: 'subway', routeId });
  // The 7's N platforms go east to Flushing.
  expect(left(route({ direction: 'Flushing', stopId: '718N' }, { direction: 'Hudson Yards', stopId: '718S' }, subway('7')))).toBe('Hudson Yards');
  // The E's go east to Jamaica under Queens Boulevard, but uptown in Manhattan.
  expect(left(route({ direction: 'Jamaica', stopId: 'G08N' }, { direction: 'World Trade Center', stopId: 'G08S' }, subway('E')))).toBe('World Trade Center');
  expect(left(route({ direction: 'Jamaica', stopId: 'A28N' }, { direction: 'World Trade Center', stopId: 'A28S' }, subway('E')))).toBe('Jamaica');
});

test('other lines go by their names, else by the way they run', () => {
  expect(left(route({ direction: 'Eastbound' }, { direction: 'Westbound' }))).toBe('Westbound');
  expect(left(route({ direction: 'Downtown' }, { direction: 'Uptown' }))).toBe('Uptown');
  expect(left(route({ direction: 'Montauk', heading: 75 }, { direction: 'Penn Station', heading: 255 }))).toBe('Penn Station');
  expect(left(route({ direction: 'Battery Park', heading: 209 }, { direction: 'Harlem', heading: 29 }))).toBe('Harlem');
  expect(left(route({ direction: 'A' }, { direction: 'B' }))).toBe('A');
});
