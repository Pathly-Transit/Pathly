// Adds each subway entrance's corner ("Broadway & W 34th St, NE corner") or street and side ("31st St, W side") as the last element of its row
// in mobile/src/data/subwayEntrances.json and firebase/functions/src/subwayEntrances.json. No entrance
// data names streets, so they're the nearest OpenStreetMap roads, from the map build's extract.
// Run from the repo root after generate-subway-entrances.mjs, then add-entrance-directions.mjs:
//   node scripts/add-entrance-streets.mjs <roads1_pbf_new-york.ndjson>
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const roadsFile = process.argv[2];
if (!roadsFile) throw new Error('Pass the roads extract (roads1_pbf_new-york.ndjson)');

/** The street an entrance is on, and the one it crosses, are within this of it. */
const STREET_METERS = 40;
const CROSS_STREET_METERS = 55;
/** Streets that don't come this close to each other don't meet at the entrance. */
const CROSSING_METERS = 30;
const SKIPPED = /^(motorway|trunk_link|primary_link|secondary_link|service|track|footway|path|cycleway|steps|pedestrian_link|corridor|construction)/;

const appFile = new URL('../mobile/src/data/subwayEntrances.json', import.meta.url);
const backendFile = new URL('../firebase/functions/src/subwayEntrances.json', import.meta.url);
const app = JSON.parse(readFileSync(appFile, 'utf8')).map((row) => row.slice(0, 5));
const backend = Object.fromEntries(Object.entries(JSON.parse(readFileSync(backendFile, 'utf8'))).map(([stop, rows]) => [stop, rows.map((row) => row.slice(0, 4))]));

const key = (lat, lon) => `${lat},${lon}`;
const points = new Map();
for (const [, lat, lon] of app) points.set(key(lat, lon), { lat, lon, near: new Map() });
for (const rows of Object.values(backend)) for (const [lat, lon] of rows) if (!points.has(key(lat, lon))) points.set(key(lat, lon), { lat, lon, near: new Map() });

// Entrances by ~0.0015 degree cell, so each road only meets the entrances beside it.
const CELL = 0.0015;
const cells = new Map();
for (const point of points.values()) {
  const id = `${Math.floor(point.lat / CELL)},${Math.floor(point.lon / CELL)}`;
  cells.set(id, [...(cells.get(id) ?? []), point]);
}

/** Meters from an entrance to a road segment, and the nearest place on it (meters east and north of the entrance). */
function nearestOn(point, a, b) {
  const kx = Math.cos((point.lat * Math.PI) / 180) * 111_320;
  const ax = (a[0] - point.lon) * kx, ay = (a[1] - point.lat) * 110_540;
  const bx = (b[0] - point.lon) * kx, by = (b[1] - point.lat) * 110_540;
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
  return { meters: Math.hypot(ax + t * dx, ay + t * dy), segment: [ax, ay, bx, by] };
}

for await (const line of createInterface({ input: createReadStream(roadsFile) })) {
  if (!line) continue;
  const [, kind, name, , , , , coords] = JSON.parse(line);
  if (!name || SKIPPED.test(kind) || !Array.isArray(coords)) continue;
  for (let index = 0; index + 3 < coords.length; index += 2) {
    const a = [coords[index], coords[index + 1]];
    const b = [coords[index + 2], coords[index + 3]];
    if (Math.max(a[0], b[0]) < -74.3 || Math.min(a[0], b[0]) > -73.6 || Math.max(a[1], b[1]) < 40.45 || Math.min(a[1], b[1]) > 40.95) continue;
    const seen = new Set();
    for (let y = Math.floor(Math.min(a[1], b[1]) / CELL) - 1; y <= Math.floor(Math.max(a[1], b[1]) / CELL) + 1; y += 1) {
      for (let x = Math.floor(Math.min(a[0], b[0]) / CELL) - 1; x <= Math.floor(Math.max(a[0], b[0]) / CELL) + 1; x += 1) {
        for (const point of cells.get(`${y},${x}`) ?? []) {
          if (seen.has(point)) continue;
          seen.add(point);
          const { meters, segment } = nearestOn(point, a, b);
          if (meters > CROSS_STREET_METERS) continue;
          const street = point.near.get(name) ?? { name, meters: Infinity, segments: [] };
          street.meters = Math.min(street.meters, meters);
          street.segments.push(segment);
          point.near.set(name, street);
        }
      }
    }
  }
}

const WORDS = { Street: 'St', Avenue: 'Ave', Boulevard: 'Blvd', Road: 'Rd', Place: 'Pl', Parkway: 'Pkwy', Square: 'Sq', Drive: 'Dr', Lane: 'Ln', Court: 'Ct', Highway: 'Hwy', Plaza: 'Plz', Terrace: 'Ter', Expressway: 'Expy', Turnpike: 'Tpke' };
/** "West 34th Street" is "W 34th St", "Park Avenue South" is "Park Ave S". */
function shortName(name) {
  const words = name.split(' ');
  return words.map((word, index) => {
    if (word === 'Saint') return 'St';
    if (index === 0 && (words.length > 2 || words[1] === 'Broadway') && /^(West|East|North|South)$/.test(word)) return word[0];
    if (index > 0 && index === words.length - 1 && /^(West|East|North|South)$/.test(word)) return word[0];
    if (index > 0 && word === 'Southwest') return 'SW';
    return index > 0 && WORDS[word] ? WORDS[word] : word;
  }).join(' ');
}

function segmentDistance(p, q) {
  const cross = (ox, oy, ax, ay, bx, by) => (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);
  const [a, b, c, d] = p, [e, f, g, h] = q;
  if (cross(a, b, c, d, e, f) * cross(a, b, c, d, g, h) < 0 && cross(e, f, g, h, a, b) * cross(e, f, g, h, c, d) < 0) return 0;
  const toSegment = (x, y, [x1, y1, x2, y2]) => {
    const dx = x2 - x1, dy = y2 - y1;
    const t = dx || dy ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
  };
  return Math.min(toSegment(a, b, q), toSegment(c, d, q), toSegment(e, f, p), toSegment(g, h, p));
}

/** How far off its line of sight a street must be for its side to be sure. */
const SIDE_METERS = 1;

/** A street's nearest stretch to the entrance (at 0, 0): its direction, pointing north, and the way from it to the entrance. */
function stretchOf(street) {
  let best;
  for (const [ax, ay, bx, by] of street.segments) {
    const dx = bx - ax, dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (length * length)));
    const away = [-(ax + t * dx), -(ay + t * dy)];
    const meters = Math.hypot(...away);
    const flip = dy < 0 || (dy === 0 && dx < 0) ? -1 : 1;
    if (!best || meters < best.meters) best = { meters, away, north: [(flip * dx) / length, (flip * dy) / length] };
  }
  return best;
}

/**
 * Which corner of two streets (or side of one) the entrance is at, as riders and signs say it: north
 * is the way the more north-south street runs, uptown in Manhattan.
 */
function placeAt(on, crossing) {
  const stretches = [on, crossing].filter(Boolean).map(stretchOf);
  if (stretches.some((stretch) => !stretch)) return undefined;
  const upright = (stretch) => Math.abs(stretch.north[1]);
  if (!crossing) {
    const [{ away, north }] = stretches;
    const runsNorth = upright(stretches[0]) >= Math.SQRT1_2;
    const offset = runsNorth ? away[0] * north[1] - away[1] * north[0] : away[0] * -north[1] * Math.sign(north[0] || 1) + away[1] * Math.abs(north[0]);
    if (Math.abs(offset) < SIDE_METERS) return undefined;
    return `${runsNorth ? (offset > 0 ? 'E' : 'W') : offset > 0 ? 'N' : 'S'} side`;
  }
  const [avenue, street] = upright(stretches[0]) >= upright(stretches[1]) ? stretches : [stretches[1], stretches[0]];
  const [x, y] = avenue.north;
  const north = street.away[0] * x + street.away[1] * y;
  const east = avenue.away[0] * y - avenue.away[1] * x;
  if (Math.abs(north) < SIDE_METERS && Math.abs(east) < SIDE_METERS) return undefined;
  if (Math.abs(north) < SIDE_METERS) return `${east > 0 ? 'E' : 'W'} side`;
  if (Math.abs(east) < SIDE_METERS) return `${north > 0 ? 'N' : 'S'} side`;
  return `${north > 0 ? 'N' : 'S'}${east > 0 ? 'E' : 'W'} corner`;
}

function streetAt({ near }) {
  const streets = [...near.values()].sort((a, b) => a.meters - b.meters);
  const on = streets[0];
  if (!on || on.meters > STREET_METERS) return undefined;
  const name = shortName(on.name);
  const meets = (street) => street.segments.some((p) => on.segments.some((q) => segmentDistance(p, q) <= CROSSING_METERS));
  const crossing = streets.slice(1).find((street) => shortName(street.name) !== name && meets(street));
  const place = placeAt(on, crossing);
  const placed = (text) => (place ? `${text}, ${place}` : text);
  if (!crossing) return placed(name);
  // Always the same way around, the avenue first: "7th Ave & W 40th St".
  const other = shortName(crossing.name);
  const numbered = (street) => /\d(st|nd|rd|th) (St|Rd|Dr|Pl)$/.test(street);
  const swap = numbered(name) !== numbered(other) ? numbered(name) : name > other;
  return placed(swap ? `${other} & ${name}` : `${name} & ${other}`);
}

let named = 0;
const streets = new Map([...points].map(([id, point]) => {
  const street = streetAt(point);
  if (street) named += 1;
  return [id, street];
}));
const withStreet = (row, lat, lon) => (streets.get(key(lat, lon)) ? [...row, streets.get(key(lat, lon))] : row);
writeFileSync(appFile, `[\n${app.map((row) => JSON.stringify(withStreet(row, row[1], row[2]))).join(',\n')}\n]\n`);
writeFileSync(backendFile, `{\n${Object.entries(backend).map(([stop, rows]) => `${JSON.stringify(stop)}: [${rows.map((row) => JSON.stringify(withStreet(row, row[0], row[1]))).join(', ')}]`).join(',\n')}\n}\n`);
console.log(`Named ${named} of ${points.size} entrances' streets`);
