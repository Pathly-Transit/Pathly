import { useAppTestHooks, mockUseFonts, cardIdFor, PJ_CARD, mockAutocompletePlaces, mockFetchPlaceDetails, mockGetPlacesApiKey, pickPlace, renderHome } from './support/appHarness';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { httpsCallable } from 'firebase/functions';
import { ScrollView, StyleSheet } from 'react-native';
import App from '../App';
import { SHEET_LOWER_DROP } from '../src/components/mapSheetLayout';
import { routeById, routes } from '../src/data/transit';
import { recordSearch, saveLocation } from '../src/data/userData';

describe('App: home and search', () => {
  useAppTestHooks();

  it('shows the Pathly logo while startup fonts are loading', () => {
    mockUseFonts.mockReturnValueOnce([false]);
    const screen = render(<App />);

    expect(screen.getByTestId('loading-screen')).toBeTruthy();
    expect(screen.getByTestId('loading-logo').props.source).toBeTruthy();
    expect(screen.getByLabelText('Pathly is loading')).toBeTruthy();
    expect(screen.queryByText('Search line or address')).toBeNull();
  });

  it('renders every selectable route without contacting a backend', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const screen = await renderHome();

    expect(screen.getByText('Search line or address')).toBeTruthy();
    expect(screen.queryByText('Nearby transit')).toBeNull();
    for (const route of routes) {
      expect(await screen.findByTestId(`route-card-${cardIdFor(route)}`)).toBeTruthy();
    }
    // Routes with a liveSource start in a loading state and only show "minutes" text once
    // their mocked live predictions resolve (no synchronous fallback to static data anymore).
    // findAllByText resolves as soon as it finds any match, so the full count needs waitFor.
    await waitFor(() => expect(screen.getAllByText('minutes')).toHaveLength(routes.length * 2));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps nearby cards at a fixed height without filler space', async () => {
    const screen = await renderHome();

    const listContentStyle = StyleSheet.flatten(screen.getByTestId('nearby-route-list').props.contentContainerStyle) ?? {};
    expect(listContentStyle.minHeight).toBeUndefined();
    expect(listContentStyle.flexGrow).toBeUndefined();
    for (const route of routes) {
      const card = await screen.findByTestId(`route-card-${cardIdFor(route)}`);
      // Every card a fixed height, so the list doesn't jump as times load.
      expect(StyleSheet.flatten(card.props.style).height).toEqual(expect.any(Number));
    }
  });

  it('shows the two-arc live signal only on live predictions', async () => {
    const screen = await renderHome();

    // Live routes start in a loading state (no signal yet); wait for the mocked predictions
    // to resolve before counting signals. findAllByTestId resolves as soon as it finds any
    // match, so the full count needs waitFor.
    // Cards fill in after the nearby search's debounce and the on-screen check, so a busy test
    // machine can take over the default 1 s.
    await waitFor(() => expect(screen.getAllByTestId('live-gps-signal', { includeHiddenElements: true })).toHaveLength(routes.length), { timeout: 5000 });
    expect(within(await screen.findByTestId(`route-card-${PJ_CARD}-primary`)).getByTestId('live-gps-signal', { includeHiddenElements: true })).toBeTruthy();
    expect(within(screen.getByTestId(`route-card-${PJ_CARD}-alternate`)).queryByTestId('live-gps-signal', { includeHiddenElements: true })).toBeNull();
  });

  it.each(['primary', 'alternate'])('opens Route View in the direction of the %s page of a card', async (page) => {
    const screen = await renderHome();
    const card = await screen.findByTestId(`route-card-${PJ_CARD}-${page}`);
    const label: string = card.props.accessibilityLabel;
    fireEvent.press(card);
    const destination: string = screen.getByTestId('route-detail-destination').props.children;
    expect(label).toContain(`. ${destination}. `);
  });

  // One line per agency: the detail page is the same screen for every line of an agency.
  const onePerAgency = routes.filter((route, index) => routes.findIndex((other) => (other.liveSource?.agencyId ?? other.id) === (route.liveSource?.agencyId ?? route.id)) === index);
  it.each(onePerAgency.map((route) => [cardIdFor(route), route.routeName, route.shortName] as const))(
    'opens shared details for %s and returns home',
    async (cardId, routeName, shortName) => {
      const screen = await renderHome();
      await screen.findByTestId(`route-card-${cardId}-primary`);
      fireEvent.press(screen.getByTestId(`route-card-${cardId}-primary`));

      expect(screen.getByTestId(`route-detail-${cardId}`)).toBeTruthy();
      expect(screen.getByTestId('route-detail-destination').props.children).toBeTruthy();
      expect(screen.queryByText(routeName === shortName ? '__none__' : routeName)).toBeNull();
      // Routes with a liveSource show the real map (and its badge) only once geometry has
      // loaded from the mocked backend call; routes without one render it immediately.
      expect(await screen.findByTestId('route-detail-badge')).toBeTruthy();
      fireEvent.press(screen.getByTestId('route-back'));
      expect(screen.getByTestId(`route-card-${cardId}`)).toBeTruthy();
    },
  );

  it('expands the transit menu on the first handle tap and resets it on the second', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const screen = await renderHome();
    const list = screen.getByTestId('nearby-route-list');

    fireEvent.press(screen.getByTestId('transit-sheet-handle'));
    const expandedY = (scrollTo.mock.calls.at(-1)?.[0] as { y: number }).y;
    // Rest is one card down the page (room to drag the sheet lower); expanded is above it.
    expect(expandedY).toBeGreaterThan(SHEET_LOWER_DROP);

    // The page may stop short of the expanded offset when the list is short; any offset off rest still resets.
    fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: Math.min(expandedY, SHEET_LOWER_DROP + 120) } } });
    fireEvent.press(screen.getByTestId('transit-sheet-handle'));
    expect(scrollTo.mock.calls.at(-1)?.[0]).toMatchObject({ y: SHEET_LOWER_DROP });

    // Dragged below rest (where the drag ends), the handle brings it back to rest too.
    fireEvent(list, 'scrollEndDrag', { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    fireEvent.press(screen.getByTestId('transit-sheet-handle'));
    expect(scrollTo.mock.calls.at(-1)?.[0]).toMatchObject({ y: SHEET_LOWER_DROP });
  });

  it('keeps the transit list scrolling natural, with a drag handle and a route visible at rest', async () => {
    const screen = await renderHome();
    const sheetScroll = screen.getByTestId('nearby-route-list');

    expect(screen.getByTestId('transit-sheet-handle')).toBeTruthy();
    expect(sheetScroll.props.onScrollBeginDrag).toBeUndefined();
    expect(sheetScroll.props.onResponderMove).toBeUndefined();
    expect(sheetScroll.props.bounces).toBe(false);
    expect(sheetScroll.props.overScrollMode).toBe('never');
    // A released sheet settles lowered, at rest, or open; past open the list scrolls freely.
    expect(sheetScroll.props.snapToOffsets.slice(0, 2)).toEqual([0, SHEET_LOWER_DROP]);
    expect(sheetScroll.props.snapToOffsets[2]).toBeGreaterThan(SHEET_LOWER_DROP);
    expect(sheetScroll.props.snapToEnd).toBe(false);
    // Single-scroll page: the sheet rests below a transparent map window inside the same scroll.
    expect(StyleSheet.flatten(screen.getByTestId('transit-map-window').props.style).height).toBeGreaterThan(0);
    expect(screen.getByTestId('transit-sheet')).toBeTruthy();
    expect(await screen.findByTestId(`route-card-${PJ_CARD}`)).toBeTruthy();
    expect(screen.getByTestId('tab-nearby')).toBeTruthy();
    expect(screen.queryByTestId('tab-recents')).toBeNull();
    expect(screen.getByTestId('tab-favorites')).toBeTruthy();
    // Starts in a "finding your location" loading state (denied permission in this test
    // environment resolves it almost immediately).
    expect(await screen.findByLabelText('Center on current location')).toBeTruthy();

    fireEvent.scroll(sheetScroll, { nativeEvent: { contentOffset: { y: 120 } } });
    fireEvent.scroll(sheetScroll, { nativeEvent: { contentOffset: { y: 240 } } });
    expect(await screen.findByTestId(`route-card-${cardIdFor(routeById['7'])}`)).toBeTruthy();
  });

  it('keeps the transit sheet height stable while switching tabs', async () => {
    const screen = await renderHome();
    const nearbyHeight = StyleSheet.flatten(
      screen.getByTestId('nearby-route-content').props.style,
    ).minHeight;

    fireEvent.scroll(screen.getByTestId('nearby-route-list'), {
      nativeEvent: { contentOffset: { y: 240 } },
    });
    fireEvent.press(screen.getByTestId('tab-favorites'));
    expect(screen.getByTestId('favorites-route-list')).toBeTruthy();
    expect(
      StyleSheet.flatten(screen.getByTestId('favorites-route-content').props.style).minHeight,
    ).toBe(nearbyHeight);
    expect(
      StyleSheet.flatten(screen.getByTestId('favorites-route-content').props.style).minHeight,
    ).toBe(nearbyHeight);
  });

  it('shows search as a full-screen list with no map, pins, or match count', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    // No sample history: a new account's Recent section stays hidden until it searches.
    expect(screen.queryByText('Recent')).toBeNull();
    expect(screen.getByTestId('search-results')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('search-input'), '142 christian ave');

    expect(screen.queryByText('Recent')).toBeNull();
    expect(screen.queryByText('Matches')).toBeNull();
    expect(screen.queryByTestId('search-match-count')).toBeNull();
    expect(screen.queryByTestId('map-backdrop', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText(/^Map result/)).toBeNull();
  });

  it('leads the empty search with Choose on map, which plans to the dropped pin', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.press(screen.getByTestId('search-choose-on-map'));
    expect(screen.getByTestId('map-picker')).toBeTruthy();
    const pickerMap = screen.getByTestId('map-picker-map', { includeHiddenElements: true });
    expect(pickerMap.props.padding.bottom).toBeGreaterThan(0);
    // Back returns to the search, still empty.
    fireEvent.press(screen.getByTestId('map-picker-back'));
    expect(screen.getByTestId('search-choose-on-map')).toBeTruthy();

    fireEvent.press(screen.getByTestId('search-choose-on-map'));
    // The pin is named by the address under it once the map rests.
    await screen.findByText('100 Nicolls Rd');
    expect(screen.getByText('Stony Brook, NY 11794')).toBeTruthy();
    fireEvent.press(screen.getByTestId('map-picker-set'));
    await screen.findByTestId('route-results-view');
    expect(screen.getAllByText('100 Nicolls Rd').length).toBeGreaterThan(0);
    expect(screen.queryByText('Dropped pin')).toBeNull();
  });

  it('finds transit lines by name and opens the whole line, with Back returning to search', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    expect(screen.queryByTestId('search-lines')).toBeNull();
    fireEvent.changeText(screen.getByTestId('search-input'), 'port');
    fireEvent.press(await screen.findByTestId('search-line-lirr-10'));
    await screen.findByTestId('route-map', { includeHiddenElements: true });
    // The whole line, in general: every stop from the first, with no times, departures or stop of the rider's.
    await screen.findByLabelText(/^Port Jefferson(,|$)/);
    expect(screen.queryByLabelText(/nearest to you|departs|arrives/)).toBeNull();
    expect(screen.queryByTestId('route-predictions-scroll')).toBeNull();
    fireEvent.press(screen.getByTestId('route-back'));
    expect(await screen.findByTestId('search-view')).toBeTruthy();
  });

  it('opens the page of a line that is not nearby at once, says so when it fails, and retries', async () => {
    const callable = (name: string) => (httpsCallable as jest.Mock)(null, name) as jest.Mock;
    const describeLine = callable('describeTransitRoute');
    callable('searchTransitRoutes').mockResolvedValueOnce({ data: { routes: [{ agencyId: 'lirr', agencyDisplayName: 'LIRR', routeId: '99', shortName: 'FR', routeName: 'Far Branch', color: '#00985F', distanceMeters: 90_000, direction1: null, direction0: null }] } });
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'far');
    const row = await screen.findByTestId('search-line-lirr-99');
    describeLine.mockRejectedValueOnce(new Error('offline'));
    fireEvent.press(row);
    expect(screen.getByTestId('line-opening')).toBeTruthy();
    expect(screen.getByTestId('route-stops-loading')).toBeTruthy();
    fireEvent.press(await screen.findByTestId('line-opening-retry'));
    await screen.findByTestId('route-map', { includeHiddenElements: true });
    fireEvent.press(screen.getByTestId('route-back'));
    expect(await screen.findByTestId('search-view')).toBeTruthy();
  });

  it('shows Google place suggestions with a pin icon, bold name, and address', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'Stony Brook');
    expect(screen.getByTestId('search-loading')).toBeTruthy();

    const row = await screen.findByTestId('search-result-stony-brook-university');
    expect(within(row).getByText('map-pin-fill', { includeHiddenElements: true })).toBeTruthy();
    expect(within(row).getByText('Stony Brook University')).toBeTruthy();
    expect(within(row).getByText('Stony Brook, NY')).toBeTruthy();
    expect(mockAutocompletePlaces).toHaveBeenCalledTimes(1);
  });

  it('shows a saved place that matches the search first, with its own icon', async () => {
    await saveLocation('test-uid', { id: 'gym-place', title: 'Gold Gym', subtitle: '5 Oak St', location: { latitude: 40.8, longitude: -73.1 } }, 'Destination');
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'oak');
    const row = await screen.findByTestId('search-result-gym-place');
    expect(within(row).getByTestId('search-kind-icon-saved', { includeHiddenElements: true })).toBeTruthy();
    expect(within(row).getByText('Gold Gym')).toBeTruthy();
  });

  it('shows the empty state when Google finds no places', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'zzzz');
    expect(await screen.findByText('No places found')).toBeTruthy();
  });

  it('shows a retryable error when place search fails', async () => {
    mockAutocompletePlaces.mockRejectedValueOnce(new Error('offline'));
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'Stony Brook');

    expect(await screen.findByText("Couldn't load places")).toBeTruthy();
    expect(screen.queryByText(/offline/)).toBeNull();
    fireEvent.press(screen.getByTestId('search-retry'));
    expect(await screen.findByTestId('search-result-stony-brook-university')).toBeTruthy();
  });

  it('explains when place search is not configured', async () => {
    // jest.setup.js signs in as test-uid; give that account one past search.
    await recordSearch('test-uid', { id: 'penn-station', title: 'Penn Station', subtitle: 'New York, NY' });
    mockGetPlacesApiKey.mockReturnValue('');
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'Stony Brook');

    expect(screen.getByText('Place search is unavailable')).toBeTruthy();
    expect(mockAutocompletePlaces).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('search-input'), '');
    fireEvent.press(screen.getByTestId('search-result-penn-station'));
    expect(screen.getByLabelText(/^Trip (origin|destination), Penn Station$/)).toBeTruthy();
  });

  it('opens route results with the resolved place name', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'Stony Brook');
    fireEvent.press(await screen.findByTestId('search-result-stony-brook-university'));

    expect(await screen.findByTestId('route-results-view')).toBeTruthy();
    expect(screen.getByLabelText(/^Trip (origin|destination), Stony Brook University Main Campus$/)).toBeTruthy();
    expect(mockFetchPlaceDetails).toHaveBeenCalledWith(expect.objectContaining({ placeId: 'stony-brook-university' }));
  });

  it('stays on search with an error when place details fail', async () => {
    mockFetchPlaceDetails.mockRejectedValueOnce(new Error('500'));
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    fireEvent.changeText(screen.getByTestId('search-input'), 'Stony Brook');
    fireEvent.press(await screen.findByTestId('search-result-stony-brook-university'));

    expect(await screen.findByTestId('search-selection-error')).toBeTruthy();
    expect(screen.getByTestId('search-view')).toBeTruthy();
    fireEvent.press(screen.getByTestId('search-result-stony-brook-university'));
    expect(await screen.findByTestId('route-results-view')).toBeTruthy();
  });

  it("lists Pathly's stops with their lines above Google's places, and marks Google stations by kind", async () => {
    const hidden = { includeHiddenElements: true };
    const originalAutocomplete = mockAutocompletePlaces.getMockImplementation();
    mockAutocompletePlaces.mockImplementation(async ({ input }) => (input.toLowerCase().includes('jamaica')
      ? [
        { id: 'g-jamaica-station', title: 'Jamaica Station', subtitle: 'Queens, NY, USA', kind: 'rail', source: 'google' },
        { id: 'g-sutphin', title: 'Sutphin Blvd-Archer Av-JFK Airport', subtitle: 'Queens, NY, USA', kind: 'subway', source: 'google' },
        { id: 'g-jamaica-ave', title: 'Jamaica Ave', subtitle: 'Queens, NY, USA', kind: 'place', source: 'google' },
      ]
      : []));
    try {
      const screen = await renderHome();
      fireEvent.press(screen.getByTestId('search-trigger'));
      fireEvent.changeText(screen.getByTestId('search-input'), 'jamaica');
      await waitFor(() => expect(screen.getAllByTestId(/^search-result-[^r]/).map((row) => row.props.testID)).toEqual([
        'search-result-stop:lirr:15',
        'search-result-g-sutphin',
        'search-result-g-jamaica-ave',
      ]));
      // The stop: a rail icon, six of its eight branches as badges, and "+2".
      const stopRow = screen.getByTestId('search-result-stop:lirr:15');
      expect(stopRow.props.accessibilityLabel).toBe('Jamaica, LIRR station, lines BY, FR, HM, and 5 more');
      expect(within(stopRow).queryByText('LIRR station', hidden)).toBeNull();
      expect(within(stopRow).getByTestId('search-kind-icon-rail', hidden)).toBeTruthy();
      expect(within(screen.getByTestId('search-routes-stop:lirr:15', hidden)).getByLabelText('BY rail', hidden)).toBeTruthy();
      expect(within(stopRow).getByText('+2', hidden)).toBeTruthy();
      // Google's own station row carries its kind's icon and, from Pathly's stops, its lines; a plain place keeps the pin.
      expect(within(screen.getByTestId('search-result-g-sutphin')).getByTestId('search-kind-icon-subway', hidden)).toBeTruthy();
      await waitFor(() => expect(within(screen.getByTestId('search-result-g-sutphin')).getByLabelText('J train', hidden)).toBeTruthy());
      expect(screen.getByTestId('search-result-g-sutphin').props.accessibilityLabel).toBe('Sutphin Blvd-Archer Av-JFK Airport, MTA Subway station, lines E, J, Z');
      expect(within(screen.getByTestId('search-result-g-jamaica-ave')).getByTestId('search-kind-icon-place', hidden)).toBeTruthy();

      // Picking the stop needs no details request, and plans to the stop itself.
      mockFetchPlaceDetails.mockClear();
      fireEvent.press(stopRow);
      expect(await screen.findByTestId('route-results-view')).toBeTruthy();
      expect(screen.getByLabelText(/^Trip (origin|destination), Jamaica$/)).toBeTruthy();
      expect(mockFetchPlaceDetails).not.toHaveBeenCalled();

      // Its recent row keeps the icon and badges.
      fireEvent.press(screen.getByTestId('results-back'));
      fireEvent.press(screen.getByLabelText('Back from search'));
      fireEvent.press(screen.getByTestId('search-trigger'));
      fireEvent.changeText(screen.getByTestId('search-input'), '');
      const recent = await screen.findByTestId('search-result-stop:lirr:15');
      expect(within(recent).getByTestId('search-kind-icon-rail', hidden)).toBeTruthy();
      expect(within(recent).getByText('+2', hidden)).toBeTruthy();

      // Typing again: the matching recent comes first (once), above stops and Google places.
      fireEvent.changeText(screen.getByTestId('search-input'), 'jamaica');
      expect(screen.getAllByTestId(/^search-result-[^r]/)[0]!.props.accessibilityLabel).toMatch(/^Jamaica, LIRR station/);
      await waitFor(() => expect(screen.getByTestId('search-result-g-jamaica-ave')).toBeTruthy());
      expect(screen.getAllByTestId('search-result-stop:lirr:15')).toHaveLength(1);
      // A non-matching query leaves recents out.
      fireEvent.changeText(screen.getByTestId('search-input'), 'sutphin');
      expect(screen.queryByTestId('search-result-stop:lirr:15')).toBeNull();
    } finally {
      mockAutocompletePlaces.mockImplementation(originalAutocomplete);
    }
  });

  it('lists picked places first under Recent and reopens them without a Places request', async () => {
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    await pickPlace(screen, '123 Terry Rd', 'terry-road-smithtown');
    fireEvent.press(screen.getByTestId('results-back'));
    fireEvent.press(screen.getByLabelText('Back from search'));
    fireEvent.press(screen.getByTestId('search-trigger'));

    const recentRows = screen.getAllByTestId(/^search-result-/);
    expect(recentRows[0].props.testID).toBe('search-result-terry-road-smithtown');
    expect(within(recentRows[0]).getByText('clock-fill', { includeHiddenElements: true })).toBeTruthy();
    mockAutocompletePlaces.mockClear();
    mockFetchPlaceDetails.mockClear();
    fireEvent.press(recentRows[0]);
    expect(screen.getByLabelText(/^Trip (origin|destination), 123 Terry Rd$/)).toBeTruthy();
    expect(mockAutocompletePlaces).not.toHaveBeenCalled();
    expect(mockFetchPlaceDetails).not.toHaveBeenCalled();
  });

  it('removes a recent search from the account history', async () => {
    await recordSearch('test-uid', { id: 'penn-station', title: 'Penn Station', subtitle: 'New York, NY' });
    await recordSearch('test-uid', { id: 'times-square', title: 'Times Square', subtitle: 'Manhattan, NY' });
    const screen = await renderHome();
    fireEvent.press(screen.getByTestId('search-trigger'));
    expect(screen.getAllByTestId(/^search-result-/).map((row) => row.props.testID)).toEqual(['search-result-times-square', 'search-result-penn-station']);

    fireEvent.press(screen.getByLabelText('Remove Times Square from recent searches'));
    expect(screen.queryByTestId('search-result-times-square')).toBeNull();
    expect(screen.getByTestId('search-result-penn-station')).toBeTruthy();

    // It stays gone after leaving and reopening search, and the last one hides the section.
    fireEvent.press(screen.getByLabelText('Back from search'));
    fireEvent.press(screen.getByTestId('search-trigger'));
    expect(screen.queryByTestId('search-result-times-square')).toBeNull();
    fireEvent.press(screen.getByTestId('search-recent-remove-penn-station'));
    expect(screen.queryByText('Recent')).toBeNull();
  });
});
