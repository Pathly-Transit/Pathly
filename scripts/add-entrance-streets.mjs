// Adds each subway entrance's street or corner ("Broadway & W 34 St") as the last element of its row
// in mobile/src/data/subwayEntrances.json and firebase/functions/src/subwayEntrances.json. No entrance
// data names streets, so they're the nearest OpenStreetMap roads, from the map build's extract.
// Run from the repo root after generate-subway-entrances.mjs:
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

const WORDS = { Street: 'St', Avenue: 'Av', Boulevard: 'Blvd', Road: 'Rd', Place: 'Pl', Parkway: 'Pkwy', Square: 'Sq', Drive: 'Dr', Lane: 'Ln', Court: 'Ct', Highway: 'Hwy', Plaza: 'Plz', Terrace: 'Ter', Expressway: 'Expy', Turnpike: 'Tpke' };
/** The MTA's own style: "West 34th Street" is "W 34 St", "5th Avenue" is "5 Av". */
function shortName(name) {
  const words = name.split(' ');
  return words.map((word, index) => {
    if (word === 'Saint') return 'St';
    if (index === 0 && words.length > 2 && /^(West|East|North|South)$/.test(word)) return word[0];
    if (index > 0 && WORDS[word]) return WORDS[word];
    return word.replace(/^(\d+)(st|nd|rd|th)$/, '$1');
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

function streetAt({ near }) {
  const streets = [...near.values()].sort((a, b) => a.meters - b.meters);
  const on = streets[0];
  if (!on || on.meters > STREET_METERS) return undefined;
  const name = shortName(on.name);
  const meets = (street) => street.segments.some((p) => on.segments.some((q) => segmentDistance(p, q) <= CROSSING_METERS));
  const crossing = streets.slice(1).find((street) => shortName(street.name) !== name && meets(street));
  if (!crossing) return name;
  // Always the same way around, the avenue first: "7 Av & W 40 St".
  const other = shortName(crossing.name);
  const numbered = (street) => /\d (St|Rd|Dr|Pl)$/.test(street);
  const swap = numbered(name) !== numbered(other) ? numbered(name) : name > other;
  return swap ? `${other} & ${name}` : `${name} & ${other}`;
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
