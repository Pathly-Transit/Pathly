// Shared setup for the App test files: the Places, fonts and warmup mocks, the hooks every file
// runs, and the helpers they use. Import it first in each file so its mocks are in place before App loads.
import { fireEvent, render, type RenderResult } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { httpsCallable } from 'firebase/functions';
import * as Location from 'expo-location';
import { StyleSheet } from 'react-native';
import mockSafeAreaContext from 'react-native-safe-area-context/jest/mock';
import App from '../../App';
import { autocompletePlaces, fetchPlaceDetails, getPlacesApiKey } from '../../src/data/placesSearch';
import { routeById, routes } from '../../src/data/transit';
import { type Itinerary } from '../../src/data/tripPlanning';
import realItineraryFixture from '../fixtures/itineraries-sbu-penn.json';

export const realItineraries = realItineraryFixture as unknown as Itinerary[];

export const mockUseFonts = jest.fn(() => [true] as [boolean]);

// Nothing is saved by default, so every live route is only reachable once the mocked
// dynamic-discovery call resolves (jest.setup.js's findNearbyTransit mock mirrors the demo
// catalog), under its synthesized "agencyId:routeId" card id — the same as production.
export function cardIdFor(route: (typeof routes)[number]): string {
  return !route.liveSource ? route.id : `${route.liveSource.agencyId}:${route.liveSource.routeId}`;
}
export const PJ_CARD = cardIdFor(routeById.ronkonkoma);

jest.mock('react-native-safe-area-context', () => mockSafeAreaContext);
jest.mock('@expo-google-fonts/nunito/useFonts', () => ({
  useFonts: () => mockUseFonts(),
}));

// Deterministic Google Places fixtures; no network in tests.
// Opening search also calls planTrip to warm it (backendWarmup.test.tsx); here that call would pass for a plan.
export const mockWarmTripSearch = jest.fn();
jest.mock('../../src/data/backendWarmup', () => ({
  ...jest.requireActual('../../src/data/backendWarmup'),
  warmBackend: () => undefined,
  warmTripSearch: () => mockWarmTripSearch(),
}));

jest.mock('../../src/data/placesSearch', () => {
  const places = {
    'terry-road-smithtown': { id: 'terry-road-smithtown', title: '123 Terry Rd', subtitle: 'Smithtown, NY, USA' },
    'stony-brook-university': { id: 'stony-brook-university', title: 'Stony Brook University', subtitle: 'Stony Brook, NY, USA' },
    'times-square': { id: 'times-square', title: 'Times Square', subtitle: 'Manhattan, NY, USA' },
  };
  const details = {
    'terry-road-smithtown': { ...places['terry-road-smithtown'], subtitle: '123 Terry Rd, Smithtown, NY 11787, USA', location: { latitude: 40.8562, longitude: -73.2005 } },
    'stony-brook-university': { id: 'stony-brook-university', title: 'Stony Brook University Main Campus', subtitle: '100 Nicolls Rd, Stony Brook, NY 11794, USA', location: { latitude: 40.9126, longitude: -73.1234 } },
    'times-square': { id: 'times-square', title: 'Times Square', subtitle: 'Times Sq, New York, NY 10036, USA', location: { latitude: 40.758, longitude: -73.9855 } },
  };
  return {
    ...jest.requireActual('../../src/data/placesSearch'),
    getPlacesApiKey: jest.fn(() => 'test-key'),
    autocompletePlaces: jest.fn(async ({ input }: { input: string }) => {
      const text = input.toLowerCase();
      if (text.includes('terry')) return [places['terry-road-smithtown']];
      if (text.includes('stony')) return [places['stony-brook-university']];
      if (text.includes('times')) return [places['times-square']];
      return [];
    }),
    fetchPlaceDetails: jest.fn(async ({ placeId }: { placeId: keyof typeof details }) => details[placeId]),
  };
});

export const mockAutocompletePlaces = autocompletePlaces as jest.MockedFunction<typeof autocompletePlaces>;
export const mockFetchPlaceDetails = fetchPlaceDetails as jest.MockedFunction<typeof fetchPlaceDetails>;
export const mockGetPlacesApiKey = getPlacesApiKey as jest.MockedFunction<typeof getPlacesApiKey>;

/** Types a query on the open search screen, waits for the suggestion, and opens Route Results. */
export async function pickPlace(screen: RenderResult, query: string, placeId: string) {
  fireEvent.changeText(screen.getByTestId('search-input'), query);
  fireEvent.press(await screen.findByTestId(`search-result-${placeId}`));
  await screen.findByTestId('route-results-view');
}

/** Renders the signed-in home screen after persisted-trip hydration has settled. */
export async function renderHome(): Promise<RenderResult> {
  const screen = render(<App />);
  await screen.findByTestId('search-trigger');
  return screen;
}

/** A Route Results mode or sort option, opening its popup (Modes or Filters) first if it isn't showing. */
export function resultsOption(screen: ReturnType<typeof render>, testID: string) {
  if (!screen.queryByTestId(testID)) fireEvent.press(screen.getByTestId(testID.startsWith('mode-') ? 'modes-control' : 'filter-control'));
  return screen.getByTestId(testID);
}

/** The hooks every App test file shares: a clean device store, Places mocks reset, and defaults restored after. */
export function useAppTestHooks() {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    // The app saves its last nearby list and live times on the device; start each test clean.
    await AsyncStorage.clear();
    mockAutocompletePlaces.mockClear();
    mockFetchPlaceDetails.mockClear();
    mockGetPlacesApiKey.mockReturnValue('test-key');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
    ((httpsCallable as jest.Mock)({}, 'planTrip') as jest.Mock).mockImplementation(() => Promise.resolve({ data: { itineraries: realItineraries.map((itinerary) => ({ ...itinerary })) } }));
    jest.restoreAllMocks();
    mockUseFonts.mockReturnValue([true]);
  });
}

// Real itineraries (Stony Brook University → Penn Station) from jest.setup.js's planTrip mock.
export const LIRR_TRIP = realItineraries[0]!;
export const BUS_TRIP = realItineraries[1]!;
export const planTripMock = () => (httpsCallable as jest.Mock)({}, 'planTrip') as jest.Mock;
export const textOf = (element: { props: { children?: unknown } }) => [element.props.children].flat(Infinity).join('');
export const grantLocation = () => {
  (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
  (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
  (Location.getCurrentPositionAsync as jest.Mock).mockResolvedValue({ coords: { latitude: 40.9126, longitude: -73.1234 } });
};

/** Opens Route Results to 123 Terry Rd from the rider's location and waits for the trips. */
export const openResults = async () => {
  grantLocation();
  const screen = await renderHome();
  fireEvent.press(screen.getByTestId('search-trigger'));
  await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
  await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`);
  return screen;
};

export type TestElement = ReturnType<ReturnType<typeof render>['getByTestId']>;
export const backgroundOf = (element: TestElement) => StyleSheet.flatten(element.props.style)?.backgroundColor;

export const renderDark = async () => {
  const screen = await renderHome();
  fireEvent.press(screen.getByTestId('profile-trigger'));
  fireEvent.press(screen.getByTestId('settings-row-appearance'));
  fireEvent.press(screen.getByTestId('appearance-dark'));
  fireEvent.press(screen.getByTestId('settings-back'));
  fireEvent.press(screen.getByTestId('profile-back'));
  return screen;
};
