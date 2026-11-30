import type { NavigationCursor } from '../src/data/enrouteNavigation';
import { leaveBy, nextIfMissed } from '../src/data/leaveWithin';
import type { Itinerary, TransitStep } from '../src/data/tripPlanning';

const at = (minutes: number) => new Date(Date.UTC(2026, 9, 15, 13, 0) + minutes * 60_000).toISOString();
const point = { lat: 40.7, lng: -73.9 };
const ride: TransitStep = {
  kind: 'transit',
  mode: 'bus',
  agency: { name: 'MTA Bus' },
  line: { name: 'M15' },
  from: { name: 'A', location: point, time: at(10) },
  to: { name: 'B', location: point, time: at(20) },
  stopCount: 3,
  durationSeconds: 600,
  path: [],
  stops: [],
  departures: [{ departs: at(10), arrives: at(20) }, { departs: at(20), arrives: at(30) }],
};
const trip: Itinerary = {
  id: 'trip',
  departureTime: at(5),
  arrivalTime: at(20),
  durationSeconds: 15 * 60,
  transfers: 0,
  steps: [{ kind: 'walk', durationSeconds: 300, distanceMeters: 400, toName: 'A', path: [] }, ride],
};
const cursor = { phase: 'walking', stepIndex: 0, checkpointOrdinal: 0 } as NavigationCursor;

describe('leaving in time once under way', () => {
  it('says when to leave until the rider has set off', () => {
    expect(leaveBy(trip, cursor, undefined)).toBe(at(5));
    expect(leaveBy(trip, cursor, 300)).toBe(at(5));
    // Two minutes of the walk done.
    expect(leaveBy(trip, cursor, 180)).toBeNull();
    expect(leaveBy(trip, { ...cursor, phase: 'waiting-to-board', stepIndex: 1 } as NavigationCursor, undefined)).toBeNull();
  });

  it('keeps the departure while it can still be made', () => {
    expect(nextIfMissed(trip, trip, cursor, undefined, Date.parse(at(5)))).toBeNull();
  });

  it('moves to the next one once it is missed', () => {
    const moved = nextIfMissed(trip, trip, cursor, undefined, Date.parse(at(8)));
    expect((moved!.steps[1] as TransitStep).from.time).toBe(at(20));
    expect(moved!.arrivalTime).toBe(at(30));
  });

  it('holds on to a late vehicle the rider can still catch', () => {
    const expected = { ...trip, steps: [trip.steps[0]!, { ...ride, from: { ...ride.from, time: at(14) } }] };
    expect(nextIfMissed(trip, expected, cursor, undefined, Date.parse(at(8)))).toBeNull();
  });
});
