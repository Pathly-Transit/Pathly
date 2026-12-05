import { useAppTestHooks, cardIdFor, PJ_CARD, pickPlace, renderHome, resultsOption, grantLocation, backgroundOf, renderDark } from './support/appHarness';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { signOut } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import * as Location from 'expo-location';
import { StyleSheet } from 'react-native';
import { SHEET_LOWER_DROP } from '../src/components/mapSheetLayout';
import { SERVICE_AREA_FALLBACK } from '../src/data/serviceArea';
import { TransitLiveProvider } from '../src/data/TransitLiveContext';
import { routeById } from '../src/data/transit';
import { darkColors, lightColors } from '../src/theme/colors';

describe('App: appearance, profile, live data and the home map', () => {
  useAppTestHooks();

  it('switches appearance from Settings and remembers the choice for the session', async () => {
    const screen = await renderHome();
    expect(backgroundOf(screen.getByTestId('transit-sheet'))).toBe(lightColors.surface);

    fireEvent.press(screen.getByTestId('profile-trigger'));
    fireEvent.press(screen.getByTestId('settings-row-appearance'));
    expect(screen.getByTestId('appearance-light').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('appearance-dark'));
    expect(screen.getByTestId('appearance-dark').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('settings-back'));
    fireEvent.press(screen.getByTestId('settings-row-appearance'));
    expect(screen.getByTestId('appearance-dark').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('settings-back'));
    fireEvent.press(screen.getByTestId('profile-back'));

    expect(backgroundOf(screen.getByTestId('transit-sheet'))).toBe(darkColors.surface);
  });

  it('renders home surfaces dark while subway cards keep their official colors', async () => {
    const screen = await renderDark();
    expect(backgroundOf(screen.getByTestId('transit-sheet'))).toBe(darkColors.surface);
    // Only reachable once the mocked dynamic discovery resolves (jest.setup.js's
    // findNearbyTransit mock), under its synthesized id.
    expect(backgroundOf(await screen.findByTestId(`route-card-${cardIdFor(routeById.e)}`))).toBe(routeById.e.color);
    fireEvent.press(screen.getByTestId('tab-favorites'));
    expect(backgroundOf(screen.getByTestId('favorites-route-content'))).toBeUndefined();
  });

  it('renders results and the time picker dark', async () => {
    const screen = await renderDark();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    expect(backgroundOf(screen.getByTestId('route-results-view'))).toBe(darkColors.canvas);
    fireEvent.press(screen.getByTestId('leave-time-control'));
    expect(backgroundOf(screen.getByTestId('leave-time-sheet'))).toBe(darkColors.surface);
  });

  it('renders route detail, trip detail, and settings dark', async () => {
    grantLocation();
    const screen = await renderDark();
    // Both maps draw the dark base map (which still hides places), not a bright one.
    const isDarkMap = (map: { props: { mapStyle?: { layers: { id: string; 'source-layer'?: string; paint?: Record<string, unknown> }[] } } }) => {
      const layers = map.props.mapStyle?.layers ?? [];
      expect(layers.find((layer) => layer.id === 'background')?.paint?.['background-color']).toBe('#16171A');
      expect(layers.filter((layer) => layer['source-layer'] === 'poi').every((layer) => layer.id.startsWith('station-'))).toBe(true);
    };
    isDarkMap(await screen.findByTestId('home-map', { includeHiddenElements: true }));
    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
    expect(backgroundOf(screen.getByTestId('route-detail-content'))).toBe(darkColors.surface);
    isDarkMap(await screen.findByTestId('route-map', { includeHiddenElements: true }));
    fireEvent.press(screen.getByTestId('route-back'));

    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    fireEvent.press((await screen.findAllByTestId(/^search-result-view-/))[0]!);
    expect(backgroundOf(screen.getByTestId('search-trip-content'))).toBe(darkColors.surfaceMuted);
    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(screen.getByTestId('results-back'));
    fireEvent.press(screen.getByLabelText('Back from search'));

    fireEvent.press(screen.getByTestId('profile-trigger'));
    expect(backgroundOf(screen.getByTestId('profile-view'))).toBe(darkColors.background);
    fireEvent.press(screen.getByTestId('settings-row-accessibility'));
    expect(backgroundOf(screen.getByTestId('settings-accessibility'))).toBe(darkColors.background);
  });

  it('draws route and trip overlays on the illustrated map', async () => {
    const hidden = { includeHiddenElements: true };
    const screen = await renderHome();
    // Routes with real, complete station geometry (Port Jefferson Branch, E, 7) render the
    // real map once it's fetched from the (mocked) backend; every other route still uses the
    // illustrated overlay immediately.
    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
    expect(await screen.findByTestId('route-map', hidden)).toBeTruthy();
    // Stop dots show once they're zoomed apart.
    const restAt = (zoom: number) => fireEvent(screen.getByTestId('route-map', hidden), 'cameraIdle', { center: { latitude: 40.8, longitude: -73.4 }, zoom, bearing: 0, pitch: 0, userInteraction: false });
    const zoomIn = () => restAt(19);
    restAt(8);
    expect(screen.queryAllByTestId(/^route-stop-/, hidden).length).toBeLessThanOrEqual(1);
    zoomIn();
    await waitFor(() => expect(screen.getAllByTestId(/^route-stop-/, hidden)).toHaveLength(22));
    fireEvent.press(screen.getByTestId('route-back'));

    // Only reachable once the mocked dynamic discovery resolves (jest.setup.js's
    // findNearbyTransit mock), under its synthesized id.
    fireEvent.press(await screen.findByTestId(`route-card-${cardIdFor(routeById.e)}-primary`));
    expect(await screen.findByTestId('route-map', hidden)).toBeTruthy();
    await waitFor(() => {
      zoomIn();
      expect(screen.getAllByTestId(/^route-stop-/, hidden)).toHaveLength(32);
    });
  });

  it('opens every profile category and each page does something real', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('profile-trigger'));

    for (const id of ['account', 'appearance', 'notifications', 'travel', 'accessibility', 'places', 'maps', 'privacy', 'faq', 'contact', 'feedback', 'donate', 'about']) {
      expect(screen.getByTestId(`settings-row-${id}`)).toBeTruthy();
    }

    fireEvent.press(screen.getByTestId('settings-row-account'));
    fireEvent.press(screen.getByTestId('account-display-name'));
    expect(screen.getByTestId('account-name-input').props.value).toBe('Pathly Rider');
    expect(screen.queryByText(/coming soon/)).toBeNull();
    expect(screen.queryByTestId('account-phone')).toBeNull();
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-notifications'));
    fireEvent(screen.getByTestId('toggle-notifications'), 'valueChange', false);
    expect(await screen.findByText('Notification preferences saved')).toBeTruthy();
    expect(screen.getByTestId('notifications-not-sent')).toBeTruthy();
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-accessibility'));
    fireEvent.press(screen.getByTestId('text-size-large'));
    expect(screen.getByTestId('text-size-large').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('text-size-default'));
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-privacy'));
    await waitFor(() => expect(screen.getByTestId('privacy-location')).toHaveTextContent(/Not allowed/));
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-travel'));
    fireEvent.press(screen.getByTestId('travel-mode-rail'));
    expect(screen.getByTestId('travel-mode-rail').props.accessibilityState).toEqual({ checked: false });
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-places'));
    // Adding a place searches for it, and cancelling comes back to Saved places.
    fireEvent.press(screen.getByTestId('add-saved-place'));
    expect(screen.getByTestId('search-input').props.placeholder).toBe('Search for a place to save');
    fireEvent.press(screen.getByLabelText('Back from search'));
    expect(screen.getByTestId('settings-places')).toBeTruthy();
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('settings-row-about'));
    expect(screen.getByText('Version 0.1.0')).toBeTruthy();
    fireEvent.press(screen.getByTestId('settings-back'));

    // FAQ opens the help page with the answers showing.
    fireEvent.press(screen.getByTestId('settings-row-faq'));
    expect(screen.getByTestId('faq-content')).toBeTruthy();
    fireEvent.press(screen.getByTestId('settings-back'));

    fireEvent.press(screen.getByTestId('sign-out'));
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts new trip searches from the travel preferences', async () => {
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
    (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
    (Location.getCurrentPositionAsync as jest.Mock).mockResolvedValue({ coords: { latitude: 40.9126, longitude: -73.1234 } });
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('profile-trigger'));
    fireEvent.press(screen.getByTestId('settings-row-travel'));
    fireEvent.press(screen.getByTestId('travel-mode-ferry'));
    fireEvent(screen.getByTestId('toggle-fewer-transfers'), 'valueChange', true);
    // Walking slid down to 10 min, which also asks for less walking.
    for (let step = 0; step < 4; step += 1) fireEvent(screen.getByTestId('walking-slider'), 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
    fireEvent.press(screen.getByTestId('settings-back'));
    fireEvent.press(screen.getByTestId('profile-back'));

    const planTripMock = (httpsCallable as jest.Mock)({}, 'planTrip') as jest.Mock;
    planTripMock.mockClear();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, 'times', 'times-square');

    await waitFor(() => expect(planTripMock).toHaveBeenCalled());
    // Ferry is off and fewer transfers wins over less walking (Google takes one routing preference).
    expect(planTripMock.mock.calls.at(-1)?.[0]).toMatchObject({ preference: 'transfers', modes: ['subway', 'bus', 'rail'] });
    expect(planTripMock.mock.calls.at(-1)?.[0].lessWalking).toBeUndefined();
    expect(resultsOption(screen, 'preference-transfers').props.accessibilityState).toMatchObject({ selected: true });
  });

  it("batches each agency's cards into one request, without waiting on another agency", async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const live = callableNamed('getRouteLiveStatus');
    const batch = callableNamed('getRoutesLiveStatus');
    const nearest = callableNamed('getNearestRouteStop');
    batch.mockClear();
    const liveDefault = live.getMockImplementation();
    nearest.mockClear();
    // New backend: the nearest stop comes back in the same call. The E's request never settles.
    live.mockImplementation((request: { routeId: string; agencyId: string }) => (
      request.routeId === 'E'
        ? new Promise(() => undefined)
        : Promise.resolve({
          data: {
            routeId: request.routeId,
            routeName: 'Mock Route',
            vehicles: [],
            stopPredictions: { towardDirection1: [{ minutes: 4, live: true, peakOffpeak: null }], towardDirection0: [{ minutes: 18, live: false, peakOffpeak: null }] },
            nearestStop: { distanceMeters: 100, direction1: { stopId: '14', name: 'Stony Brook' }, direction0: { stopId: '14', name: 'Stony Brook' } },
          },
        })
    ));
    try {
      const screen = await renderHome();
      const pj = await screen.findByTestId(`route-card-${PJ_CARD}-primary`);
      await waitFor(() => expect(within(pj).getAllByText('minutes').length).toBeGreaterThan(0));
      expect(live).toHaveBeenCalledWith(expect.objectContaining({ routeId: '10', lat: expect.any(Number), lon: expect.any(Number) }));
      // No separate nearest-stop round trip once the backend returns it.
      expect(nearest).not.toHaveBeenCalled();
      // One batch per agency, never mixing agencies: the subway batch is still stuck on the E,
      // yet the LIRR card above already filled in.
      const batches = batch.mock.calls.map(([request]) => (request as { routes: { agencyId: string }[] }).routes);
      expect(batches.length).toBeGreaterThan(0);
      for (const routes of batches) expect(new Set(routes.map((route) => route.agencyId)).size).toBe(1);
      expect(batches.some((routes) => routes.some((route) => route.agencyId === 'subway'))).toBe(true);
    } finally {
      live.mockImplementation(liveDefault);
    }
  });

  it('falls back to one request per route when the deployed backend cannot batch', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const batch = callableNamed('getRoutesLiveStatus');
    const batchDefault = batch.getMockImplementation();
    batch.mockImplementation(() => Promise.reject(Object.assign(new Error('not found'), { code: 'functions/not-found' })));
    try {
      const screen = await renderHome();
      const pj = await screen.findByTestId(`route-card-${PJ_CARD}-primary`);
      await waitFor(() => expect(within(pj).getAllByText('minutes').length).toBeGreaterThan(0));
    } finally {
      batch.mockImplementation(batchDefault);
    }
  });

  it('shows placeholder cards on a first launch until the nearby search answers', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const nearby = callableNamed('findNearbyTransit');
    const nearbyDefault = nearby.getMockImplementation()!;
    // Nothing saved on the device (earlier tests leave a nearby list there), and the search (not
    // the warm-up) waits until released.
    await AsyncStorage.removeItem('pathly.nearby.v1');
    const held: (() => void)[] = [];
    let released = false;
    const answer = () => {
      released = true;
      held.splice(0).forEach((release) => release());
    };
    nearby.mockImplementation((data?: { warmup?: boolean }) => {
      if (data?.warmup) return Promise.resolve({ data: { warmed: true } });
      if (released) return nearbyDefault();
      return new Promise((resolve) => {
        held.push(() => resolve(nearbyDefault()));
      });
    });
    try {
      const screen = await renderHome();
      expect(await screen.findByLabelText('Loading nearby transit')).toBeTruthy();
      expect(screen.getAllByTestId('nearby-placeholder-card', { includeHiddenElements: true })).toHaveLength(3);
      expect(screen.queryByTestId('nearby-routes-empty')).toBeNull();

      // The search goes out after its debounce; placeholders stay until it answers.
      await waitFor(() => expect(nearby.mock.calls.some(([data]) => !data?.warmup)).toBe(true));
      expect(screen.getAllByTestId('nearby-placeholder-card', { includeHiddenElements: true })).toHaveLength(3);
      await act(async () => answer());
      expect(await screen.findByTestId(`route-card-${PJ_CARD}-primary`)).toBeTruthy();
      expect(screen.queryByTestId('nearby-routes-loading', { includeHiddenElements: true })).toBeNull();
    } finally {
      nearby.mockImplementation(nearbyDefault);
    }
  });

  it('shows placeholder departure tiles on a route page until its live times load', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const single = callableNamed('getRouteLiveStatus');
    const singleDefault = single.getMockImplementation()!;
    single.mockImplementation(() => new Promise(() => undefined));
    try {
      const screen = await renderHome();
      fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
      const tiles = await screen.findByTestId('route-predictions-loading');
      expect(tiles.props.accessibilityLabel).toMatch(/^Loading the next arrival for /);
      expect(screen.getAllByTestId('route-prediction-placeholder', { includeHiddenElements: true })).toHaveLength(4);
      expect(screen.queryByTestId('route-predictions-empty')).toBeNull();
    } finally {
      single.mockImplementation(singleDefault);
    }
  });

  it('opens on the last nearby list and live times saved on the device while fresh data loads', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const pj = routeById.ronkonkoma;
    const source = pj.liveSource!;
    await AsyncStorage.setItem('pathly.nearby.v1', JSON.stringify({
      savedAt: Date.now() - 60_000,
      value: [{
        agencyId: source.agencyId, agencyDisplayName: pj.agency, routeId: source.routeId, routeName: pj.routeName, shortName: pj.shortName, color: pj.color, distanceMeters: 500,
        direction1: { stopId: source.direction1StopId, name: pj.directions[0].stopName, headsign: pj.directions[0].direction },
        direction0: { stopId: source.direction0StopId, name: pj.directions[1].stopName, headsign: pj.directions[1].direction },
      }],
    }));
    await AsyncStorage.setItem('pathly.live.v1', JSON.stringify({
      savedAt: Date.now() - 60_000,
      value: {
        [PJ_CARD]: {
          data: { routeId: '10', fetchedAt: Date.now() - 60_000, predictions: { towardDirection1: [{ minutes: 9, live: true, peakOffpeak: null }], towardDirection0: [] }, vehicles: [], nearestStop: null },
          nearestStop: null,
        },
      },
    }));
    // The backend is slow: neither the nearby search nor live status answers during this test.
    const nearby = callableNamed('findNearbyTransit');
    const batch = callableNamed('getRoutesLiveStatus');
    const nearbyDefault = nearby.getMockImplementation();
    const batchDefault = batch.getMockImplementation();
    nearby.mockImplementation(() => new Promise(() => undefined));
    batch.mockImplementation(() => new Promise(() => undefined));
    try {
      const screen = await renderHome();
      // The saved card shows at once, with its saved time aged by a minute, and updates quietly
      // (no spinner pushing the cards down).
      const card = await screen.findByTestId(`route-card-${PJ_CARD}-primary`);
      expect(screen.queryByTestId('nearby-refreshing')).toBeNull();
      await waitFor(() => expect(within(card).getByText('8')).toBeTruthy());
    } finally {
      nearby.mockImplementation(nearbyDefault);
      batch.mockImplementation(batchDefault);
    }
  });

  it('labels directions by destination only and titles cards with the route short name', async () => {
    const hidden = { includeHiddenElements: true };
    const screen = await renderHome();
    const cardId = cardIdFor(routeById['51']);
    await screen.findByTestId(`route-card-${cardId}-primary`);
    await waitFor(() => expect(screen.getAllByText('minutes', hidden).length).toBeGreaterThan(0));

    for (const title of screen.getAllByTestId(`transit-${cardId}-title`, hidden)) expect(title.props.children).toBe('51');
    expect(screen.queryAllByText(/^(Westbound|Eastbound|Northbound|Southbound) to |^Toward /, hidden)).toHaveLength(0);

    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
    expect(screen.getByTestId('route-detail-destination').props.children).toBe('Penn Station');
    expect(screen.getAllByLabelText(/^Show .* predictions$/).map((dot) => dot.props.accessibilityLabel)).toEqual(['Show Penn Station predictions', 'Show Port Jefferson predictions']);
    expect(screen.queryAllByText(/^(Westbound|Eastbound) to |^Toward /, hidden)).toHaveLength(0);
    expect(screen.queryByTestId('route-fare')).toBeNull();

    // The subway used to show a flat-fare row; no route detail has one now.
    fireEvent.press(screen.getByTestId('route-back'));
    fireEvent.press(await screen.findByTestId(`route-card-${cardIdFor(routeById.e)}-primary`));
    await screen.findAllByLabelText(/minutes?, (live GPS prediction|scheduled time)$/);
    expect(screen.queryByTestId('route-fare')).toBeNull();
  });

  it('searches Nearby around the map center after the rider pans the home map', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    const nearby = callableNamed('findNearbyTransit');
    const screen = await renderHome();
    await screen.findByTestId(`route-card-${PJ_CARD}`);
    expect(screen.queryByTestId('search-center')).toBeNull();

    const map = screen.getByTestId('home-map', { includeHiddenElements: true });
    const nearbyBusy = () => screen.getByTestId('nearby-routes').props.accessibilityState?.busy;
    expect(nearbyBusy()).toBe(false);
    fireEvent(map, 'userGesture');
    fireEvent(map, 'cameraIdle', { center: { latitude: 40.7685, longitude: -73.5251 }, zoom: 13, bearing: 0, pitch: 0, userInteraction: true });
    // The old area's cards fade at once (still tappable, nothing moves) until the new area answers.
    expect(nearbyBusy()).toBe(true);
    await waitFor(() => expect(nearbyBusy()).toBe(false), { timeout: 2000 });
    // A solid purple dot the size of the GPS dot, not a faint ring.
    const centerStyle = StyleSheet.flatten(screen.getByTestId('search-center').props.style);
    expect(centerStyle).toEqual(expect.objectContaining({ backgroundColor: lightColors.searchCenter }));
    expect(centerStyle.width).toBe(centerStyle.height);
    await waitFor(() => expect(nearby).toHaveBeenLastCalledWith({ lat: 40.7685, lon: -73.5251 }));
    // Each card's stop and departures are for the stop nearest the dot, not the rider.
    await waitFor(() => expect(callableNamed('getRouteLiveStatus')).toHaveBeenCalledWith(expect.objectContaining({ lat: 40.7685, lon: -73.5251 })));

    // A programmatic move (no rider drag) doesn't start a center search.
    nearby.mockClear();
    fireEvent(map, 'cameraIdle', { center: { latitude: 40.9, longitude: -73.1 }, zoom: 13, bearing: 0, pitch: 0, userInteraction: false });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    expect(nearby).not.toHaveBeenCalledWith({ lat: 40.9, lon: -73.1 });

    // The location button returns Nearby (and its cards' stops) to the rider and hides the dot.
    callableNamed('getRouteLiveStatus').mockClear();
    fireEvent.press(await screen.findByLabelText('Center on current location'));
    expect(screen.queryByTestId('search-center')).toBeNull();
    // Location is denied in tests, so the rider's location is the Stony Brook fallback.
    await waitFor(() => expect(nearby).toHaveBeenLastCalledWith({ lat: SERVICE_AREA_FALLBACK.latitude, lon: SERVICE_AREA_FALLBACK.longitude }));
    await waitFor(() => expect(callableNamed('getRouteLiveStatus')).toHaveBeenCalledWith(expect.objectContaining({ lat: SERVICE_AREA_FALLBACK.latitude, lon: SERVICE_AREA_FALLBACK.longitude })));
  });

  it('hides places\' labels (not stations\') and grays highways on the home and route maps', async () => {
    const hidesPlaces = (map: { props: { mapStyle: { layers: { id: string; 'source-layer'?: string; paint?: Record<string, unknown> }[] } } }) => {
      const { layers } = map.props.mapStyle;
      expect(layers.filter((layer) => layer['source-layer'] === 'poi').map((layer) => layer.id)).toEqual(['station-bus-icon', 'station-icon']);
      expect(layers.find((layer) => layer.id === 'road-road-motorway')?.paint?.['line-color']).toBe('#DADCE0');
    };
    const screen = await renderHome();
    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
    hidesPlaces(await screen.findByTestId('route-map', { includeHiddenElements: true }));
    fireEvent.press(screen.getByTestId('route-back'));
    hidesPlaces(await screen.findByTestId('home-map', { includeHiddenElements: true }));
  });

  it('reopens the home map on the purple dot after visiting a route', async () => {
    const { mockEaseTo } = jest.requireMock('../src/map/MapCanvas') as { mockEaseTo: jest.Mock };
    const screen = await renderHome();
    await screen.findByTestId(`route-card-${PJ_CARD}`);
    const hicksville = { latitude: 40.7685, longitude: -73.5251 };
    const map = screen.getByTestId('home-map', { includeHiddenElements: true });
    fireEvent(map, 'userGesture');
    fireEvent(map, 'cameraIdle', { center: hicksville, zoom: 12.5, bearing: 0, pitch: 0, userInteraction: true });
    expect(screen.getByTestId('search-center')).toBeTruthy();

    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
    await screen.findByTestId('route-back');
    mockEaseTo.mockClear();
    fireEvent.press(screen.getByTestId('route-back'));

    // The rebuilt map opens where the rider left it, with the dot, and isn't pulled back to GPS.
    const reopened = await screen.findByTestId('home-map', { includeHiddenElements: true });
    expect(reopened.props.initialCamera).toEqual({ center: hicksville, zoom: 12.5 });
    expect(screen.getByTestId('search-center')).toBeTruthy();
    await act(async () => {});
    expect(mockEaseTo).not.toHaveBeenCalled();
  });

  it('keeps the home map where the rider panned it until the location button is pressed', async () => {
    const { mockEaseTo } = jest.requireMock('../src/map/MapCanvas') as { mockEaseTo: jest.Mock };
    let onPosition: ((position: { coords: { latitude: number; longitude: number } }) => void) | undefined;
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
    (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
    (Location.getCurrentPositionAsync as jest.Mock).mockResolvedValue({ coords: { latitude: 40.92, longitude: -73.13 } });
    (Location.watchPositionAsync as jest.Mock).mockImplementationOnce((_options, callback) => {
      onPosition = callback;
      return Promise.resolve({ remove: jest.fn() });
    });
    mockEaseTo.mockClear();

    const screen = await renderHome();
    await screen.findByTestId(`route-card-${PJ_CARD}`);
    // Hydration can settle after the first fix, so the map may mount already centered on it.
    const map = screen.getByTestId('home-map', { includeHiddenElements: true });
    expect(map.props.initialCamera.center).toEqual(expect.objectContaining({ latitude: 40.92, longitude: -73.13 }));
    fireEvent(map, 'userGesture');
    fireEvent(map, 'cameraIdle', { center: { latitude: 40.7685, longitude: -73.5251 }, zoom: 13, bearing: 0, pitch: 0, userInteraction: true });
    mockEaseTo.mockClear();

    // Routine GPS updates move only the rider's dot, not the map.
    await waitFor(() => expect(onPosition).toBeDefined());
    await act(async () => onPosition!({ coords: { latitude: 40.93, longitude: -73.12 } }));
    await act(async () => onPosition!({ coords: { latitude: 40.94, longitude: -73.11 } }));
    expect(mockEaseTo).not.toHaveBeenCalled();

    // The location button brings the map back to the rider.
    fireEvent.press(screen.getByLabelText('Center on current location'));
    await waitFor(() => expect(mockEaseTo).toHaveBeenCalledWith(expect.objectContaining({ center: expect.objectContaining({ latitude: 40.92, longitude: -73.13 }) })));
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
  });

  describe('live data for visible routes only', () => {
    const liveCall = () => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === 'getRouteLiveStatus');
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    // Distinct routes requested (the mocked backend predates in-call nearest stops, so each route's
    // fetch also re-requests for its nearest stop).
    const requestedRouteIds = () => [...new Set(liveCall().mock.calls.map(([request]) => (request as { routeId: string }).routeId))].sort();

    afterEach(() => {
      jest.useRealTimers();
    });

    it('polls only the active routes and fetches a newly active one right away', async () => {
      jest.useFakeTimers();
      // Ten extra live routes beside the built-in demo ones; only three are on screen.
      const extra = Array.from({ length: 10 }, (_, index) => ({
        ...routeById.ronkonkoma,
        id: `extra-${index}`,
        liveSource: { ...routeById.ronkonkoma.liveSource!, routeId: `X${index}` },
      }));
      const location = SERVICE_AREA_FALLBACK;
      liveCall().mockClear();
      const screen = render(<TransitLiveProvider activeRouteIds={['extra-0', 'extra-1', 'extra-2']} extraRoutes={extra} location={location}>{null}</TransitLiveProvider>);
      await act(async () => {});
      expect(requestedRouteIds()).toEqual(['X0', 'X1', 'X2']);

      // A fourth route comes into view: fetched now, without re-fetching the other three.
      liveCall().mockClear();
      screen.rerender(<TransitLiveProvider activeRouteIds={['extra-0', 'extra-1', 'extra-2', 'extra-3']} extraRoutes={extra} location={location}>{null}</TransitLiveProvider>);
      await act(async () => {});
      expect(requestedRouteIds()).toEqual(['X3']);

      // The poll refreshes exactly the four active routes.
      liveCall().mockClear();
      await act(async () => {
        jest.advanceTimersByTime(15_000);
      });
      expect(requestedRouteIds()).toEqual(['X0', 'X1', 'X2', 'X3']);
      screen.unmount();
    });

    it('follows the home cards on screen as the list scrolls, and only the open route behind a detail', async () => {
      jest.useFakeTimers();
      // A current backend (nearest stop resolved in the same call), so each route is one request.
      const original = liveCall().getMockImplementation();
      liveCall().mockImplementation((request: { routeId: string }) => Promise.resolve({
        data: { routeId: request.routeId, routeName: 'Mock Route', vehicles: [], nearestStop: null, stopPredictions: { towardDirection1: [{ minutes: 4, live: true, peakOffpeak: null }], towardDirection0: [] } },
      }));
      try {
        const screen = await renderHome();
        await screen.findByTestId(`route-card-${PJ_CARD}`);
        const slots = screen.getAllByTestId(/^card-slot-/).map((slot) => slot.props.testID.replace('card-slot-', '') as string);
        expect(slots.length).toBeGreaterThanOrEqual(6);
        const routeIdOf = (cardId: string) => cardId.split(':')[1]!;
        const layout = (testID: string, y: number, height: number) => fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y, width: 390, height } } });

        // A 600 pt window over the page, resting one card down it: cards start 350 pt below the
        // window's top and are 104 pt tall, so the first three are on screen.
        layout('nearby-route-list', 0, 600);
        layout('transit-sheet', 300 + SHEET_LOWER_DROP, 2000);
        layout('nearby-route-content', 50, 1500);
        layout('nearby-routes', 0, 1500);
        slots.forEach((cardId, index) => layout(`card-slot-${cardId}`, index * 104, 104));
        await act(async () => {
          jest.advanceTimersByTime(20_000);
        });
        liveCall().mockClear();
        await act(async () => {
          jest.advanceTimersByTime(15_000);
        });
        expect(requestedRouteIds()).toEqual(slots.slice(0, 3).map(routeIdOf).sort());

        // Scrolling down 300 pt brings cards 4–6 into view; they're fetched right away.
        liveCall().mockClear();
        fireEvent(screen.getByTestId('nearby-route-list'), 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 0, y: 300 + SHEET_LOWER_DROP } } });
        await act(async () => {
          jest.advanceTimersByTime(200);
        });
        expect(requestedRouteIds()).toEqual(slots.slice(3, 6).map(routeIdOf).sort());

        // Behind an open route detail, only that route is refreshed.
        fireEvent.press(screen.getByTestId(`route-card-${PJ_CARD}-primary`));
        await act(async () => {
          jest.advanceTimersByTime(1_000);
        });
        liveCall().mockClear();
        await act(async () => {
          jest.advanceTimersByTime(15_000);
        });
        expect(requestedRouteIds()).toEqual(['10']);
      } finally {
        liveCall().mockImplementation(original);
      }
    });
  });

  it('keeps a route detail open when a location update drops it from the nearby list', async () => {
    const callableNamed = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    let onPosition: ((position: { coords: { latitude: number; longitude: number } }) => void) | undefined;
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'granted' });
    (Location.getCurrentPositionAsync as jest.Mock).mockResolvedValueOnce({ coords: { latitude: 40.92, longitude: -73.13 } });
    (Location.watchPositionAsync as jest.Mock).mockImplementationOnce((_options, callback) => {
      onPosition = callback;
      return Promise.resolve({ remove: jest.fn() });
    });

    const screen = await renderHome();
    const cardId = cardIdFor(routeById['51']);
    fireEvent.press(await screen.findByTestId(`route-card-${cardId}-primary`));
    expect(screen.getByTestId(`route-detail-${cardId}`)).toBeTruthy();

    // The rider walks away: the next nearby search no longer includes this route.
    callableNamed('findNearbyTransit').mockImplementationOnce(() => Promise.resolve({ data: { routes: [] } }));
    await waitFor(() => expect(onPosition).toBeDefined());
    await act(async () => onPosition!({ coords: { latitude: 40.75, longitude: -73.99 } }));
    await waitFor(() => expect(callableNamed('findNearbyTransit')).toHaveBeenLastCalledWith({ lat: 40.75, lon: -73.99 }));
    await act(async () => {});

    expect(screen.getByTestId(`route-detail-${cardId}`)).toBeTruthy();
  });
});
