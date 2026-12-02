import { directionSign } from '../src/data/directionSigns';
import { dotsClearOf, type LineStopDot } from '../src/data/lineStops';
import { inLineOrder, overlappingVehicles } from '../src/data/vehicleProgress';

const subway = { agencyId: 'subway', routeId: '1' } as never;

test('subway platforms read their official signs', () => {
  expect(directionSign(subway, '127N')).toBe('Uptown & The Bronx');
  expect(directionSign(subway, '127S')).toBe('Downtown & Brooklyn');
  expect(directionSign({ agencyId: 'lirr', routeId: '1' } as never, '127N')).toBeNull();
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
