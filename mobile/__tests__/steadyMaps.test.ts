import { directionSign } from '../src/data/directionSigns';
import { dotsClearOf, type LineStopDot } from '../src/data/lineStops';
import { steadyNearby, type DiscoveredRoute } from '../src/data/nearbyTransit';
import { inLineOrder, overlappingVehicles } from '../src/data/vehicleProgress';

const subway = { agencyId: 'subway', routeId: '1' } as never;

test('subway platforms read their official signs', () => {
  expect(directionSign(subway, '127N')).toBe('Uptown & The Bronx');
  expect(directionSign(subway, '127S')).toBe('Downtown & Brooklyn');
  expect(directionSign({ agencyId: 'lirr', routeId: '1' } as never, '127N')).toBeNull();
});

const route = (routeId: string, distanceMeters: number) => ({ agencyId: 'subway', routeId, distanceMeters }) as unknown as DiscoveredRoute;
const here = { latitude: 40.7557, longitude: -73.9871 };

test('Nearby keeps its order while the rider stays put', () => {
  const first = steadyNearby([route('N', 100), route('A', 110)], here, null);
  expect(first.routes.map((r) => r.routeId)).toEqual(['N', 'A']);
  // A wandering fix makes the A a little closer: the order stays.
  const nudged = { latitude: 40.7562, longitude: -73.9875 };
  const again = steadyNearby([route('A', 95), route('7', 98), route('N', 105)], nudged, first.order);
  expect(again.routes.map((r) => r.routeId)).toEqual(['N', 'A', '7']);
  // Really moving lists them closest first again.
  const moved = steadyNearby([route('A', 95), route('N', 105)], { latitude: 40.75, longitude: -73.99 }, again.order);
  expect(moved.routes.map((r) => r.routeId)).toEqual(['A', 'N']);
});

test('other lines\u2019 dots stay clear of the map\u2019s own stops', () => {
  const dot = (latitude: number) => ({ point: { latitude, longitude: -73.98 } }) as LineStopDot;
  const own = [{ latitude: 40.75, longitude: -73.98 }];
  expect(dotsClearOf([dot(40.75), dot(40.76)], own, 15).map((d) => d.point.latitude)).toEqual([40.76]);
});

test('vehicles farther along draw last, and piled-up ones are found', () => {
  const path = [{ lat: 40.7, lon: -74 }, { lat: 40.8, lon: -74 }];
  const ahead = { tripId: 'ahead', lat: 40.75, lon: -74 };
  const behind = { tripId: 'behind', lat: 40.71, lon: -74 };
  expect(inLineOrder(path, [ahead, behind]).map((v) => v.tripId)).toEqual(['behind', 'ahead']);
  expect([...overlappingVehicles([ahead, behind], 500)].sort()).toEqual(['ahead', 'behind']);
  expect(overlappingVehicles([ahead, behind], 5).size).toBe(0);
});
