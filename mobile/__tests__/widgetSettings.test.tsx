import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import { WidgetSettings } from '../src/components/WidgetSettings';
import type { SavedRoute } from '../src/data/savedRoutes';
import { AppSettingsProvider } from '../src/theme/AppSettings';
import { loadWidgetConfig, resetWidgetStoreForTests } from '../src/widgets/widgetStore';

const mockUser = { uid: 'rider-1' };
const mockRoute = (overrides: Partial<SavedRoute>): SavedRoute => ({
  id: 'qn:Q44', agencyId: 'qn', routeId: 'Q44', agencyName: 'MTA Bus', routeName: 'Q44', shortName: 'Q44', color: '0039A6',
  favorite: true, alerts: 'off',
  direction1: { stopId: 'S1', name: 'Main St / Roosevelt Av', headsign: 'Bronx Zoo' },
  direction0: { stopId: 'S0', name: 'Main St / 39 Av', headsign: 'Jamaica' },
  ...overrides,
});
const mockRoutes = [
  mockRoute({}),
  mockRoute({ id: 'subway:7', agencyId: 'subway', routeId: '7', agencyName: 'MTA Subway', shortName: '7', color: 'B933AD', direction1: { stopId: '701N', name: 'Flushing–Main St', headsign: '34 St–Hudson Yds' }, direction0: null }),
];

jest.mock('../src/auth/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('../src/data/savedRoutes', () => ({
  ...jest.requireActual('../src/data/savedRoutes'),
  subscribeToSavedRoutes: (_uid: string, onChange: (routes: unknown[]) => void) => { onChange(mockRoutes); return () => undefined; },
}));

beforeEach(async () => {
  await AsyncStorage.clear();
  resetWidgetStoreForTests();
});

const view = (feedback = jest.fn()) => render(<AppSettingsProvider><WidgetSettings onFeedback={feedback} /></AppSettingsProvider>);

it('starts with the starred lines, and lets the rider reorder, remove and add rows', async () => {
  const feedback = jest.fn();
  const screen = view(feedback);
  await waitFor(() => expect(screen.getByTestId('widget-row-1')).toBeTruthy());
  expect(screen.getByTestId('widget-row-0')).toHaveTextContent(/Main St \/ Roosevelt Av/);
  expect(screen.getByTestId('widget-row-1')).toHaveTextContent(/Flushing–Main St/);

  fireEvent.press(screen.getByTestId('widget-row-1-up'));
  await waitFor(() => expect(screen.getByTestId('widget-row-0')).toHaveTextContent(/Flushing–Main St/));
  expect(feedback).toHaveBeenLastCalledWith('7 moved up');
  expect((await loadWidgetConfig()).rows?.map((row) => row.badge)).toEqual(['7', 'Q44']);

  fireEvent.press(screen.getByTestId('widget-add-row'));
  fireEvent.press(screen.getByTestId('widget-add-qn:Q44:0:S0'));
  await waitFor(() => expect(screen.getByTestId('widget-row-2')).toHaveTextContent(/to Jamaica/));
  expect(screen.queryByTestId('widget-add-row')).toBeNull();

  fireEvent.press(screen.getByTestId('widget-row-0-remove'));
  await waitFor(() => expect(screen.queryByTestId('widget-row-2')).toBeNull());

  fireEvent.press(screen.getByTestId('widget-use-starred'));
  await waitFor(() => expect(screen.getByTestId('widget-row-0')).toHaveTextContent(/Main St \/ Roosevelt Av/));
  expect((await loadWidgetConfig()).rows).toBeNull();
});

it('sets how many times each wide row shows', async () => {
  const screen = view();
  await waitFor(() => expect(screen.getByTestId('widget-times-3-times')).toBeTruthy());
  fireEvent.press(screen.getByTestId('widget-times-3-times'));
  await waitFor(async () => expect((await loadWidgetConfig()).times).toBe(3));
});
