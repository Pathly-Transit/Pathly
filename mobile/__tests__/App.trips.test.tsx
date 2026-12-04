import { useAppTestHooks, cardIdFor, mockAutocompletePlaces, pickPlace, renderHome, resultsOption, LIRR_TRIP, BUS_TRIP, planTripMock, textOf, grantLocation, openResults } from './support/appHarness';
import { fireEvent, waitFor, within } from '@testing-library/react-native';
import { signOut } from 'firebase/auth';
import { StyleSheet } from 'react-native';
import { routeById } from '../src/data/transit';
import { formatTripClock, type TransitStep } from '../src/data/tripPlanning';
import { placeFromName, saveLocation } from '../src/data/userData';

describe('App: favorites and trip details', () => {
  useAppTestHooks();

  it('plans a fresh trip from a saved-place map pin and returns to Home', async () => {
    grantLocation();
    await saveLocation('test-uid', {
      id: 'work-place',
      title: 'Work',
      subtitle: '123 Main St',
      location: { latitude: 40.75, longitude: -73.99 },
    }, 'Destination');
    // Name-only saved places remain useful in Favorites, but [0, 0] must never become a map pin.
    await saveLocation('test-uid', placeFromName('Future'), 'Destination');
    const screen = await renderHome();

    const marker = await screen.findByTestId('saved-place-marker-work-place', { includeHiddenElements: true });
    expect(marker.props.coordinate).toEqual({ latitude: 40.75, longitude: -73.99 });
    expect(screen.queryByTestId('saved-place-marker-name%3AFuture', { includeHiddenElements: true })).toBeNull();
    const calls = planTripMock().mock.calls.length;
    fireEvent.press(marker);
    // The marker opens the place's details first; Go plans the trip.
    expect(planTripMock().mock.calls.length).toBe(calls);
    fireEvent.press(await screen.findByTestId('saved-place-details-go-work-place'));

    expect(await screen.findByTestId('route-results-view')).toBeTruthy();
    await waitFor(() => expect(planTripMock().mock.calls.length).toBe(calls + 1));
    expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({
      destination: { label: 'Work', lat: 40.75, lng: -73.99 },
    }));
    fireEvent.press(screen.getByTestId('results-back'));
    expect(screen.getByTestId('search-trigger')).toBeTruthy();
  });

  it('saves favorite routes, and trip destinations as saved places, to the Favorites tab', async () => {
    grantLocation();
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('tab-favorites'));
    expect(screen.getByText('No favorites yet')).toBeTruthy();

    fireEvent.press(screen.getByTestId('tab-nearby'));
    // Only reachable once the mocked dynamic discovery resolves (jest.setup.js's
    // findNearbyTransit mock), under its synthesized id.
    const eCardId = cardIdFor(routeById.e);
    fireEvent.press(await screen.findByTestId(`route-card-${eCardId}-primary`));
    fireEvent.press(screen.getByTestId('route-favorite'));
    fireEvent.press(screen.getByTestId('route-back'));

    // A planned trip's star saves its destination, which stays saved whichever itinerary is open.
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    fireEvent.press(await screen.findByTestId(`search-result-view-${BUS_TRIP.id}`));
    fireEvent.press(screen.getByTestId('search-trip-favorite'));
    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    expect(screen.getByTestId('search-trip-favorite').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(screen.getByTestId('results-back'));
    fireEvent.press(screen.getByLabelText('Back from search'));

    fireEvent.press(screen.getByTestId('tab-favorites'));
    expect(within(screen.getByTestId('favorite-routes')).getByTestId(`route-card-${eCardId}`)).toBeTruthy();
    const places = screen.getByTestId('saved-locations');
    expect(within(places).getByTestId('saved-location-123 Terry Rd')).toBeTruthy();
    expect(within(places).getByText('Smithtown, NY 11787')).toBeTruthy();

    fireEvent.press(within(screen.getByTestId('favorite-routes')).getByTestId(`route-card-${eCardId}-primary`));
    expect(screen.getByTestId(`route-detail-${eCardId}`)).toBeTruthy();
    expect(screen.getByTestId('route-favorite').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('route-favorite'));
    fireEvent.press(screen.getByTestId('route-back'));
    expect(screen.queryByTestId('favorite-routes')).toBeNull();

    // A saved place opens Route Results for it; unsaving from a trip there removes it.
    fireEvent.press(screen.getByTestId('saved-location-123 Terry Rd'));
    expect(screen.getByLabelText('Trip destination, 123 Terry Rd')).toBeTruthy();
    fireEvent.press(await screen.findByTestId(`search-result-view-${BUS_TRIP.id}`));
    fireEvent.press(screen.getByTestId('search-trip-favorite'));
    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(screen.getByTestId('results-back'));
    expect(screen.getByTestId('tab-favorites').props.accessibilityState).toEqual({ selected: true });
    expect(screen.queryByTestId('saved-location-123 Terry Rd')).toBeNull();
    expect(screen.getByText('No favorites yet')).toBeTruthy();
  });

  it('shows a selected state on home and results location buttons', async () => {
    const screen = await renderHome();
    // The home locate button starts in a "finding your location" loading state (denied
    // permission in this test environment resolves it almost immediately).
    const homeLocation = await screen.findByLabelText('Center on current location');
    expect(homeLocation.props.accessibilityState).toEqual({ selected: false });
    fireEvent.press(homeLocation);
    // Pressing refreshes the location (briefly back to the "finding your location" label) before
    // settling again once the mocked permission lookup resolves.
    await waitFor(() => expect(screen.getByLabelText('Center on current location').props.accessibilityState).toEqual({ selected: true }));

    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    expect(screen.getByTestId('results-location').props.accessibilityState).toEqual({ selected: false });
    fireEvent.press(screen.getByTestId('results-location'));
    expect(screen.getByTestId('results-location').props.accessibilityState).toEqual({ selected: true });
  });

  it('edits a Route Results endpoint through the search page and keeps the other criteria', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    fireEvent.press(resultsOption(screen, 'preference-cheapest'));
    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-depart'));
    fireEvent.press(screen.getByTestId('leave-time-done'));

    // The destination opens the real search page, prefilled with the current destination.
    fireEvent.press(screen.getByTestId('destination-field'));
    expect(screen.getByTestId('search-view')).toBeTruthy();
    expect(screen.getByTestId('search-input').props.value).toBe('123 Terry Rd');
    expect(screen.queryByTestId('search-current-location')).toBeNull();
    fireEvent.changeText(screen.getByTestId('search-input'), 'stony');
    await waitFor(() => expect(mockAutocompletePlaces).toHaveBeenLastCalledWith(expect.objectContaining({ input: 'stony' })));
    fireEvent.press(await screen.findByTestId('search-result-stony-brook-university'));
    await screen.findByTestId('route-results-view');
    expect(screen.getByLabelText('Trip destination, Stony Brook University Main Campus')).toBeTruthy();
    expect(screen.getByLabelText('Trip origin, Current location')).toBeTruthy();
    // Leave time and the chosen preference survived the round trip.
    expect(textOf(screen.getByTestId('leave-time-label'))).toMatch(/^Leave \d{1,2}:\d{2} [AP]M( tomorrow)?$/);
    expect(resultsOption(screen, 'preference-cheapest').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

    // The origin can go back to the rider's location; it starts with an empty query.
    fireEvent.press(screen.getByTestId('origin-field'));
    await pickPlace(screen, 'times', 'times-square');
    expect(screen.getByLabelText('Trip origin, Times Square')).toBeTruthy();
    fireEvent.press(screen.getByTestId('origin-field'));
    fireEvent.press(screen.getByTestId('search-current-location'));
    expect(await screen.findByLabelText('Trip origin, Current location')).toBeTruthy();

    // Cancelling changes nothing.
    fireEvent.press(screen.getByTestId('origin-field'));
    expect(screen.getByTestId('search-input').props.value).toBe('');
    fireEvent.press(screen.getByLabelText('Back from search'));
    expect(await screen.findByLabelText('Trip origin, Current location')).toBeTruthy();
    expect(screen.getByLabelText('Trip destination, Stony Brook University Main Campus')).toBeTruthy();
  });

  it('starts and ends a searched trip from its detail screen, with no Go buttons on result cards', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId('destination-field'));
    await pickPlace(screen, 'times', 'times-square');

    fireEvent.press(await screen.findByTestId(`search-result-view-${LIRR_TRIP.id}`));
    expect(screen.getByTestId(`search-trip-detail-${LIRR_TRIP.id}`)).toBeTruthy();
    expect(screen.getByLabelText('Start trip to Times Square')).toBeTruthy();
    expect(screen.getByTestId('search-trip-go')).toBeTruthy();
    // GO scrolls with the page itself, moving exactly like the map's other buttons.
    expect(within(screen.getByTestId('search-trip-scroll')).getByTestId('search-trip-go')).toBeTruthy();
    // GO rides the sheet's edge, so Locate sits up under the top row of buttons, clear of it.
    const tripMapButtons = StyleSheet.flatten(screen.getByTestId('search-trip-scroll-map-buttons').props.style);
    expect(tripMapButtons.top).toEqual(expect.any(Number));
    expect(tripMapButtons.bottom).toBeUndefined();
    expect(screen.getByTestId('search-trip-location').props.accessibilityState).toEqual({ selected: false });
    fireEvent.press(screen.getByTestId('search-trip-location'));
    expect(screen.getByTestId('search-trip-location').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('search-trip-favorite').props.accessibilityState).toEqual({ selected: false });
    fireEvent.press(screen.getByTestId('search-trip-favorite'));
    expect(screen.getByTestId('search-trip-favorite').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('search-trip-leave-time').props.children).toBe('8:52 AM');
    expect(screen.getByTestId('search-trip-arrive-time').props.children).toBe('10:51 AM');
    expect(screen.getByTestId('search-trip-step-0')).toBeTruthy();
    expect(screen.getByTestId('search-trip-step-1')).toBeTruthy();

    fireEvent.press(screen.getByTestId('search-trip-back'));
    expect(screen.getByTestId('route-results-view')).toBeTruthy();
    expect(screen.getByLabelText(/^Trip (origin|destination), Times Square$/)).toBeTruthy();
    expect(screen.queryByTestId(/^search-result-(go|end)-/)).toBeNull();

    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    fireEvent.press(screen.getByTestId('search-trip-go'));
    expect(await screen.findByTestId('search-trip-end')).toBeTruthy();
    // GO keeps the rider on Trip Details, now following the trip.
    expect(screen.getByTestId('active-trip-detail')).toBeTruthy();
    expect(screen.getByText('END')).toBeTruthy();

    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(await screen.findByTestId('resume-active-trip'));
    expect(await screen.findByTestId('search-trip-end')).toBeTruthy();
    // Ending asks first; cancelling keeps the trip going.
    fireEvent.press(screen.getByTestId('search-trip-end'));
    expect(screen.getByText('End this trip?')).toBeTruthy();
    fireEvent.press(screen.getByTestId('search-trip-end-confirm-cancel'));
    expect(screen.getByTestId('search-trip-end')).toBeTruthy();
    fireEvent.press(screen.getByTestId('search-trip-end'));
    fireEvent.press(screen.getByTestId('search-trip-end-confirm-confirm'));
    expect(await screen.findByTestId('tab-nearby')).toBeTruthy();
  });

  it('opens profile settings and can trigger sign out', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('profile-trigger'));

    expect(screen.getByTestId('profile-view')).toBeTruthy();
    expect(screen.getByText('Account')).toBeTruthy();
    expect(screen.getByText('Notifications')).toBeTruthy();
    fireEvent.press(screen.getByTestId('sign-out'));
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    fireEvent.press(screen.getByTestId('profile-back'));
    expect(screen.getByTestId('profile-trigger')).toBeTruthy();
  });

  it('keeps the trip map fixed while details scroll over it', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));

    const plannedScroll = screen.getByTestId('search-trip-scroll');
    expect(plannedScroll.props.bounces).toBe(false);
    expect(plannedScroll.props.overScrollMode).toBe('never');
    // The map rides inside the scroller as its pinned first child, so the page scrolls on Android.
    expect(within(plannedScroll).getByTestId('search-trip-map')).toBeTruthy();
    expect(plannedScroll.props.stickyHeaderIndices).toEqual([0]);
    expect(within(plannedScroll).getByTestId('search-trip-content')).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId('search-trip-scroll-map-window').props.style).height).toBe(
      StyleSheet.flatten(screen.getByTestId('search-trip-map').props.style).height,
    );
    // As in Route View, the map's buttons scroll away with it.
    expect(within(plannedScroll).getByTestId('search-trip-back')).toBeTruthy();
    expect(within(plannedScroll).getByTestId('search-trip-favorite')).toBeTruthy();
    expect(screen.queryByTestId('search-trip-header')).toBeNull();
    fireEvent.scroll(plannedScroll, { nativeEvent: { contentOffset: { y: 140 } } });
    fireEvent.scroll(plannedScroll, { nativeEvent: { contentOffset: { y: 280 } } });
    fireEvent.scroll(plannedScroll, { nativeEvent: { contentOffset: { y: 0 } } });

  });

  it('expands each leg into its stops in between, with their times', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    const toggle = screen.getByTestId('search-trip-stops-toggle-0');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    expect(within(toggle).getByText('7 stops')).toBeTruthy();
    expect(screen.queryByTestId('search-trip-stops-0')).toBeNull();

    fireEvent.press(toggle);
    const firstLeg = (LIRR_TRIP.steps.filter((step) => step.kind === 'transit')[0] as TransitStep).stops!;
    const rows = within(screen.getByTestId('search-trip-stops-0')).getAllByTestId(/^search-trip-stop-0-/);
    expect(rows.map((row) => row.props.accessibilityLabel)).toEqual(
      firstLeg.map((stop) => `${stop.name}, ${formatTripClock(stop.time)}`),
    );
    expect(rows[0]!.props.accessibilityLabel).toMatch(/^St\. James, /);

    fireEvent.press(screen.getByTestId('search-trip-stops-toggle-0'));
    expect(screen.queryByTestId('search-trip-stops-0')).toBeNull();
  });

  it('marks every stop in between on the interactive trip map, and labels a tapped stop and centers on a listed one', async () => {
    const hidden = { includeHiddenElements: true };
    const kit = jest.requireMock('../src/map/MapCanvas') as { mockEaseTo: jest.Mock };
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    const legs = LIRR_TRIP.steps.filter((step): step is TransitStep => step.kind === 'transit');
    // From far away the stops in between would pile up, so they wait until the map is zoomed in.
    const tripMap = screen.getByTestId('search-trip-route-map', hidden);
    const restAt = (zoom: number) => fireEvent(tripMap, 'cameraIdle', { center: { latitude: 40.8, longitude: -73.4 }, zoom, bearing: 0, pitch: 0, userInteraction: false });
    restAt(6);
    expect(screen.queryAllByTestId(/^trip-map-via-/, hidden)).toHaveLength(0);
    expect(screen.getAllByTestId(/^trip-map-stop-/, hidden).length).toBeGreaterThan(0);
    restAt(18);
    const vias = screen.getAllByTestId(/^trip-map-via-/, hidden);
    expect(vias).toHaveLength(legs.reduce((total, leg) => total + (leg.stops?.length ?? 0), 0));
    expect(StyleSheet.flatten(vias[0]!.props.style).borderColor).toBe(legs[0]!.line.color);

    // The map takes gestures where the content doesn't cover it.
    const map = screen.getByTestId('search-trip-route-map', hidden);
    expect(map.props.interactive).toBe(true);

    fireEvent.press(vias[0]!);
    const firstStop = legs[0]!.stops![0]!;
    expect(within(screen.getByTestId('trip-map-stop-label', hidden)).getByText(`${firstStop.name}, ${formatTripClock(firstStop.time)}`, hidden)).toBeTruthy();
    fireEvent(map, 'press', { latitude: 40.8, longitude: -73.4 });
    expect(screen.queryByTestId('trip-map-stop-label', hidden)).toBeNull();

    // A stop pressed in the list centers the map on it (once the sheet is down), with no popup.
    kit.mockEaseTo.mockClear();
    fireEvent.press(screen.getByTestId('search-trip-stops-toggle-0'));
    fireEvent.press(screen.getByTestId('search-trip-stop-0-1'));
    const second = legs[0]!.stops![1]!;
    await waitFor(() => expect(kit.mockEaseTo).toHaveBeenCalledWith(expect.objectContaining({ center: { latitude: expect.closeTo(second.location.lat, 2), longitude: second.location.lng } })));
    expect(screen.queryByTestId('trip-map-stop-label', hidden)).toBeNull();
    // No Fit button: the map has only Save and Locate.
    expect(screen.queryByLabelText('Show the whole trip')).toBeNull();
  });

  it('keeps the results map where the rider moved it until the trip itself changes', async () => {
    const hidden = { includeHiddenElements: true };
    const panned = { center: { latitude: 40.8, longitude: -73.3 }, zoom: 14.5 };
    const screen = await openResults();
    const map = screen.getByTestId('results-map', hidden);
    fireEvent(map, 'userGesture');
    fireEvent(map, 'cameraIdle', { ...panned, bearing: 0, pitch: 0, userInteraction: true });

    // Opening the search and backing out reopens the map there instead of reframing the trip.
    fireEvent.press(screen.getByTestId('destination-field'));
    fireEvent.press(screen.getByTestId('search-back'));
    await screen.findByTestId('route-results-view');
    expect(screen.getByTestId('results-map', hidden).props.initialCamera).toEqual(panned);

    // So does coming back from an opened trip.
    fireEvent.press(await screen.findByTestId(`search-result-view-${LIRR_TRIP.id}`));
    fireEvent.press(screen.getByTestId('search-trip-back'));
    expect(screen.getByTestId('results-map', hidden).props.initialCamera).toEqual(panned);

    // A new address frames the new trip.
    fireEvent.press(screen.getByTestId('destination-field'));
    await pickPlace(screen, 'times', 'times-square');
    await screen.findByTestId('route-results-view');
    expect(screen.getByTestId('results-map', hidden).props.initialCamera).not.toEqual(panned);
  });

  it('lets the uncovered trip maps take gestures while the page and controls keep working', async () => {
    const hidden = { includeHiddenElements: true };
    const screen = await openResults();
    expect(screen.getByTestId('results-map', hidden).props.interactive).toBe(true);
    const mapViewport = StyleSheet.flatten(screen.getByTestId('results-map-viewport').props.style);
    // The results sheet scrolls over a fixed map, as on Home.
    expect(mapViewport.height).toBe(StyleSheet.flatten(screen.getByTestId('results-scroll-map-window').props.style).height);
    // The scroller takes touches itself (one that passes them through can't scroll on Android); the
    // map rides inside it, pinned, and keeps its own drags.
    expect(screen.getByTestId('results-scroll').props.pointerEvents).toBe('auto');
    expect(screen.getByTestId('results-scroll').props.stickyHeaderIndices).toEqual([0]);
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    const scroll = screen.getByTestId('search-trip-scroll');
    expect(within(scroll).getByTestId('search-trip-map')).toBeTruthy();
    expect(scroll.props.pointerEvents).toBe('auto');
    fireEvent.press(screen.getByTestId('search-trip-favorite'));
    expect(screen.getByTestId('search-trip-favorite').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('search-trip-back'));
    expect(screen.getByTestId('route-results-view')).toBeTruthy();
  });

  it('shows a plain stop count for a leg whose stops are unknown', async () => {
    const withoutStops = {
      ...LIRR_TRIP,
      steps: LIRR_TRIP.steps.map((step) => (step.kind === 'transit' ? { ...step, stops: undefined } : step)),
    };
    planTripMock().mockResolvedValueOnce({ data: { itineraries: [withoutStops, BUS_TRIP] } });
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    expect(screen.queryByTestId('search-trip-stops-toggle-0')).toBeNull();
    expect(within(screen.getByTestId('search-trip-step-0')).getByText('7 stops')).toBeTruthy();
  });
});
