// Adds which way trains run from each subway entrance that only reaches one platform, as the last
// element of its row: 'N' or 'S' in firebase/functions/src/subwayEntrances.json (the GTFS platform
// suffix it leads to), and what it's signed ("Uptown & The Bronx") in
// mobile/src/data/subwayEntrances.json. From OpenStreetMap's subway entrances (their descriptions:
// "1 trains Downtown", "all A,C,E trains"), and the state's "MTA Subway Stations" open data for which
// way each station calls north. An entrance OpenStreetMap doesn't describe counts for both ways.
// Run from the repo root after add-entrance-streets.mjs:
//   node scripts/add-entrance-directions.mjs [saved Overpass answer.json]
import { readFileSync, writeFileSync } from 'node:fs';

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const QUERY = '[out:json][timeout:60];node["railway"="subway_entrance"](40.50,-74.26,40.92,-73.70);out;';
const STATIONS = 'https://data.ny.gov/resource/39hk-dx4f.json?$limit=1000';
/** An OpenStreetMap entrance this close is the same one. */
const MATCH_METERS = 12;

const saved = process.argv[2];
const osm = saved
  ? JSON.parse(readFileSync(saved, 'utf8'))
  : await (await fetch(OVERPASS, { method: 'POST', headers: { 'User-Agent': 'entrance-direction-script' }, body: new URLSearchParams({ data: QUERY }) })).json();
const stations = new Map((await (await fetch(STATIONS)).json()).map((station) => [station.gtfs_stop_id, station]));

/** Ends of lines, by the GTFS direction that runs to them, wherever they're named. */
const NORTH = /^(uptown|to (the bronx|wakefield|pelham bay park|242nd|8th avenue|forest hills|jamaica|queens|flushing$))/i;
const SOUTH = /^(downtown|to (euclid|flatbush|new lots|canarsie|bay ridge|church avenue|broad street|coney island))/i;

/** What an entrance is signed for, when that's one way only: "Uptown & The Bronx". */
function signedFor(description) {
  const text = description?.split(';').map((part) => part.trim()).filter((part) => !/^PATH/i.test(part));
  if (text?.length !== 1) return undefined;
  const match = /^\S*\s*trains\s+(.+)$/i.exec(text[0].replace(/\s*,\s*/g, ','));
  return match && !/\b(all|or)\b/i.test(match[1]) ? match[1].replace(/–.*$/, '').trim() : undefined;
}

function directionAt(stopId, signed) {
  const station = stations.get(stopId);
  if (NORTH.test(signed)) return 'N';
  if (SOUTH.test(signed)) return 'S';
  if (!station) return undefined;
  // "to Manhattan", "to Brooklyn": whichever way this station's own signs call that, if only one does.
  const to = /^to (.+)$/i.exec(signed)?.[1].toLowerCase();
  if (!to) return undefined;
  const north = station.north_direction_label?.toLowerCase().includes(to) ?? false;
  const south = station.south_direction_label?.toLowerCase().includes(to) ?? false;
  return north === south ? undefined : north ? 'N' : 'S';
}

const meters = (aLat, aLon, bLat, bLon) => Math.hypot((aLon - bLon) * Math.cos((aLat * Math.PI) / 180), aLat - bLat) * 111_320;
function nearest(lat, lon) {
  let best;
  for (const node of osm.elements) {
    const distance = meters(lat, lon, node.lat, node.lon);
    if (distance <= MATCH_METERS && (!best || distance < best.distance)) best = { node, distance };
  }
  return best?.node;
}

const backendFile = new URL('../firebase/functions/src/subwayEntrances.json', import.meta.url);
const appFile = new URL('../mobile/src/data/subwayEntrances.json', import.meta.url);
const backend = JSON.parse(readFileSync(backendFile, 'utf8'));
const app = JSON.parse(readFileSync(appFile, 'utf8'));
const key = (lat, lon) => `${lat},${lon}`;
const signs = new Map();
let oneWay = 0;
for (const [stopId, rows] of Object.entries(backend)) {
  const directions = rows.map(([lat, lon]) => {
    const signed = signedFor(nearest(lat, lon)?.tags.description);
    const direction = signed && directionAt(stopId, signed);
    return direction ? { direction, signed } : undefined;
  });
  // Every entrance one way would leave the other platform with none: one is wrong, so none is used.
  const known = new Set(directions.map((found) => found?.direction));
  const usable = known.size > 1;
  backend[stopId] = rows.map((row, index) => {
    const plain = row.slice(0, 5);
    const found = usable ? directions[index] : undefined;
    if (!found) return plain;
    oneWay += 1;
    signs.set(key(row[0], row[1]), found.signed.replace(/^to /i, 'To '));
    while (plain.length < 5) plain.push('');
    return [...plain, found.direction];
  });
}
const appRows = app.map((row) => {
  const plain = row.slice(0, 6);
  const signed = signs.get(key(row[1], row[2]));
  if (!signed) return plain;
  while (plain.length < 6) plain.push('');
  return [...plain, signed];
});
writeFileSync(appFile, `[\n${appRows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n`);
writeFileSync(backendFile, `{\n${Object.entries(backend).map(([stop, rows]) => `${JSON.stringify(stop)}: [${rows.map((row) => JSON.stringify(row)).join(', ')}]`).join(',\n')}\n}\n`);
console.log(`Marked ${oneWay} entrances as one way only`);
