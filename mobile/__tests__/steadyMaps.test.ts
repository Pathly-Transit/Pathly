import { directionSign } from '../src/data/directionSigns';
import { inLineOrder, overlappingVehicles } from '../src/data/vehicleProgress';

const subway = { agencyId: 'subway', routeId: '1' } as never;

test('subway platforms read their official signs', () => {
  expect(directionSign(subway, '127N')).toBe('Uptown & The Bronx');
  expect(directionSign(subway, '127S')).toBe('Downtown & Brooklyn');
  expect(directionSign({ agencyId: 'lirr', routeId: '1' } as never, '127N')).toBeNull();
});

test('vehicles farther along draw last, and piled-up ones are found', () => {
  const path = [{ lat: 40.7, lon: -74 }, { lat: 40.8, lon: -74 }];
  const ahead = { tripId: 'ahead', lat: 40.75, lon: -74 };
  const behind = { tripId: 'behind', lat: 40.71, lon: -74 };
  expect(inLineOrder(path, [ahead, behind]).map((v) => v.tripId)).toEqual(['behind', 'ahead']);
  expect([...overlappingVehicles([ahead, behind], 500)].sort()).toEqual(['ahead', 'behind']);
  expect(overlappingVehicles([ahead, behind], 5).size).toBe(0);
});
