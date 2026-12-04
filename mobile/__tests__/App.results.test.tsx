import { useAppTestHooks, realItineraries, cardIdFor, PJ_CARD, mockWarmTripSearch, pickPlace, renderHome, resultsOption, LIRR_TRIP, BUS_TRIP, planTripMock, textOf, grantLocation, openResults } from './support/appHarness';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { onAuthStateChanged } from 'firebase/auth';
import { deleteDoc, setDoc } from 'firebase/firestore';
import * as Location from 'expo-location';
import * as ReactNative from 'react-native';
import { Linking, StyleSheet, View } from 'react-native';
import App from '../App';
import { RouteDetailView } from '../src/components/RouteDetailView';
import { RouteAlertsPrompt } from '../src/components/RouteAlertsPrompt';
import { routeById } from '../src/data/transit';
import { type Itinerary, type TransitStep, type WalkStep } from '../src/data/tripPlanning';

describe('App: route results and planning', () => {
  useAppTestHooks();

  it('opens route results from search and preserves editable criteria across controls', async () => {
    mockWarmTripSearch.mockClear();
    const screen = await openResults();
    // The planner starts loading as search opens.
    expect(mockWarmTripSearch).toHaveBeenCalled();

    expect(screen.getByLabelText(/^Trip (origin|destination), 123 Terry Rd$/)).toBeTruthy();
    fireEvent.press(screen.getByTestId('origin-field'));
    await pickPlace(screen, 'stony', 'stony-brook-university');
    fireEvent.press(screen.getByTestId('destination-field'));
    await pickPlace(screen, 'times', 'times-square');
    fireEvent.press(screen.getByTestId('swap-endpoints'));
    expect(screen.getByLabelText('Trip origin, Times Square')).toBeTruthy();
    expect(screen.getByLabelText('Trip destination, Stony Brook University Main Campus')).toBeTruthy();
    fireEvent.press(screen.getByTestId('swap-endpoints'));
    fireEvent.press(resultsOption(screen, 'preference-cheapest'));
    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-depart'));
    fireEvent.press(screen.getByTestId('leave-time-done'));
    await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`);
    const callsBeforeRefresh = planTripMock().mock.calls.length;
    fireEvent.press(screen.getByTestId('refresh-results'));
    await waitFor(() => expect(planTripMock().mock.calls.length).toBe(callsBeforeRefresh + 1));

    expect(screen.getByLabelText('Trip origin, Stony Brook University Main Campus')).toBeTruthy();
    expect(screen.getByLabelText('Trip destination, Times Square')).toBeTruthy();
    // Depart at, from the current time.
    expect(textOf(screen.getByTestId('leave-time-label'))).toMatch(/^Leave \d{1,2}:\d{2} [AP]M( tomorrow)?$/);
    expect(await screen.findByText('Updated just now')).toBeTruthy();
    expect(resultsOption(screen, 'preference-cheapest').props.accessibilityState).toEqual({ selected: true });
    // Both real itineraries, each with its line badges, and no fare Google or the app could know.
    expect(screen.getAllByTestId(/^itinerary-[0-9a-f]{12}$/)).toHaveLength(2);
    expect(screen.getByTestId(`fare-${LIRR_TRIP.id}`).props.children).toBe('Fare N/A');
    expect(screen.queryByText('View trip')).toBeNull();

    fireEvent.press(screen.getByTestId('results-back'));
    fireEvent.press(screen.getByLabelText('Back from search'));
    expect(screen.getByTestId('search-trigger')).toBeTruthy();
  });

  it('plans from the rider to the picked place, and replans when the time changes', async () => {
    const screen = await openResults();
    expect(screen.getByTestId(`search-result-duration-${LIRR_TRIP.id}`)).toHaveTextContent('1hr 58m');
    expect(screen.getByLabelText(/View trip details to 123 Terry Rd, 1 hour 58 minutes,/)).toBeTruthy();
    expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({
      origin: { label: 'Current location', lat: 40.9126, lng: -73.1234 },
      destination: { label: '123 Terry Rd', placeId: 'terry-road-smithtown', lat: 40.8562, lng: -73.2005 },
      time: { mode: 'now' },
      modes: ['subway', 'bus', 'rail'],
    }));
    expect(textOf(screen.getByTestId('leave-time-label'))).toBe('Leave now');
    expect(textOf(screen.getByTestId(`schedule-${LIRR_TRIP.id}`))).toMatch(/8:52 AM - 10:51 AM$/);

    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-depart'));
    fireEvent.press(screen.getByTestId('leave-hour-2'));
    fireEvent.press(screen.getByTestId('leave-minute-15'));
    fireEvent.press(screen.getByTestId('leave-period-pm'));
    expect(screen.getByTestId('leave-time-done').props.accessibilityHint).toMatch(/^Plans for Leave 2:15 PM( tomorrow)?$/);
    fireEvent.press(screen.getByTestId('leave-time-done'));

    expect(screen.queryByTestId('leave-time-sheet')).toBeNull();
    expect(textOf(screen.getByTestId('leave-time-label'))).toMatch(/^Leave 2:15 PM( tomorrow)?$/);
    await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ time: { mode: 'depart', at: expect.stringMatching(/T(18|19):15:00\.000Z$/) } })));
    // With a chosen time, the card shows departure and arrival only.
    expect(textOf(await screen.findByTestId(`schedule-${LIRR_TRIP.id}`))).toBe('8:52 AM - 10:51 AM');

    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    expect(screen.getByTestId('search-trip-duration').props.children).toBe('1hr 58m');
    expect(screen.getByTestId('search-trip-leave-time').props.children).toBe('8:52 AM');
    expect(screen.getByTestId('search-trip-arrive-time').props.children).toBe('10:51 AM');
    fireEvent.press(screen.getByTestId('search-trip-back'));
    fireEvent.press(screen.getByTestId(`search-result-view-${BUS_TRIP.id}`));
    expect(within(screen.getByTestId('search-trip-step-1')).getByText('1hr 19m')).toBeTruthy();
  });

  it('stacks long duration metrics when accessibility text is enlarged', async () => {
    jest.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ fontScale: 2, height: 640, scale: 2, width: 320 });
    const screen = await openResults();

    expect(StyleSheet.flatten(screen.getByTestId(`search-result-layout-${LIRR_TRIP.id}`).props.style).flexDirection).toBe('column');
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    expect(StyleSheet.flatten(screen.getByTestId('search-trip-summary-layout').props.style).flexDirection).toBe('column');
  });

  it('plans for an arrival deadline and discards a cancelled pick', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-arrive'));
    fireEvent.press(screen.getByTestId('leave-time-done'));
    // An hour from now by default.
    const arriveLabel = textOf(screen.getByTestId('leave-time-label'));
    expect(arriveLabel).toMatch(/^Arrive by \d{1,2}:\d{2} [AP]M( tomorrow)?$/);
    await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ time: { mode: 'arrive', at: expect.any(String) } })));

    const calls = planTripMock().mock.calls.length;
    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-depart'));
    fireEvent.press(screen.getByTestId('leave-time-cancel'));
    expect(textOf(screen.getByTestId('leave-time-label'))).toBe(arriveLabel);
    expect(planTripMock().mock.calls.length).toBe(calls);
  });

  it('shows tomorrow for a time that has passed today and plans for then', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-15T03:00:00Z'), advanceTimers: true });
    const screen = await openResults();
    fireEvent.press(screen.getByTestId('leave-time-control'));
    fireEvent.press(screen.getByTestId('leave-mode-depart'));
    fireEvent.press(screen.getByTestId('leave-hour-7'));
    fireEvent.press(screen.getByTestId('leave-minute-00'));
    fireEvent.press(screen.getByTestId('leave-period-am'));
    fireEvent.press(screen.getByTestId('leave-time-done'));
    expect(textOf(screen.getByTestId('leave-time-label'))).toBe('Leave 7:00 AM tomorrow');
    await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ time: { mode: 'depart', at: '2026-10-15T11:00:00.000Z' } })));
  });

  it('hides ferry trips when Ferry is excluded, without changing what Google is asked', async () => {
    const ferryTrip: Itinerary = {
      ...BUS_TRIP,
      id: 'ferryferryfe',
      steps: BUS_TRIP.steps.map((step, index) => (step.kind === 'transit' && index === BUS_TRIP.steps.findIndex((first) => first.kind === 'transit')
        ? { ...step, mode: 'ferry', agency: { name: 'NYC Ferry' }, line: { name: 'East River', shortName: 'ER', color: '#00839C' } }
        : step)),
    };
    planTripMock().mockResolvedValue({ data: { itineraries: [LIRR_TRIP, ferryTrip] } });
    try {
      const screen = await openResults();
      expect(await screen.findByTestId('itinerary-ferryferryfe')).toBeTruthy();
      expect(within(screen.getByTestId('itinerary-ferryferryfe')).getByLabelText('ER ferry', { includeHiddenElements: true })).toBeTruthy();
      const calls = planTripMock().mock.calls.length;
      fireEvent.press(resultsOption(screen, 'mode-ferry'));
      expect(resultsOption(screen, 'mode-ferry').props.accessibilityState).toEqual({ checked: false });
      await waitFor(() => expect(screen.queryByTestId('itinerary-ferryferryfe')).toBeNull());
      expect(screen.getByTestId(`itinerary-${LIRR_TRIP.id}`)).toBeTruthy();
      // Google has no ferry mode: its request is the same as with every mode on.
      expect(planTripMock().mock.calls.slice(calls).every(([request]) => JSON.stringify(request.modes) === JSON.stringify(['subway', 'bus', 'rail']))).toBe(true);
    } finally {
      planTripMock().mockImplementation(() => Promise.resolve({ data: { itineraries: realItineraries.map((itinerary) => ({ ...itinerary })) } }));
    }
  });

  it('filters itineraries by mode, asks for the remaining modes, and orders by preference', async () => {
    const screen = await openResults();
    // Modes opens its own popup, with every mode on.
    fireEvent.press(screen.getByTestId('modes-control'));
    expect(screen.getByTestId('modes-panel')).toBeTruthy();
    expect(screen.queryByTestId('filter-panel')).toBeNull();
    expect(resultsOption(screen, 'mode-rail').props.accessibilityState).toEqual({ checked: true });

    // Both trips ride the LIRR, so excluding rail hides both, even though Google may return them.
    fireEvent.press(resultsOption(screen, 'mode-rail'));
    expect(resultsOption(screen, 'mode-rail').props.accessibilityState).toEqual({ checked: false });
    await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ modes: ['subway', 'bus'] })));
    expect(await screen.findByTestId('results-empty')).toBeTruthy();
    fireEvent.press(screen.getByTestId('results-reset-modes'));
    expect(await screen.findByTestId(`itinerary-${BUS_TRIP.id}`)).toBeTruthy();

    fireEvent.press(resultsOption(screen, 'mode-bus'));
    expect(await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`itinerary-${BUS_TRIP.id}`)).toBeNull();
    fireEvent.press(resultsOption(screen, 'mode-bus'));

    // Best (the default) asks for its own mix of fast, simple and cheap trips; Fastest for the fastest.
    expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ preference: 'best' }));
    fireEvent.press(resultsOption(screen, 'preference-fastest'));
    await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ preference: 'fastest' })));
    // Fewer transfers orders the same trips by transfer count (tripPlanning.test.ts).
    fireEvent.press(resultsOption(screen, 'preference-transfers'));
    expect(resultsOption(screen, 'preference-transfers').props.accessibilityState).toEqual({ selected: true });

    // Fastest orders by arrival; lowest fare by fare, unknown fares last.
    fireEvent.press(resultsOption(screen, 'preference-fastest'));
    await waitFor(() => expect(screen.getAllByTestId(/^itinerary-/)[0]!.props.testID).toBe(`itinerary-${LIRR_TRIP.id}`));
  });

  it('limits trips by express buses and step-free stations, and clears the limits', async () => {
    const screen = await openResults();
    expect(screen.queryByText(/^Filters [(]/)).toBeNull();
    // Transfers and walking are limited in Settings only.
    fireEvent.press(resultsOption(screen, 'filter-step-free'));
    expect(screen.queryByTestId('filter-transfers-0')).toBeNull();
    expect(screen.queryByTestId('filter-walk-10')).toBeNull();
    // The sheet stays open, so several can be set. Nothing matching, the filters can be cleared.
    planTripMock().mockResolvedValue({ data: { itineraries: [] } });
    try {
      fireEvent.press(screen.getByTestId('filter-express-bus'));
      await waitFor(() => expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ expressBus: false, stepFree: true })));
      expect(screen.getByText('Filters (2)')).toBeTruthy();
      planTripMock().mockImplementation(() => Promise.resolve({ data: { itineraries: realItineraries.map((itinerary) => ({ ...itinerary })) } }));
      fireEvent.press(await screen.findByTestId('results-clear-filters'));
      await waitFor(() => expect(screen.queryByText(/^Filters [(]/)).toBeNull());
      expect(await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`)).toBeTruthy();
    } finally {
      planTripMock().mockImplementation(() => Promise.resolve({ data: { itineraries: realItineraries.map((itinerary) => ({ ...itinerary })) } }));
    }
  });

  it('orders by lowest fare with unknown fares last, and labels estimates', async () => {
    const priced = (itinerary: typeof LIRR_TRIP, cents: number) => ({ ...itinerary, fare: { text: `$${(cents / 100).toFixed(2)}`, cents, currency: 'USD', estimated: true } });
    // Another line: the same route at another time would fold into LIRR_TRIP's card.
    const unpriced = { ...LIRR_TRIP, id: 'unpricedtrip', steps: LIRR_TRIP.steps.map((step) => (step.kind === 'transit' ? { ...step, line: { ...step.line, name: 'Other line', shortName: 'X' } } : step)) };
    planTripMock().mockResolvedValue({ data: { itineraries: [unpriced, priced(LIRR_TRIP, 2150), priced(BUS_TRIP, 1825)] } });
    try {
      const screen = await openResults();
      fireEvent.press(resultsOption(screen, 'preference-cheapest'));
      await waitFor(() => expect(screen.getAllByTestId(/^itinerary-/).map((card) => card.props.testID)).toEqual([`itinerary-${BUS_TRIP.id}`, `itinerary-${LIRR_TRIP.id}`, 'itinerary-unpricedtrip']));
      expect(screen.getByTestId(`fare-${BUS_TRIP.id}`).props.children).toBe('$18.25');
      expect(screen.getByTestId('fare-unpricedtrip').props.children).toBe('Fare N/A');
    } finally {
      planTripMock().mockImplementation(() => Promise.resolve({ data: { itineraries: realItineraries.map((itinerary) => ({ ...itinerary })) } }));
    }
  });

  it('shows placeholder cards while planning, and honest states when there is nothing to show', async () => {
    let finish: (value: unknown) => void = () => undefined;
    planTripMock().mockImplementationOnce(() => new Promise((resolve) => {
      finish = resolve;
    }));
    grantLocation();
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    expect(await screen.findByLabelText('Finding trips')).toBeTruthy();
    expect(screen.getAllByTestId('itinerary-placeholder', { includeHiddenElements: true })).toHaveLength(3);
    await act(async () => finish({ data: { itineraries: [] } }));
    // Nothing runs at that hour: offer another time.
    expect(await screen.findByTestId('results-none')).toBeTruthy();
    fireEvent.press(screen.getByTestId('results-change-time'));
    expect(screen.getByTestId('leave-time-sheet')).toBeTruthy();
    fireEvent.press(screen.getByTestId('leave-time-cancel'));

    // A failure says so, without technical detail, and retry plans again.
    planTripMock().mockRejectedValueOnce(new Error('internal'));
    fireEvent.press(screen.getByTestId('refresh-results'));
    expect(await screen.findByTestId('results-unavailable')).toBeTruthy();
    expect(screen.getByText("Couldn't load trips")).toBeTruthy();
    fireEvent.press(screen.getByTestId('results-problem-action'));
    expect(await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`)).toBeTruthy();

    // Outside the service area.
    planTripMock().mockRejectedValueOnce(Object.assign(new Error('out'), { details: { reason: 'out-of-area' } }));
    fireEvent.press(screen.getByTestId('refresh-results'));
    expect(await screen.findByTestId('results-out-of-area')).toBeTruthy();
  });

  it('asks for a starting point when the rider\'s location is unknown', async () => {
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    expect(await screen.findByTestId('results-no-origin')).toBeTruthy();
    const calls = planTripMock().mock.calls.length;
    fireEvent.press(screen.getByTestId('results-problem-action'));
    // It opens search for the start, which then plans from the chosen place.
    expect(screen.getByTestId('search-view')).toBeTruthy();
    await pickPlace(screen, 'stony', 'stony-brook-university');
    expect(screen.getByLabelText('Trip origin, Stony Brook University Main Campus')).toBeTruthy();
    expect(await screen.findByTestId(`itinerary-${LIRR_TRIP.id}`)).toBeTruthy();
    expect(planTripMock().mock.calls.length).toBe(calls + 1);
    expect(planTripMock()).toHaveBeenLastCalledWith(expect.objectContaining({ origin: { label: 'Stony Brook University Main Campus', placeId: 'stony-brook-university', lat: 40.9126, lng: -73.1234 } }));
  });

  it('keeps a started trip active through refreshes that change the list', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    fireEvent.press(screen.getByTestId('search-trip-go'));
    await screen.findByTestId('active-trip-detail');
    fireEvent.press(screen.getByTestId('search-trip-back'));
    expect(await screen.findByTestId('resume-active-trip')).toBeTruthy();

    // A refresh that no longer lists the started trip doesn't end or replace it.
    planTripMock().mockResolvedValue({ data: { itineraries: [BUS_TRIP] } });
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    fireEvent.press(screen.getByTestId('refresh-results'));
    await waitFor(() => expect(screen.getAllByTestId(/^itinerary-/).map((card) => card.props.testID)).toEqual([`itinerary-${BUS_TRIP.id}`]), { timeout: 3000 });
    fireEvent.press(screen.getByTestId(`search-result-view-${BUS_TRIP.id}`));
    expect(screen.getByTestId('search-trip-go')).toBeTruthy();
    fireEvent.press(screen.getByTestId('search-trip-back'));

    // Once listed again, the original trip remains globally resumable.
    planTripMock().mockResolvedValue({ data: { itineraries: [LIRR_TRIP, BUS_TRIP] } });
    fireEvent.press(screen.getByTestId('refresh-results'));
    await screen.findByTestId(`search-result-view-${LIRR_TRIP.id}`);
    fireEvent.press(screen.getByTestId('results-back'));
    fireEvent.press(screen.getByLabelText('Back from search'));
    fireEvent.press(await screen.findByTestId('resume-active-trip'));
    expect(await screen.findByTestId('active-trip-detail')).toBeTruthy();
  });

  it('lists a planned trip step by step: walk, ride, transfer with the wait, ride', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));

    const [walk, first, second] = LIRR_TRIP.steps as [WalkStep, TransitStep, TransitStep];
    expect(screen.getByLabelText(new RegExp(`^Walk ${Math.round(walk.durationSeconds / 60)} minutes, .* to ${walk.toName}$`))).toBeTruthy();
    expect(within(screen.getByTestId('search-trip-step-0')).getByText(first.line.name)).toBeTruthy();
    expect(within(screen.getByTestId('search-trip-step-0')).getByText(first.from.name)).toBeTruthy();
    // A leg with known stops in between shows its count as the control that lists them.
    expect(within(screen.getByTestId('search-trip-step-0')).getByText(`Toward ${first.headsign}`)).toBeTruthy();
    expect(within(screen.getByTestId('search-trip-stops-toggle-0')).getByText(`${first.stopCount} stops`)).toBeTruthy();
    const waitMinutes = Math.round((Date.parse(second.from.time) - Date.parse(first.to.time)) / 60_000);
    expect(screen.getByLabelText(`Transfer and wait ${waitMinutes} minutes`)).toBeTruthy();
    expect(within(screen.getByTestId('search-trip-step-1')).getByText('Penn Station')).toBeTruthy();
    // No invented alert status, and no agency name: the badge and line already say which it is.
    expect(screen.queryByTestId('search-trip-service-alerts')).toBeNull();
    expect(within(screen.getByTestId('search-trip-step-0')).queryByText(first.agency.name)).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
    // No "BOARD AT" / "TRANSFER AT" / "GET OFF" labels, and no fare footnote.
    expect(screen.queryByText(/BOARD AT|TRANSFER AT|GET OFF/)).toBeNull();
    expect(screen.queryByText(/full adult one-way fare/)).toBeNull();
    // The header strip shows the walk with its minutes before the rides.
    expect(screen.getByLabelText(`Walk ${Math.round(walk.durationSeconds / 60)} minutes`)).toBeTruthy();
  });

  it('draws the trip on a real map: line colors for rides, dots for walking', async () => {
    const screen = await openResults();
    fireEvent.press(screen.getByTestId(`search-result-view-${LIRR_TRIP.id}`));
    const map = screen.getByTestId('search-trip-route-map', { includeHiddenElements: true });
    const [, first, second] = LIRR_TRIP.steps as [WalkStep, TransitStep, TransitStep];
    expect(within(map).getByTestId('trip-map-walk-0', { includeHiddenElements: true }).props.dotted).toBe(true);
    expect(within(map).getByTestId('trip-map-transit-1', { includeHiddenElements: true }).props.color).toBe(first.line.color);
    expect(within(map).getByTestId('trip-map-transit-2', { includeHiddenElements: true }).props.color).toBe(second.line.color);
    expect(within(map).getByTestId('trip-map-start-0', { includeHiddenElements: true })).toBeTruthy();
    expect(within(map).getAllByTestId(/^trip-map-end-/, { includeHiddenElements: true })).toHaveLength(1);
  });

  it('saves routes with one star: saved routes lead Nearby and appear in Favorites', async () => {
    const hidden = { includeHiddenElements: true };
    const screen = await renderHome();
    // Nothing is saved by default.
    await screen.findByTestId(`route-card-${PJ_CARD}`);
    expect(screen.queryByTestId('saved-routes')).toBeNull();
    expect(screen.queryByTestId(`route-card-${PJ_CARD}-saved`, hidden)).toBeNull();

    const route51CardId = cardIdFor(routeById['51']);
    fireEvent.press(await screen.findByTestId(`route-card-${route51CardId}-primary`));
    // One save control, no pin.
    expect(screen.queryByTestId('route-pin')).toBeNull();
    expect(screen.getByTestId('route-favorite').props.accessibilityState).toEqual({ selected: false });
    fireEvent.press(screen.getByTestId('route-favorite'));
    expect(screen.getByTestId('route-favorite').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('route-back'));

    const saved = within(screen.getByTestId('saved-routes'));
    expect(saved.getByTestId(`route-card-${route51CardId}`)).toBeTruthy();
    expect(screen.getByTestId(`route-card-${route51CardId}-saved`, hidden)).toBeTruthy();
    expect(within(screen.getByTestId('nearby-routes')).queryByTestId(`route-card-${route51CardId}`)).toBeNull();
    fireEvent.press(screen.getByTestId('tab-favorites'));
    expect(within(screen.getByTestId('favorite-routes')).getByTestId(`route-card-${route51CardId}`)).toBeTruthy();

    // Unsaving returns it to the regular nearby list and clears Favorites.
    fireEvent.press(within(screen.getByTestId('favorite-routes')).getByTestId(`route-card-${route51CardId}-primary`));
    fireEvent.press(screen.getByTestId('route-favorite'));
    fireEvent.press(screen.getByTestId('route-back'));
    expect(screen.getByText('No favorites yet')).toBeTruthy();
    fireEvent.press(screen.getByTestId('tab-nearby'));
    expect(screen.queryByTestId('saved-routes')).toBeNull();
    expect(within(screen.getByTestId('nearby-routes')).getByTestId(`route-card-${route51CardId}`)).toBeTruthy();
  });

  it('honors a fast favorite undo from the same rendered handler before the first acknowledgement', async () => {
    const screen = await renderHome();
    const id = cardIdFor(routeById['51']);
    fireEvent.press(await screen.findByTestId(`route-card-${id}-primary`));
    const toggle = screen.UNSAFE_getByType(RouteDetailView).props.onToggleFavorite as () => void;
    const original = (setDoc as jest.Mock).getMockImplementation()!;
    let resolve!: () => void;
    const acknowledgement = new Promise<void>((done) => { resolve = done; });
    let held = false;
    (setDoc as jest.Mock).mockImplementation((ref: { path: string }, ...args: unknown[]) => {
      const local = original(ref, ...args);
      if (!held && ref.path.endsWith(`/savedRoutes/${id}`)) { held = true; return Promise.resolve(local).then(() => acknowledgement); }
      return local;
    });
    try {
      act(() => { toggle(); toggle(); });
      expect(deleteDoc).toHaveBeenCalledWith(expect.objectContaining({ path: `users/test-uid/savedRoutes/${id}` }));
      expect(screen.getByTestId('route-favorite').props.accessibilityState.selected).toBe(false);
      await act(async () => { resolve(); });
    } finally {
      (setDoc as jest.Mock).mockImplementation(original);
    }
  });

  it('clears the previous account alert draft and rejects retained Done and star handlers', async () => {
    const screen = render(<View><App /></View>);
    await screen.findByTestId('search-trigger');
    fireEvent.press(await screen.findByTestId(`route-card-${cardIdFor(routeById['51'])}-primary`));
    const oldStar = screen.UNSAFE_getByType(RouteDetailView).props.onToggleFavorite as () => void;
    fireEvent.press(screen.getByTestId('route-alerts'));
    const oldDone = screen.UNSAFE_getByType(RouteAlertsPrompt).props.onDone as (setting: 'all', hours: undefined) => Promise<void>;
    const callback = (onAuthStateChanged as jest.Mock).mock.calls.at(-1)![1] as (user: unknown) => void;
    const user = (globalThis as unknown as { __mockAuthUser: object }).__mockAuthUser;
    await act(async () => { callback({ ...user, uid: 'other-rider' }); });
    expect(screen.UNSAFE_getByType(RouteAlertsPrompt).props.request).toBeNull();
    (setDoc as jest.Mock).mockClear();
    await act(async () => { await expect(oldDone('all', undefined)).rejects.toThrow(/account changed/i); });
    act(() => oldStar());
    expect((setDoc as jest.Mock).mock.calls.filter(([ref]) => ref.path.includes('/savedRoutes/'))).toHaveLength(0);
  });
});
