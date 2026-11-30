import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { TripVehicleSheet } from '../src/components/TripVehicleSheet';
import { legLineKey } from '../src/hooks/useTripVehicles';
import type { Itinerary } from '../src/data/tripPlanning';
import { AppSettingsProvider } from '../src/theme/AppSettings';

jest.mock('../src/lib/firebase', () => ({ callable: () => () => Promise.reject(new Error('offline')) }));

const point = { lat: 40.75, lng: -73.99 };
const liveRoute = { agencyId: 'subway', routeId: '7', boardStopId: '725N', alightStopId: '701N', directionId: 0 as const };
const itinerary = { id: 'trip', steps: [{ kind: 'transit', mode: 'subway', agency: { name: 'MTA' }, line: { name: '7', shortName: '7', color: '#B933AD' }, headsign: 'Flushing-Main St', from: { name: 'Times Sq', location: point, time: '2026-11-29T15:00:00Z' }, to: { name: 'Main St', location: point, time: '2026-11-29T15:40:00Z' }, stopCount: 18, durationSeconds: 2400, path: [point], liveRoute }] } as unknown as Itinerary;
const vehicle = { tripId: 'run-1', lineKey: legLineKey(liveRoute), color: '#B933AD', mode: 'subway', point, coordinates: point, label: '7', minutes: 3, stopId: '725N', ageSeconds: 5 } as never;

const view = (shown: never | null) => render(
  <SafeAreaProvider initialMetrics={{ frame: { height: 844, width: 390, x: 0, y: 0 }, insets: { bottom: 34, left: 0, right: 0, top: 47 } }}>
    <AppSettingsProvider initialReducedMotion={true}><TripVehicleSheet itinerary={itinerary} onClose={() => undefined} vehicle={shown} /></AppSettingsProvider>
  </SafeAreaProvider>,
);

it('opens for a tapped vehicle of one of the trip\'s rides, and not otherwise', () => {
  expect(view(null).queryByText(/Flushing-Main St/)).toBeNull();
  expect(view({ ...(vehicle as object), lineKey: 'another' } as never).queryByText(/Flushing-Main St/)).toBeNull();
  expect(view(vehicle).getByText(/Flushing-Main St/)).toBeTruthy();
});
