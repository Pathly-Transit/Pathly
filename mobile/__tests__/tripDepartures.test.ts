import { savedPlaceIcon } from '../src/components/FavoritesStrip';
import { stopRevealZoom, zoomForRegion } from '../src/data/stopDeclutter';
import { viaRevealZooms, type TripMapStop } from '../src/data/tripMap';
import { departureChoiceKey, legDepartureOptions, quickDepartureOptions, retimeItinerary, rideLines, stopsApart } from '../src/data/tripDepartures';
import { createTripSelectionIdentity, sameTripSelection } from '../src/data/enrouteNavigation';
import type { Itinerary, TransitStep, WalkStep } from '../src/data/tripPlanning';

const at = (minutes: number) => new Date(Date.UTC(2026, 9, 15, 13, 0) + minutes * 60_000).toISOString();
const point = { lat: 40.7, lng: -73.9 };
const walk = (minutes: number): WalkStep => ({ kind: 'walk', durationSeconds: minutes * 60, distanceMeters: minutes * 80, toName: 'Stop', path: [] });
const leg = (departs: number, arrives: number, departures: [number, number][]): TransitStep => ({
  kind: 'transit',
  mode: 'bus',
  agency: { name: 'MTA Bus' },
  line: { name: 'M15' },
  from: { name: 'A', location: point, time: at(departs) },
  to: { name: 'B', location: point, time: at(arrives) },
  stopCount: 3,
  durationSeconds: (arrives - departs) * 60,
  path: [],
  stops: [{ name: 'Mid', location: point, time: at((departs + arrives) / 2) }],
  departures: departures.map(([d, a]) => ({ departs: at(d), arrives: at(a) })),
});

// Walk 5, ride 10→20, transfer at the same stop, ride 25→40, walk 3: leave at 5, arrive at 43.
const trip: Itinerary = {
  id: 'trip',
  departureTime: at(5),
  arrivalTime: at(43),
  durationSeconds: 38 * 60,
  transfers: 1,
  steps: [
    walk(5),
    leg(10, 20, [[10, 20], [20, 30], [30, 40]]),
    leg(25, 40, [[25, 40], [35, 50], [45, 60]]),
    walk(3),
  ],
};
const now = Date.parse(at(0));
const transit = (itinerary: Itinerary) => itinerary.steps.filter((step): step is TransitStep => step.kind === 'transit');

describe('picking a departure for a planned trip', () => {
  it('leaves the trip as planned with nothing picked', () => {
    expect(retimeItinerary(trip, new Map(), now)).toBe(trip);
  });

  it('moves to the next departure the rider can still make once the planned one is out of reach', () => {
    // At 6 the 5-minute walk reaches the stop at 11: the 10 is gone, so the trip takes the 20.
    const late = retimeItinerary(trip, new Map(), Date.parse(at(6)));
    const [first, second] = transit(late);
    expect(first!.from.time).toBe(at(20));
    expect(late.departureTime).toBe(at(15));
    // The connection moves with it.
    expect(second!.from.time).toBe(at(35));
    // A picked departure that's now out of reach moves on too.
    expect(transit(retimeItinerary(trip, new Map([[0, at(20)]]), Date.parse(at(16))))[0]!.from.time).toBe(at(30));
  });

  it('re-times the picked leg and moves a now-missed connection to the next one it can make', () => {
    const retimed = retimeItinerary(trip, new Map([[0, at(20)]]), now);
    const [first, second] = transit(retimed);
    expect(first!.from.time).toBe(at(20));
    expect(first!.to.time).toBe(at(30));
    // The stop in between moves with its leg.
    expect(first!.stops![0]!.time).toBe(at(25));
    // Arriving at 30, the 25 is gone: the 35 is the first one to make.
    expect(second!.from.time).toBe(at(35));
    expect(retimed.departureTime).toBe(at(15));
    expect(retimed.arrivalTime).toBe(at(53));
    expect(retimed.durationSeconds).toBe(38 * 60);
  });

  it('drops the previous run ID on changed departures and matches the exact newly identified run', () => {
    const identified: Itinerary = {
      ...trip,
      steps: trip.steps.map((step, index) => step.kind === 'transit' ? {
        ...step,
        tripId: `original-run-${index}`,
        liveRoute: { agencyId: 'mta-bus', routeId: 'M15', boardStopId: `board-${index}`, alightStopId: `alight-${index}`, directionId: 1 },
      } : step),
    };
    const selected = retimeItinerary(identified, new Map([[0, at(20)]]), now);
    expect(transit(selected).every((step) => step.tripId === undefined)).toBe(true);
    expect(transit(selected).map((step) => step.liveRoute)).toEqual(transit(identified).map((step) => step.liveRoute));
    const fresh: Itinerary = {
      ...selected,
      steps: selected.steps.map((step, index) => step.kind === 'transit' ? { ...step, tripId: `actual-later-run-${index}` } : step),
    };
    expect(sameTripSelection(createTripSelectionIdentity(selected), createTripSelectionIdentity(fresh))).toBe(true);
    const wrongTime: Itinerary = { ...fresh, steps: fresh.steps.map((step, index) => index === 1 && step.kind === 'transit'
      ? { ...step, from: { ...step.from, time: at(21) } } : step) };
    expect(sameTripSelection(createTripSelectionIdentity(selected), createTripSelectionIdentity(wrongTime))).toBe(false);
  });

  it('keeps known run IDs for unchanged departures and still rejects conflicting known IDs', () => {
    const identified: Itinerary = { ...trip, steps: trip.steps.map((step, index) => step.kind === 'transit' ? { ...step, tripId: `run-${index}` } : step) };
    const unchanged = retimeItinerary(identified, new Map(), now);
    expect(unchanged).toBe(identified);
    expect(transit(unchanged).map((step) => step.tripId)).toEqual(['run-1', 'run-2']);
    const conflicting: Itinerary = { ...identified, steps: identified.steps.map((step) => step.kind === 'transit' ? { ...step, tripId: 'different-run' } : step) };
    expect(sameTripSelection(createTripSelectionIdentity(unchanged), createTripSelectionIdentity(conflicting))).toBe(false);
  });

  it('retains an unchanged first run when only the following leg changes', () => {
    const identified: Itinerary = { ...trip, steps: trip.steps.map((step, index) => step.kind === 'transit' ? { ...step, tripId: `run-${index}` } : step) };
    const selected = retimeItinerary(identified, new Map([[1, at(35)]]), now);
    expect(transit(selected).map((step) => step.tripId)).toEqual(['run-1', undefined]);
  });

  it('retains a known run for an equivalent departure instant with a different timezone spelling', () => {
    const sameInstant = '2026-10-15T09:10:00-04:00';
    const identified: Itinerary = { ...trip, steps: trip.steps.map((step, index) => index === 1 && step.kind === 'transit'
      ? { ...step, tripId: 'same-run', departures: [{ departs: sameInstant, arrives: '2026-10-15T09:20:00-04:00' }] } : step) };
    const selected = retimeItinerary(identified, new Map([[0, sameInstant]]), now);
    expect(transit(selected)[0]?.from.time).toBe(sameInstant);
    expect(transit(selected)[0]?.tripId).toBe('same-run');
  });

  it('pulls later legs earlier when an earlier departure is picked', () => {
    // Planned: ride 20→30, then the 35. Picking the 10 makes the 25 (after a minute to change) the connection.
    const later: Itinerary = {
      ...trip,
      departureTime: at(15),
      arrivalTime: at(53),
      steps: [walk(5), leg(20, 30, [[10, 20], [20, 30]]), leg(35, 50, [[25, 40], [35, 50]]), walk(3)],
    };
    const retimed = retimeItinerary(later, new Map([[0, at(10)]]), now);
    const [, second] = transit(retimed);
    expect(second!.from.time).toBe(at(25));
    expect(retimed.departureTime).toBe(at(5));
    expect(retimed.arrivalTime).toBe(at(43));
    // Arriving at 20 leaves too little time to change for one leaving at 20, so a same-minute connection isn't taken.
    const tight = retimeItinerary({ ...later, steps: [walk(5), leg(20, 30, [[10, 20], [20, 30]]), leg(35, 50, [[20, 35], [35, 50]]), walk(3)] }, new Map([[0, at(10)]]), now);
    expect(transit(tight)[1]!.from.time).toBe(at(35));
  });

  it('marks which departures are taken and which can still be made', () => {
    const options = legDepartureOptions(trip, new Map([[0, at(20)]]), now);
    expect(options[0]!.map((option) => option.selected)).toEqual([false, true, false]);
    expect(options[1]!.map((option) => option.reachable)).toEqual([false, true, true]);
    expect(options[1]!.find((option) => option.selected)!.departs).toBe(at(35));
  });

  it('shows the taken departure and the next ones it can make in the box', () => {
    const options = legDepartureOptions(trip, new Map([[0, at(20)]]), now);
    expect(quickDepartureOptions(options[1]!, 3).map((option) => option.departs)).toEqual([at(35), at(45)]);
    // A departure leaving before the rider can walk to the stop can't be picked.
    const soon = legDepartureOptions(trip, new Map(), Date.parse(at(8)));
    expect(soon[0]!.map((option) => option.reachable)).toEqual([false, true, true]);
  });
});

describe('stop dots from far away', () => {
  const line = (spacingDegrees: number) => Array.from({ length: 20 }, (_, index) => ({ lat: 40.7 + index * spacingDegrees, lng: -73.9 }));

  it('waits for closer zoom the closer together the stops are', () => {
    const cityBus = stopRevealZoom(line(0.002)); // ~220 m apart
    const commuterRail = stopRevealZoom(line(0.03)); // ~3 km apart
    expect(cityBus).toBeGreaterThan(commuterRail);
    expect(cityBus).toBeGreaterThan(12);
    expect(commuterRail).toBeLessThan(11);
  });

  it('ignores a stop listed twice at one place and a lone stop', () => {
    expect(stopRevealZoom([point])).toBe(0);
    expect(stopRevealZoom([...line(0.03), line(0.03)[0]!])).toBeCloseTo(stopRevealZoom(line(0.03)), 2);
  });

  it('lets one bunched-up pair of stops off, and decides each trip leg on its own', () => {
    const spaced = line(0.03);
    expect(stopRevealZoom([...spaced, { lat: spaced[5]!.lat + 0.0003, lng: -73.9 }])).toBeLessThan(11);
    // Leg 0: rail stops miles apart; leg 1: city bus stops a block apart.
    const stops: TripMapStop[] = [
      ...spaced.map((stop): TripMapStop => ({ point: stop, kind: 'via', leg: 0 })),
      ...line(0.001).map((stop): TripMapStop => ({ point: { lat: stop.lat + 1, lng: stop.lng }, kind: 'via', leg: 1 })),
    ];
    const zooms = viaRevealZooms(stops);
    expect(zooms.get(0)).toBeLessThan(11);
    expect(zooms.get(1)).toBeGreaterThan(13);
  });

  it('reads a native region on the same zoom scale as the web map', () => {
    expect(zoomForRegion(360, 256)).toBeCloseTo(0);
    expect(zoomForRegion(0.01, 400)).toBeGreaterThan(15);
  });
});

describe('saved place icons', () => {
  it('follow the name the place was saved under', () => {
    expect(savedPlaceIcon('Home')).toBe('home');
    expect(savedPlaceIcon('My work')).toBe('work');
    expect(savedPlaceIcon('Stony Brook University')).toBe('school');
    expect(savedPlaceIcon('Penn Station')).toBe('place');
  });
});

describe('changing departures under way', () => {
  it('keeps the ride boarded, offers the rest, and moves nothing that was not picked', () => {
    const underWay = { lockedLegs: 1 };
    const [first, second] = legDepartureOptions(trip, new Map(), Date.parse(at(60)), underWay);
    expect(first).toEqual([]);
    expect(second!.map(({ selected, reachable }) => [selected, reachable])).toEqual([[true, true], [false, true], [false, true]]);
    expect(retimeItinerary(trip, new Map(), Date.parse(at(60)), underWay)).toBe(trip);
    const changed = retimeItinerary(trip, new Map([[1, at(35)]]), Date.parse(at(12)), underWay);
    expect(changed.steps[1]).toBe(trip.steps[1]);
    expect(transit(changed)[1]!.from.time).toBe(at(35));
    expect(changed.arrivalTime).toBe(at(53));
  });

  it('counts a late ride against the connection, and the rest of a walk under way from now', () => {
    const late = legDepartureOptions(trip, new Map(), Date.parse(at(12)), { lockedLegs: 1, lockedArrival: at(30) });
    expect(late[1]!.map(({ reachable }) => reachable)).toEqual([false, true, true]);
    // Two minutes of walking left of the five: the 10 can still be made at 8, not at 9.
    const left = (minute: number) => legDepartureOptions(trip, new Map(), Date.parse(at(minute)), { lockedLegs: 0, walkSeconds: 120 })[0]![0]!.reachable;
    expect([left(8), left(9)]).toEqual([true, false]);
  });

  it('moves a later ride only when an earlier pick misses it', () => {
    const changed = retimeItinerary(trip, new Map([[0, at(20)]]), Date.parse(at(0)), { lockedLegs: 0 });
    expect(transit(changed).map(({ from }) => from.time)).toEqual([at(20), at(35)]);
  });
});

it('a changed departure drops the old train\'s tracks', () => {
  const tracked = { ...trip, steps: trip.steps.map((step) => (step.kind === 'transit' ? { ...step, boardTrack: 'A', alightTrack: '19' } : step)) };
  const changed = transit(retimeItinerary(tracked, new Map([[0, at(20)]]), Date.parse(at(0))));
  expect(changed[0]!.boardTrack).toBeUndefined();
  expect(changed[0]!.alightTrack).toBeUndefined();
});

describe('lines that go the same way', () => {
  const mid = (name: string, lat: number) => ({ name, location: { lat, lng: -73.9 }, time: at(12) });
  const line = (name: string, departs: number, arrives: number, departures: [number, number][], stops: ReturnType<typeof mid>[]): TransitStep => {
    const { alternatives: _none, ...ride } = leg(departs, arrives, departures);
    return { ...ride, line: { name, shortName: name }, stops };
  };
  const s79 = line('S79', 10, 20, [[10, 20], [30, 40]], [mid('Shared', 40.75), mid('Only S79', 40.76)]);
  const s59 = line('S59', 14, 26, [[14, 26], [34, 46]], [mid('Shared', 40.75), mid('Only S59', 40.78)]);
  const both: Itinerary = { ...trip, arrivalTime: at(20), steps: [walk(5), { ...s79, alternatives: [s59] }] };

  it('offers every line its departures', () => {
    const options = legDepartureOptions(both, new Map(), now)[0]!;
    expect(new Set(options.map((option) => option.lineKey)).size).toBe(2);
    expect(options).toHaveLength(4);
    expect(rideLines(transit(both)[0]!).map((ride) => ride.line.name)).toEqual(['S79', 'S59']);
  });

  it('puts the trip on the line picked, keeping the other to go back to', () => {
    const pick = legDepartureOptions(both, new Map(), now)[0]!.find((option) => option.departs === at(14))!;
    const moved = transit(retimeItinerary(both, new Map([[0, departureChoiceKey(pick)]]), now))[0]!;
    expect(moved.line.name).toBe('S59');
    expect(moved.from.time).toBe(at(14));
    expect(moved.alternatives!.map((ride) => ride.line.name)).toEqual(['S79']);
  });

  it('takes the other line once the planned departure is missed', () => {
    expect(transit(retimeItinerary(both, new Map(), Date.parse(at(6))))[0]!.line.name).toBe('S59');
  });

  it('tells which stops are on one line only', () => {
    expect(stopsApart(s79, [s59])).toEqual([{ name: 'Only S79', index: 1, only: true }]);
  });
});
