import { formatDistanceAway, formatWalkDistance } from '../src/data/units';

test('walks and distances read in miles and feet, or kilometers and meters', () => {
  expect(formatWalkDistance(650)).toBe('0.4 mi');
  expect(formatWalkDistance(76)).toBe('250 ft');
  expect(formatWalkDistance(654, 'metric')).toBe('650 m');
  expect(formatWalkDistance(1240, 'metric')).toBe('1.2 km');
  expect(formatDistanceAway(4260, 'metric')).toBe('4.3 km');
  expect(formatDistanceAway(40, 'metric')).toBe('<0.1 km');
  expect(formatDistanceAway(18_400, 'metric')).toBe('18 km');
});
