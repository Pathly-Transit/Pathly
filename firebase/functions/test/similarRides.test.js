const assert = require('node:assert/strict');
const test = require('node:test');

const { computeRouteGeometry } = require('../lib/gtfsGeometry');
const { similarRides } = require('../lib/similarRides');
const { TransitNetwork } = require('../lib/transitNetwork');
const { buildTimetable, clock, stopIndex } = require('./helpers/routingFeeds');

/** Buses from the mall to the station: S1 and S2 part ways for one stop, S3 goes a long way round, S4 elsewhere. */
async function busNetwork() {
  const runs = { S1: [['M', 0], ['P', 4], ['Q1', 8], ['R', 12], ['E', 16]], S2: [['M2', 5], ['P', 9], ['Q2', 14], ['R', 18], ['E', 22]], S3: [['M', 0], ['Z1', 10], ['Z2', 20], ['Z3', 40], ['E', 60]], S4: [['M', 0], ['P', 4], ['Z1', 9]] };
  const trips = ['route_id,service_id,trip_id,trip_headsign,direction_id'];
  const times = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence'];
  for (const [route, stops] of Object.entries(runs)) {
    trips.push(`${route},WK,${route}-1,East,0`);
    stops.forEach(([stop, minutes], index) => times.push(`${route}-1,${clock(480 + minutes)},${clock(480 + minutes)},${stop},${index + 1}`));
  }
  const stops = { M: [40.58, -74.17], M2: [40.5803, -74.17], P: [40.573, -74.17], Q1: [40.566, -74.176], Q2: [40.566, -74.164], R: [40.559, -74.17], E: [40.55, -74.17], Z1: [40.6, -74.14], Z2: [40.61, -74.12], Z3: [40.6, -74.1] };
  const timetable = await buildTimetable('nice', {
    'agency.txt': 'agency_id,agency_name,agency_url\nLIBUS,Bus,http://www.nicebus.com\n',
    'routes.txt': `route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n${Object.keys(runs).map((route) => `${route},LIBUS,${route},${route},3,60AA47,FFFFFF`).join('\n')}\n`,
    'stops.txt': `stop_id,stop_name,stop_lat,stop_lon\n${Object.entries(stops).map(([id, [lat, lon]]) => `${id},${id},${lat},${lon}`).join('\n')}\n`,
    'trips.txt': `${trips.join('\n')}\n`,
    'stop_times.txt': `${times.join('\n')}\n`,
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260101,20271231\n',
  });
  return new TransitNetwork([{ agencyId: 'nice', version: 'test', timetable }]);
}

test('a line sharing most stops and about as quick stands in for another; a detour or a line elsewhere does not', async () => {
  const network = await busNetwork();
  const at = stopIndex(network, 'M');
  let pattern = -1;
  for (let index = network.stopPatternStart[at]; index < network.stopPatternStart[at + 1]; index += 1) {
    const candidate = network.stopPatternPattern[index];
    if (network.routes[network.patternRoute[candidate]].shortName === 'S1') pattern = candidate;
  }
  assert.notEqual(pattern, -1);
  const found = similarRides(network, pattern, 0, 4);
  assert.deepEqual(found.map((ride) => network.routes[ride.route].shortName), ['S2']);
  // Its stop is the next bay.
  assert.ok(found[0].walkSeconds > 0 && found[0].walkSeconds < 90);
  assert.deepEqual([found[0].boardPosition, found[0].alightPosition], [0, 4]);
});

test('a subway line is drawn as it runs by day, its overnight stops kept as another way', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const stopsById = new Map(ids.map((id, index) => [id, { stopId: id, name: id, lat: 40.7 + index / 100, lon: -73.9 }]));
  const tripsById = new Map();
  const byTrip = new Map();
  const add = (tripId, hour, stops) => {
    tripsById.set(tripId, { tripId, routeId: 'A', serviceId: 'WK', headsign: 'Far', directionId: 0 });
    byTrip.set(tripId, stops.map((stopId, index) => ({ tripId, stopId, arrivalTime: clock(hour * 60 + index * 3), departureTime: clock(hour * 60 + index * 3), stopSequence: index + 1 })));
  };
  for (let hour = 8; hour < 18; hour += 1) add(`day-${hour}`, hour, ['a', 'c', 'e']);
  add('night', 2, ids);
  const input = { directionalStops: false, stopsById, tripsById, byTrip, shapes: () => new Map() };
  const usual = computeRouteGeometry({ ...input, usualService: true }, 0);
  assert.deepEqual(usual.stops.map((stop) => stop.stopId), ['a', 'c', 'e']);
  assert.deepEqual(usual.branches.map((branch) => branch.stops.map((stop) => stop.stopId)), [ids]);
  // Every other agency's line is still its longest trip.
  assert.deepEqual(computeRouteGeometry(input, 0).stops.map((stop) => stop.stopId), ids);
});
