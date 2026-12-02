import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { MapControlButton } from '../src/components/MapControlButton';
import { PlannedTripDetailView } from '../src/components/PlannedTripDetailView';
import { tripAlternateLines } from '../src/data/tripAlternates';
import { firstToArrive, legDepartureOptions, quickDepartureOptions, rideLineKey } from '../src/data/tripDepartures';
import type { Itinerary, LatLng, TransitStep } from '../src/data/tripPlanning';
import { AppSettingsProvider } from '../src/theme/AppSettings';

jest.mock('../src/lib/firebase', () => ({ auth: { currentUser: null }, callable: () => () => Promise.resolve({ data: { vehicles: [] } }) }));

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const start: LatLng = { lat: 40.75, lng: -73.99 };
const end: LatLng = { lat: 40.79, lng: -73.99 };
const aside: LatLng = { lat: 40.77, lng: -73.98 };

function line(name: string, departures: [number, number][], path: LatLng[], stops: [string, LatLng][]): TransitStep {
  const [departs, arrives] = departures[0]!;
  return {
    kind: 'transit', mode: 'subway', agency: { name: 'MTA New York City Transit' }, line: { name, shortName: name, color: '#FCCC0A' },
    from: { name: 'Board', location: start, time: at(departs) }, to: { name: 'Alight', location: end, time: at(arrives) },
    stopCount: stops.length + 1, durationSeconds: (arrives - departs) * 60, path,
    stops: stops.map(([stop, location]) => ({ name: stop, location, time: at((departs + arrives) / 2) })),
    departures: departures.map(([d, a]) => ({ departs: at(d), arrives: at(a) })),
  };
}
// The local leaves first; the express leaves later and is there sooner.
const local = line('R', [[10, 40], [30, 60], [50, 80], [70, 100]], [start, aside, end], [['Only the R', aside]]);
const express = line('W', [[20, 35], [60, 75]], [start, end], []);
const walk: Itinerary['steps'][number] = { kind: 'walk', durationSeconds: 300, distanceMeters: 400, toName: 'Board', path: [] };
const itinerary: Itinerary = { id: 'both', departureTime: at(5), arrivalTime: at(40), durationSeconds: 35 * 60, transfers: 0, steps: [walk, { ...local, alternatives: [express] }] };

describe('lines that go the same way', () => {
  const options = legDepartureOptions(itinerary, new Map(), now)[0]!;

  it('are one list of departures, knowing which gets there first', () => {
    expect(options.map((option) => option.departs)).toEqual([10, 20, 30, 50, 60, 70].map(at));
    expect(firstToArrive(options)?.departs).toBe(at(20));
    // Nothing to say when the next to leave is also first there.
    expect(firstToArrive(options.slice(1))).toBeUndefined();
  });

  it('always offer the one that gets there first and the one taken, in order', () => {
    expect(quickDepartureOptions(options, 2).map((option) => option.departs)).toEqual([at(10), at(20)]);
    // First there well after the first few: the last of those gives way to it.
    const slow = options.map((option) => ({ ...option, selected: option.departs === at(10), arrives: option.departs === at(60) ? at(39) : option.departs === at(20) ? at(45) : option.arrives }));
    expect(quickDepartureOptions(slow, 3).map((option) => option.departs)).toEqual([10, 20, 60].map(at));
  });

  it('draw the other line where it runs, with only its own stops', () => {
    const [other] = tripAlternateLines({ ...itinerary, steps: [walk, { ...express, alternatives: [local] }] });
    expect(other).toMatchObject({ legIndex: 0, lineKey: rideLineKey(local), shortName: 'R', badgeAt: aside });
    expect(other!.stops.map((stop) => stop.point)).toEqual([aside]);
    // One already ridden shows nothing, and neither does a line that runs together with it.
    expect(tripAlternateLines(itinerary, 1)).toEqual([]);
    expect(tripAlternateLines({ ...itinerary, steps: [{ ...local, alternatives: [{ ...express, path: local.path }] }] })[0]!.badgeAt).toBeUndefined();
  });

  it('take whichever line is picked in Trip Details', async () => {
    render(
      <SafeAreaProvider initialMetrics={{ frame: { height: 844, width: 390, x: 0, y: 0 }, insets: { bottom: 34, left: 0, right: 0, top: 47 } }}>
        <AppSettingsProvider initialReducedMotion={true}>
          <PlannedTripDetailView destination="Alight" isActive={false} isFavorite={false} itinerary={itinerary} onBack={jest.fn()} onEnd={jest.fn()} onStart={jest.fn()} onToggleFavorite={jest.fn()} origin="Home" />
        </AppSettingsProvider>
      </SafeAreaProvider>,
    );
    await act(async () => undefined);
    expect(screen.getAllByLabelText(/^R.*depart/).length).toBeGreaterThan(0);
    fireEvent.press(screen.getByLabelText(/^W.* arrives first/));
    await act(async () => undefined);
    expect(screen.getAllByLabelText(/^W.*depart/).some((chip) => chip.props.accessibilityState?.selected)).toBe(true);
    const busy = () => screen.getByLabelText('Refresh trip times').props.accessibilityState.busy;
    fireEvent.press(screen.getByLabelText('Refresh trip times'));
    expect(busy()).toBe(true);
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(busy()).toBe(false);
  });
});

it('a refresh button says when it is working', async () => {
  render(<AppSettingsProvider><MapControlButton accessibilityLabel="Refresh" busy={true} icon="refresh" onPress={jest.fn()} /></AppSettingsProvider>);
  await act(async () => undefined);
  expect(screen.getByLabelText('Refresh').props.accessibilityState.busy).toBe(true);
});
