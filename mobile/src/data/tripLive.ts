import { formatTripClock, lineInText, type Itinerary, type TransitStep } from './tripPlanning';

/**
 * What the backend's live check (firebase/functions/src/tripLive.ts) found about a leg, as short
 * notes for the trip screens: live times, and a cancelled trip or skipped stop. Connections into
 * the leg, tight or likely missed, get no note.
 */
export type TripLegNoteKind = 'live' | 'late' | 'cancelled' | 'skips-stop' | 'skips-between';
export type TripLegNote = { kind: TripLegNoteKind; text: string; tone: 'live' | 'warning' | 'danger' };

/** Within this of the plan, a live leg reads as on time. */
const ON_TIME_SECONDS = 60;
/** This late or more is worth a warning, not just a live note. */
const LATE_WARNING_SECONDS = 3 * 60;

const minutesText = (seconds: number) => `${Math.max(1, Math.round(Math.abs(seconds) / 60))} min`;

export function legNotes(step: TransitStep): TripLegNote[] {
  const notes: TripLegNote[] = [];
  const live = step.live;
  if (live?.status === 'cancelled') {
    notes.push({ kind: 'cancelled', text: 'Cancelled', tone: 'danger' });
  } else if (live?.status === 'skips-stop' || step.skipped?.from || step.skipped?.to) {
    // Its own trip says so, or the line's live vehicles are all skipping it (a detour).
    const which = step.skipped?.from && !step.skipped.to ? 'Not stopping where you get on' : step.skipped?.to && !step.skipped.from ? 'Not stopping where you get off' : 'Skipping your stop';
    notes.push({ kind: 'skips-stop', text: live?.status === 'skips-stop' ? 'Skipping your stop' : which, tone: 'danger' });
  } else if (step.skipped?.stops?.length) {
    const count = step.skipped.stops.length;
    notes.push({ kind: 'skips-between', text: `Skipping ${count === 1 ? (step.stops?.[step.skipped.stops[0]!]?.name ?? '1 stop') : `${count} stops`} on the way`, tone: 'warning' });
  }
  if (live?.status === 'cancelled' || live?.status === 'skips-stop') {
    // Said above.
  } else if (live?.status === 'tracked') {
    const delay = live.delaySeconds ?? 0;
    const atArrival = live.delayAt === 'arrival';
    const leaves = !atArrival && live.departs ? `, leaves ${formatTripClock(live.departs)}` : '';
    if (Math.abs(delay) < ON_TIME_SECONDS) notes.push({ kind: 'live', text: atArrival ? 'Live: arrival on time' : 'Live: on time', tone: 'live' });
    else notes.push({ kind: delay > 0 ? 'late' : 'live', text: `Live: ${atArrival ? 'arrival ' : ''}${minutesText(delay)} ${delay > 0 ? 'late' : 'early'}${leaves}`, tone: delay >= LATE_WARNING_SECONDS ? 'warning' : 'live' });
  }
  return notes;
}

const TONE_RANK = { danger: 0, warning: 1, live: 2 } as const;

/**
 * The trip's most serious note for its results card, naming the line: a problem anywhere, else
 * the first leg's live times. Null when there's nothing live to say.
 */
export function itineraryNote(itinerary: Itinerary): TripLegNote | null {
  const legs = itinerary.steps.filter((step): step is TransitStep => step.kind === 'transit');
  const found = legs.flatMap((step, index) => legNotes(step).map((note) => ({ note, step, index })));
  const [worst] = found.sort((a, b) => TONE_RANK[a.note.tone] - TONE_RANK[b.note.tone] || a.index - b.index);
  if (!worst || (worst.note.tone === 'live' && worst.index > 0)) return null;
  const line = lineInText(worst.step);
  const { note, step } = worst;
  const delay = step.live?.delaySeconds ?? 0;
  const text = {
    cancelled: `${line} is cancelled`,
    'skips-stop': `${line} is skipping your stop`,
    'skips-between': `${line} ${note.text.charAt(0).toLowerCase()}${note.text.slice(1)}`,
    late: `${line} running ${minutesText(delay)} late`,
    live: Math.abs(delay) < ON_TIME_SECONDS ? `${line} on time` : `${line} ${minutesText(delay)} early`,
  }[note.kind];
  return { ...note, text };
}
