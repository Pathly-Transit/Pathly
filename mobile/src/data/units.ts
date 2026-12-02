/** How distances are shown (Settings -> Travel preferences). */
export type Units = 'us' | 'metric';

const METERS_PER_MILE = 1609.344;
const FEET_PER_METER = 3.28084;

/** A walk: "0.4 mi" or "250 ft", "650 m" or "1.2 km". */
export function formatWalkDistance(meters: number, units: Units = 'us'): string {
  if (units === 'metric') return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  const miles = meters / METERS_PER_MILE;
  if (miles >= 0.1) return `${miles.toFixed(1)} mi`;
  return `${Math.max(50, Math.round((meters * FEET_PER_METER) / 50) * 50)} ft`;
}

/** How far off a place is: "0.3 mi", "4.2 mi", "18 mi", enough to tell the right Main St from one across the island. */
export function formatDistanceAway(meters: number, units: Units = 'us'): string {
  const [far, name] = units === 'metric' ? [meters / 1000, 'km'] : [meters / METERS_PER_MILE, 'mi'];
  if (far < 0.1) return `<0.1 ${name}`;
  return far < 10 ? `${far.toFixed(1)} ${name}` : `${Math.round(far)} ${name}`;
}
