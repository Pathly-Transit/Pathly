import { useAppTestHooks, cardIdFor, PJ_CARD, renderHome } from './support/appHarness';
import { act, fireEvent, render, waitFor, within, type RenderResult } from '@testing-library/react-native';
import { mapLandColor } from '../src/map/mapStyle';
import { fadedOver } from '../src/map/mapTypes';
import { httpsCallable } from 'firebase/functions';
import * as Location from 'expo-location';
import { StyleSheet } from 'react-native';
import { RouteDetailView } from '../src/components/RouteDetailView';
import { AppSettingsProvider } from '../src/theme/AppSettings';
import { clearRouteTransfersCache } from '../src/data/routeGeometry';
import { STATION_TRANSFERS } from '../src/data/stationTransfers';
import { routeById } from '../src/data/transit';
import { lightColors } from '../src/theme/colors';

describe('App: route detail', () => {
  useAppTestHooks();

  describe('Port Jefferson route detail', () => {
    const hidden = { includeHiddenElements: true };
    // jest.setup.js's httpsCallable mock creates one jest.fn per backend function at import time.
    const callable = (name: string) => {
      const index = (httpsCallable as jest.Mock).mock.calls.findIndex((call) => call[1] === name);
      return (httpsCallable as jest.Mock).mock.results[index]!.value as jest.Mock;
    };
    // The mocked route-10 geometry lists stations in travel order with stopId = their index:
    // westbound (GTFS direction 1) Port Jefferson '0', Stony Brook '1', … Penn Station '21';
    // eastbound (direction 0) Penn Station '0', … Stony Brook '20', Port Jefferson '21'.
    const STONY_BROOK = { direction1: { stopId: '1', name: 'Stony Brook', headsign: null }, direction0: { stopId: '20', name: 'Stony Brook', headsign: null } };
    const NOW = new Date(2024, 0, 1, 10, 0, 0).getTime();
    const vehicle = (tripId: string, directionId: number, ageSeconds: number) => ({
      tripId, directionId, lat: 40.89, lon: -73.09, timestamp: (NOW - ageSeconds * 1000) / 1000,
    });
    const respondWithVehicles = (vehicles: ReturnType<typeof vehicle>[]) => {
      callable('getRouteLiveStatus').mockImplementation((request: { routeId: string }) => Promise.resolve({
        data: {
          routeId: request.routeId,
          routeName: 'Mock Route',
          vehicles,
          stopPredictions: {
            towardDirection1: [{ minutes: 4, live: true, peakOffpeak: null }],
            towardDirection0: [{ minutes: 18, live: false, peakOffpeak: null }],
          },
        },
      }));
    };
    let nearestDefault: ((...args: unknown[]) => unknown) | undefined;
    let liveDefault: ((...args: unknown[]) => unknown) | undefined;

    beforeEach(() => {
      nearestDefault = callable('getNearestRouteStop').getMockImplementation();
      liveDefault = callable('getRouteLiveStatus').getMockImplementation();
      callable('getNearestRouteStop').mockImplementation(() => Promise.resolve({ data: { distanceMeters: 120, ...STONY_BROOK } }));
    });

    afterEach(() => {
      callable('getNearestRouteStop').mockImplementation(nearestDefault);
      callable('getRouteLiveStatus').mockImplementation(liveDefault);
    });

    /** Opens the Port Jefferson Branch and waits for live data, nearest stop, and geometry. */
    const openPortJefferson = async () => {
      const screen = await renderHome();
      fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
      await screen.findByLabelText('4 minutes, live GPS prediction');
      await screen.findByTestId('route-map', hidden);
      await screen.findByLabelText(/^Stony Brook, nearest to you, departs /);
      return screen;
    };
    const rows = (screen: RenderResult) => screen.getAllByLabelText(/, (nearest to you, )?(departs|arrives) /).map((row) => row.props.accessibilityLabel.split(',')[0]);

    it('shows service alerts only for routes with an advisory', async () => {
      const screen = await openPortJefferson();
      expect(screen.queryByTestId('service-alerts')).toBeNull();
      expect(screen.queryByText('No delays')).toBeNull();
      screen.unmount();

      // Alerts are still placeholder data, and only the demo S1 route carries an advisory (nearby
      // discovery always reports "No delays"), so render its detail page directly.
      const s1 = render(
        <AppSettingsProvider>
          <RouteDetailView isFavorite={false} onBack={jest.fn()} onToggleFavorite={jest.fn()} route={routeById.s1} />
        </AppSettingsProvider>,
      );
      expect(within(s1.getByTestId('service-alerts')).getByText('Service advisory')).toBeTruthy();
      expect(s1.queryByText(routeById.s1.alert)).toBeNull();
      fireEvent.press(s1.getByTestId('service-alerts'));
      expect(within(s1.getByTestId('service-alerts-list')).getByText(routeById.s1.alert)).toBeTruthy();
      await act(async () => {}); // settle the route's geometry fetch
    });

    it("opens a tapped stop's sheet with only its transfers, not this line's times", async () => {
      const screen = await openPortJefferson();
      const live = callable('getRouteLiveStatus');
      live.mockClear();
      fireEvent.press(screen.getByTestId('stop-row-0'));
      expect(await screen.findByTestId('transfers-sheet')).toBeTruthy();
      expect(screen.queryByText(/times from this stop/)).toBeNull();
      // Nothing re-anchors the line at the tapped stop.
      expect(live.mock.calls.some(([request]) => request.lat === 40.89)).toBe(false);
      fireEvent.press(screen.getByTestId('transfers-sheet-close'));
      await waitFor(() => expect(screen.queryByTestId('transfers-sheet')).toBeNull());
    });

    it("opens a transfer badge's line from the stop's sheet", async () => {
      const transfers = callable('getRouteTransfers');
      const describeLine = callable('describeTransitRoute');
      transfers.mockImplementationOnce(() => Promise.resolve({
        data: { transfers: { '1': [{ agencyId: 'suffolk', agencyDisplayName: 'Suffolk County Transit', routeId: '51', shortName: '51', color: '#0454A2' }] } },
      }));
      const screen = await openPortJefferson();
      // The row's badge is a label; tapping the stop opens its sheet, where badges are buttons.
      await screen.findByTestId('route-transfer-Stony Brook-51');
      expect(screen.queryByLabelText('Open Suffolk County Transit 51 at Stony Brook')).toBeNull();
      fireEvent.press(screen.getByTestId('stop-row-0'));
      fireEvent.press(await screen.findByLabelText('Open Suffolk County Transit 51 at Stony Brook'));
      await waitFor(() => expect(describeLine).toHaveBeenCalledWith(expect.objectContaining({ agencyId: 'suffolk', routeId: '51', lat: 40.89, lon: expect.closeTo(-73.09, 6) })));
      // The mock describes the PJ Branch, so the page that opens is a fresh copy, and Back returns.
      await waitFor(() => expect(screen.queryByTestId('transfers-sheet')).toBeNull());
      fireEvent.press(screen.getByTestId('route-back'));
      await screen.findByTestId('route-transfer-Stony Brook-51');
      clearRouteTransfersCache();
    });

    it('lists route stops by name and time only, with a filled Scheduled pill', async () => {
      const screen = await openPortJefferson();
      for (const caption of ['Departs', 'Scheduled stop', 'Final stop', 'Nearest to you']) {
        expect(screen.queryByText(caption)).toBeNull();
      }
      expect(screen.getByLabelText(/^Penn Station, arrives /)).toBeTruthy();
      // The divider runs under the name and the time together.
      const pennBody = within(screen.getByLabelText(/^Penn Station, arrives /)).getByTestId('stop-row-body-Penn Station', hidden);
      expect(StyleSheet.flatten(pennBody.props.style)).toMatchObject({ borderBottomWidth: 1, flexDirection: 'row' });
      expect(within(pennBody).getByText('Penn Station', hidden)).toBeTruthy();
      expect(within(pennBody).getByText(/^\d{1,2}:\d{2} [AP]M$/, hidden)).toBeTruthy();

      // The mocked scheduled departure is in the other direction; only the active direction's tiles render.
      fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
      const pill = StyleSheet.flatten(screen.getAllByTestId('route-prediction-scheduled', hidden)[0]!.props.style);
      expect(pill.backgroundColor).toBe(lightColors.mutedInk);
      expect(pill.color).toBe(lightColors.surface);
      expect(pill.borderRadius).toBeGreaterThan(0);
    });

    it('marks stops with white dots in the route color and emphasizes the nearest one', async () => {
      const screen = await openPortJefferson();
      const routeLine = screen.getByTestId('route-line', hidden);
      expect(routeLine.props.color).toBe(routeById.ronkonkoma.color);
      // Follows the backend's real shape path (mocked as 3 points per hop), not one straight
      // segment per stop pair. Westbound, the rider's Stony Brook is the second stop: the hop
      // behind it is faint, and the rest of the line ahead is full strength.
      const behindLine = screen.getByTestId('route-line-behind', hidden);
      expect(behindLine.props.color).toBe(`${routeById.ronkonkoma.color}59`);
      expect(behindLine.props.coordinates).toHaveLength(3 + 1);
      expect(routeLine.props.coordinates).toHaveLength((routeById.ronkonkoma.stops!.length - 2) * 3 + 1);
      expect(routeLine.props.coordinates[0]).toEqual(behindLine.props.coordinates[3]);

      const stops = screen.getAllByTestId(/^route-stop-/, hidden);
      expect(stops).toHaveLength(22);
      for (const stop of stops) {
        const name = stop.props.testID.replace('route-stop-', '');
        const dot = StyleSheet.flatten(stop.props.style);
        // Westbound from Stony Brook, Port Jefferson is behind the rider: its outline is the faded
        // line's color, solid (a see-through ring over the see-through line would look darker).
        expect(dot).toMatchObject(name === 'Stony Brook'
          ? { backgroundColor: '#FFFFFF', borderColor: routeById.ronkonkoma.color }
          : { backgroundColor: '#FFFFFF', borderColor: name === 'Port Jefferson' ? fadedOver(routeById.ronkonkoma.color, mapLandColor(false), 0.35) : routeById.ronkonkoma.color });
        // Ordinary stops are exactly as wide as the line, so they don't bulge out of it; the rider's is bigger.
        if (name === 'Stony Brook') expect(dot.width).toBeGreaterThan(routeLine.props.width);
        else expect(dot.width).toBe(routeLine.props.width);
      }
      // Opens zoomed on the rider's nearest station (mocked geometry places Stony Brook at 40.89, -73.09).
      const camera = screen.getByTestId('route-map', hidden).props.initialCamera;
      expect(camera.center.latitude).toBeCloseTo(40.89);
      expect(camera.center.longitude).toBeCloseTo(-73.09);
      expect(camera.zoom).toBe(13);
    });

    it('names the train in big text over the map, letting gestures through', async () => {
      const screen = await openPortJefferson();
      const badge = screen.getByTestId('route-detail-badge', hidden);
      expect(badge.props.accessibilityLabel).toBe('PJ train');
      expect(within(badge).getByText('PJ', hidden)).toBeTruthy();
      expect(within(badge).queryByText(/Port Jefferson/, hidden)).toBeNull();
      expect(screen.getByTestId('map-label-glow', hidden)).toBeTruthy();
      // Inside an overlay that ignores touches.
      let overlay = badge.parent;
      while (overlay && overlay.props.pointerEvents === undefined) overlay = overlay.parent;
      expect(overlay?.props.pointerEvents).toBe('none');
    });

    it("points an arrow beside the line past the rider's stop, and the line turns full strength right at the stop", async () => {
      const screen = await openPortJefferson();
      // The arrow sits along the line ahead of the stop, not on Stony Brook itself.
      const arrow = screen.getByTestId('route-direction-arrow', hidden);
      expect(arrow.props.coordinate.latitude).not.toBeCloseTo(40.89, 4);
      // Turned to the line's bearing on the ground, so it turns with the map.
      expect(typeof arrow.props.rotation).toBe('number');
      // The faint part ends, and the full part starts, at Stony Brook itself (mocked at 40.89, -73.09).
      const ahead = screen.getByTestId('route-line', hidden).props.coordinates;
      const behind = screen.getByTestId('route-line-behind', hidden).props.coordinates;
      expect(ahead[0].latitude).toBeCloseTo(40.89, 6);
      expect(ahead[0].longitude).toBeCloseTo(-73.09, 6);
      expect(behind.at(-1)).toEqual(ahead[0]);
    });

    it('lets only the live route map take gestures through the scrolling page', async () => {
      const screen = await openPortJefferson();
      const routeScroll = screen.getByTestId('route-detail-scroll');
      // The live map rides inside the scroller, pinned, so the page itself still scrolls on Android.
      expect(within(routeScroll).getByTestId('route-detail-map')).toBeTruthy();
      expect(routeScroll.props.pointerEvents).toBe('auto');
      expect(routeScroll.props.stickyHeaderIndices).toEqual([0]);
      fireEvent.press(screen.getByTestId('route-back'));

      fireEvent.press(await screen.findByTestId(`route-card-${cardIdFor(routeById.s1)}-primary`));
      await screen.findByTestId('route-map', hidden);
      fireEvent.press(screen.getByTestId('route-back'));

    });

    it('GO opens a guided ride from the rider\'s stop, picks where to get off, and is followed on that page', async () => {
      const screen = await openPortJefferson();
      fireEvent.press(screen.getByTestId('route-go'));
      const guide = await screen.findByTestId(`ride-guide-${PJ_CARD}`);
      expect(guide).toBeTruthy();
      // GO already started it: END instead of a second GO, and the trip still ends at the destination card.
      expect(await screen.findByTestId('ride-guide-end')).toBeTruthy();
      expect(screen.queryByTestId('ride-guide-go')).toBeNull();
      expect(screen.queryByTestId('ride-guide-now')).toBeNull();
      expect(screen.getByTestId('ride-guide-stop-picked')).toHaveTextContent('Penn Station');
      expect(screen.getByTestId('ride-guide-arrival')).toHaveTextContent(/Penn Station/);
      // Laid out like Trip Details: leave within, times, the one ride.
      expect(screen.getByTestId('ride-guide-leave-within')).toHaveTextContent(/Leave (within \d+ min|now)/);
      expect(screen.getByTestId('ride-guide-leave-time')).toBeTruthy();
      expect(screen.getByTestId('ride-guide-step-0')).toBeTruthy();
      expect(screen.queryByTestId('ride-guide-step-1')).toBeNull();
      // Every stop after the rider's, in a popup, the end of the line picked until they choose.
      fireEvent.press(screen.getByTestId('ride-guide-stop-picker'));
      const stops = screen.getAllByTestId(/^ride-guide-stop-\d+$/);
      expect(stops).toHaveLength(20);
      expect(stops[0]!.props.accessibilityLabel).not.toMatch(/^Stony Brook/);
      expect(stops.at(-1)!.props.accessibilityState).toEqual({ selected: true });
      expect(stops.at(-1)!.props.accessibilityLabel).toMatch(/^Penn Station, arrive about /);

      fireEvent.press(stops[2]!);
      fireEvent.press(screen.getByTestId('ride-guide-stop-picker'));
      const picked = screen.getByTestId('ride-guide-stop-3');
      expect(picked.props.accessibilityState).toEqual({ selected: true });
      const pickedName = picked.props.accessibilityLabel.split(',')[0];
      const pickedTime = screen.getByTestId('ride-guide-stop-time-3').props.children;
      fireEvent.press(screen.getByTestId('ride-guide-stops-close'));
      expect(screen.getByTestId('ride-guide-arrive-time')).toHaveTextContent(pickedTime);
      // The live trip moves to the new stop without asking, and the page stays.
      expect(pickedName).toBeTruthy();
      await act(async () => {});
      expect(screen.queryByTestId('replace-active-trip-confirm')).toBeNull();
      expect(screen.getByTestId('ride-guide-end')).toBeTruthy();
      expect(screen.queryByTestId('active-trip-detail')).toBeNull();

      fireEvent.press(screen.getByTestId('ride-guide-end'));
      fireEvent.press(screen.getByTestId('ride-guide-end-confirm-confirm'));
      expect(await screen.findByTestId('route-go')).toBeTruthy();
    });

    it("GO's ride, once under way, goes back Home", async () => {
      const screen = await openPortJefferson();
      fireEvent.press(screen.getByTestId('route-go'));
      await screen.findByTestId(`ride-guide-${PJ_CARD}`);
      await screen.findByTestId('ride-guide-end');
      fireEvent.press(screen.getByTestId('ride-guide-back'));
      expect(await screen.findByTestId('resume-active-trip')).toBeTruthy();
      expect(screen.queryByTestId(`ride-guide-${PJ_CARD}`)).toBeNull();
    });

    it("starts the stop list at the rider's station and runs to the end of the selected direction", async () => {
      const screen = await openPortJefferson();
      expect(rows(screen)[0]).toBe('Stony Brook');
      expect(rows(screen).at(-1)).toBe('Penn Station');
      expect(rows(screen)).not.toContain('Port Jefferson');
      expect(rows(screen)).toHaveLength(21);

      fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
      await waitFor(() => expect(rows(screen)).toEqual(['Stony Brook', 'Port Jefferson']));
    });

    it('opens every transfer at a station from its +N count', async () => {
      const screen = await openPortJefferson();
      const jamaicaOtherModes = STATION_TRANSFERS.Jamaica!.filter((transfer) => transfer.agency !== 'LIRR');
      expect(screen.queryByTestId('transfers-sheet')).toBeNull();

      fireEvent.press(screen.getByTestId('stop-transfers-more-Jamaica', hidden));
      const sheet = within(await screen.findByTestId('transfers-sheet'));
      expect(screen.getByTestId('transfers-sheet-title').props.children).toBe('Jamaica');
      // Every transfer, including the ones hidden from the row, grouped under its mode.
      expect(sheet.getAllByTestId(/^transfers-sheet-chip-/)).toHaveLength(jamaicaOtherModes.length);
      for (const mode of ['subway', 'bus'] as const) {
        const group = within(screen.getByTestId(`transfers-sheet-${mode}`));
        for (const transfer of jamaicaOtherModes.filter((item) => item.mode === mode)) {
          expect(group.getByTestId(`transfers-sheet-chip-${transfer.name}`)).toBeTruthy();
        }
      }
      expect(sheet.getByText('Subway')).toBeTruthy();
      expect(sheet.getByText('Bus')).toBeTruthy();
      // All at once: each mode's badges wrap onto more rows, none cut off past the side.
      for (const mode of ['subway', 'bus'] as const) {
        const chips = StyleSheet.flatten(screen.getByTestId(`transfers-sheet-chips-${mode}`).props.style);
        expect(chips.flexWrap).toBe('wrap');
        expect(chips.overflow).not.toBe('hidden');
      }

      fireEvent.press(screen.getByTestId('transfers-sheet-close'));
      expect(screen.queryByTestId('transfers-sheet')).toBeNull();
      // Still on the same route detail.
      expect(screen.getByTestId('route-detail-destination').props.children).toBe('Penn Station');
    });

    it('shows transfer chips per station, capped with a +N count', async () => {
      const screen = await openPortJefferson();
      const smithtown = screen.getByTestId('route-transfer-Smithtown-56', hidden);
      expect(within(smithtown).getByText('56', hidden)).toBeTruthy();
      expect(screen.getByLabelText(/^Smithtown, arrives .*, transfers: (.*, )?56(,|$)/)).toBeTruthy();

      // Other LIRR branches aren't listed on an LIRR route; subway and bus connections are.
      const jamaicaOtherModes = STATION_TRANSFERS.Jamaica!.filter((transfer) => transfer.agency !== 'LIRR');
      const jamaica = within(screen.getByTestId('stop-transfers-Jamaica', hidden));
      const chips = jamaica.getAllByTestId(/^route-transfer-Jamaica-/, hidden);
      expect(chips).toHaveLength(6);
      for (const branch of STATION_TRANSFERS.Jamaica!.filter((transfer) => transfer.agency === 'LIRR')) {
        expect(screen.queryByTestId(`route-transfer-Jamaica-${branch.name}`, hidden)).toBeNull();
      }
      expect(screen.getByTestId('route-transfer-Jamaica-E', hidden)).toBeTruthy();
      expect(within(screen.getByTestId('stop-transfers-more-Jamaica', hidden)).getByText(`+${jamaicaOtherModes.length - 6}`, hidden)).toBeTruthy();
      // No fare row on route detail (any route).
      expect(screen.queryByTestId('route-fare')).toBeNull();
      expect(screen.queryByTestId('stop-transfers-St. James', hidden)).toBeNull();
    });

    it('centers the live map on the rider from the location button', async () => {
      const screen = await openPortJefferson();
      const map = () => screen.getByTestId('route-map', hidden);

      const permissionRequests = (Location.requestForegroundPermissionsAsync as jest.Mock).mock.calls.length;
      fireEvent.press(screen.getByTestId('route-location'));
      // Pressing refreshes the rider's location (a fresh permission check + fix), like the home button.
      expect((Location.requestForegroundPermissionsAsync as jest.Mock).mock.calls.length).toBe(permissionRequests + 1);
      expect(screen.getByTestId('route-location').props.accessibilityState).toEqual({ selected: true });
      fireEvent(map(), 'userGesture');
      expect(screen.getByTestId('route-location').props.accessibilityState).toEqual({ selected: false });
      await act(async () => {}); // settle the location refresh
    });

    it('has no Fit route button, only Save and Locate', async () => {
      const screen = await openPortJefferson();
      expect(screen.queryByTestId('route-overview')).toBeNull();
      expect(screen.getByTestId('route-favorite')).toBeTruthy();
      expect(screen.getByTestId('route-location')).toBeTruthy();
    });

    it('shows three fixed-width tiles with clock times for long waits and faint scheduled tiles', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(NOW);
      try {
        callable('getRouteLiveStatus').mockImplementation((request: { routeId: string }) => Promise.resolve({
          data: {
            routeId: request.routeId,
            routeName: 'Mock Route',
            vehicles: [],
            stopPredictions: {
              towardDirection1: [{ minutes: 0, live: true, peakOffpeak: null }, { minutes: 30, live: false, peakOffpeak: null }, { minutes: 124, live: false, peakOffpeak: null }],
              towardDirection0: [{ minutes: 18, live: false, peakOffpeak: null }],
            },
          },
        }));
        const screen = await renderHome();
        fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
        await screen.findByLabelText('0 minutes, live GPS prediction');
        expect(screen.queryByText('Due')).toBeNull();
        expect(screen.getByLabelText('30 minutes, scheduled time')).toBeTruthy();
        // 10:00 AM + 124 min reads as a clock time.
        expect(screen.getByLabelText('at 12:04 PM, scheduled time')).toBeTruthy();

        const tiles = [0, 1, 2].map((index) => StyleSheet.flatten(screen.getByTestId(`route-prediction-0-${index}`).props.style));
        const widths = new Set(tiles.map((tile) => tile.width));
        expect(widths.size).toBe(1);
        // Filled with the route color, no outline: solid for the picked tile, light for the rest.
        expect(tiles[0]!.borderWidth).toBeUndefined();
        expect(tiles[0]!.backgroundColor).toBe(routeById.ronkonkoma.color);
        expect(tiles[2]!.backgroundColor).toMatch(new RegExp(`^${routeById.ronkonkoma.color}[0-9A-F]{2}$`, 'i'));
        expect(tiles[0]!.opacity ?? 1).toBe(1);
        expect(tiles[1]!.opacity).toBeLessThan(1);
        // A direction with a single departure keeps the same fixed width rather than filling the row.
        fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
        expect(StyleSheet.flatten(screen.getByTestId('route-prediction-1-0').props.style).width).toBe(tiles[0]!.width);
      } finally {
        jest.useRealTimers();
      }
    });

    it('scrolls up to six departures with a More departures card, separate from the direction swipe', async () => {
      const departures = (count: number) => Array.from({ length: count }, (_, index) => ({ minutes: 3 + index * 7, live: index === 0, peakOffpeak: null }));
      callable('getRouteLiveStatus').mockImplementation((request: { routeId: string }) => Promise.resolve({
        data: { routeId: request.routeId, routeName: 'Mock Route', vehicles: [], stopPredictions: { towardDirection1: departures(7), towardDirection0: departures(2) } },
      }));
      const screen = await renderHome();
      fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));
      await screen.findByLabelText('3 minutes, live GPS prediction');

      // Six tiles at most, then the More card as the row's last item.
      const tiles = screen.getByTestId('route-predictions-scroll');
      expect([0, 1, 2, 3, 4, 5].every((index) => screen.queryByTestId(`route-prediction-0-${index}`))).toBe(true);
      expect(screen.queryByTestId('route-prediction-0-6')).toBeNull();
      const tileIds = within(tiles).getAllByRole('button').map((tile) => tile.props.testID);
      expect(tileIds[tileIds.length - 1]).toBe('route-more-departures');

      // Tall, narrow tiles with a big number: about three and a half across, so the next one peeks in.
      const tileStyle = StyleSheet.flatten(screen.getByTestId('route-prediction-0-0').props.style);
      const tileWidth = tileStyle.width;
      expect(tileStyle.minHeight).toBeGreaterThan(tileWidth);
      expect(StyleSheet.flatten(within(screen.getByTestId('route-prediction-0-0')).getByText('3').props.style).fontSize).toBeGreaterThanOrEqual(40);
      // At least three and a half fit across, so the next tile always peeks in.
      const rowWidth = Math.min(750, 540) - 36; // jest's window is 750 pt wide
      expect(tileWidth * 3.5 + 8 * 3).toBeLessThanOrEqual(rowWidth);

      // The direction switch sits above (not inside) the tiles.
      let headingRow = screen.getByTestId('route-detail-destination').parent;
      while (headingRow && within(headingRow).queryAllByLabelText(/^Show .* predictions$/).length === 0) headingRow = headingRow.parent;
      expect(within(headingRow!).queryByTestId('route-predictions-scroll')).toBeNull();

      // Scrolling the tiles keeps the direction.
      fireEvent.scroll(tiles, { nativeEvent: { contentOffset: { x: 240, y: 0 } } });
      expect(screen.getByTestId('route-detail-destination').props.children).toBe('Penn Station');

      // Picking the other side of the switch changes direction; the tiles follow, and a short list still ends with More.
      fireEvent.press(screen.getByTestId('route-direction-switch-1'));
      expect(screen.getByTestId('route-detail-destination').props.children).toBe('Port Jefferson');
      expect(screen.getAllByLabelText(/^Show .* predictions$/)[1]!.props.accessibilityState).toEqual({ selected: true });
      expect(screen.getByTestId('route-prediction-1-1')).toBeTruthy();
      expect(screen.queryByTestId('route-prediction-1-2')).toBeNull();
      expect(screen.queryByTestId('route-prediction-0-0')).toBeNull();
      expect(screen.getByTestId('route-more-departures')).toBeTruthy();
    });

    it('opens every upcoming departure from More departures and returns to the same direction', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(NOW);
      try {
        const screen = await openPortJefferson();
        // Switch to the second direction (Port Jefferson) before opening the list.
        fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
        fireEvent.press(screen.getByTestId('route-more-departures'));

        expect(await screen.findByTestId('departures-view')).toBeTruthy();
        expect(screen.getByTestId('departures-destination').props.children).toBe('Port Jefferson');
        expect(screen.getByTestId('departures-stop').props.children).toBe('From Stony Brook');
        // Eastbound is GTFS direction 0 from the rider's nearest Stony Brook stop.
        expect(callable('getStopDepartures')).toHaveBeenLastCalledWith(expect.objectContaining({ routeId: '10', direction1StopId: '1', direction0StopId: '20', directionId: 0 }));
        await screen.findByTestId('departure-row-2');
        expect(screen.getByLabelText('10:04 AM, in 4 min, live GPS prediction')).toBeTruthy();
        expect(screen.getByLabelText('10:34 AM, in 34 min, scheduled time')).toBeTruthy();
        expect(screen.getByLabelText('11:35 AM, in 1 h 35 min, scheduled time')).toBeTruthy();

        fireEvent.press(screen.getByTestId('departures-back'));
        expect(await screen.findByTestId('route-detail-destination')).toBeTruthy();
        expect(screen.getByTestId('route-detail-destination').props.children).toBe('Port Jefferson');
      } finally {
        jest.useRealTimers();
      }
    });

    it('says departures are unavailable when the full list cannot load', async () => {
      callable('getStopDepartures').mockImplementationOnce(() => Promise.reject(new Error('offline')));
      const screen = await openPortJefferson();
      fireEvent.press(screen.getByTestId('route-more-departures'));
      expect(await screen.findByTestId('departures-unavailable')).toBeTruthy();
      expect(screen.getByText('Departures unavailable right now.')).toBeTruthy();
    });

    it('keeps route stop timing and live provenance accessible', async () => {
      // Route stops are projected onto the actual current time, so the clock is pinned here.
      jest.useFakeTimers();
      jest.setSystemTime(NOW);
      try {
        const screen = await openPortJefferson();
        expect(screen.getByLabelText('4 minutes, live GPS prediction')).toBeTruthy();
        // Westbound starts at the rider's nearest station (Stony Brook), which leaves in the first
        // prediction's 4 min; Penn Station is 111 min of real schedule later.
        expect(screen.getByLabelText(/^Stony Brook, nearest to you, departs 10:04 AM, transfers: /)).toBeTruthy();
        expect(screen.getByLabelText(/^Penn Station, arrives 11:55 AM, transfers: /)).toBeTruthy();
        expect(routeById.ronkonkoma.stops).toHaveLength(22);
        fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
        expect(screen.getByLabelText('18 minutes, scheduled time')).toBeTruthy();
      } finally {
        jest.useRealTimers();
      }
    });

    describe('live vehicles', () => {
      beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(NOW);
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('asks for departures from the nearest station in each direction', async () => {
        respondWithVehicles([]);
        await openPortJefferson();
        expect(callable('getRouteLiveStatus')).toHaveBeenCalledWith(expect.objectContaining({ routeId: '10', direction1StopId: '1', direction0StopId: '20' }));
      });

      it('shows only vehicles going the selected direction', async () => {
        // ronkonkoma's directions[0] is GTFS direction_id 1 (liveSource.direction1Index = 0).
        respondWithVehicles([vehicle('west', 1, 5), vehicle('east', 0, 5)]);
        const screen = await openPortJefferson();
        await screen.findByTestId('route-vehicle-west', hidden);
        expect(screen.queryByTestId('route-vehicle-east', hidden)).toBeNull();

        fireEvent.press(screen.getAllByLabelText(/^Show .* predictions$/)[1]!);
        expect(await screen.findByTestId('route-vehicle-east', hidden)).toBeTruthy();
        expect(screen.queryByTestId('route-vehicle-west', hidden)).toBeNull();
      });

      it("counts each vehicle's GPS age up every second and hides stale ones", async () => {
        respondWithVehicles([vehicle('fresh', 1, 3), vehicle('stale', 1, 6 * 60)]);
        const screen = await openPortJefferson();
        const age = () => screen.getByTestId('route-vehicle-age-fresh', hidden).props.children;
        await screen.findByTestId('route-vehicle-age-fresh', hidden);
        const start = Number.parseInt(age(), 10);
        expect(screen.queryByTestId('route-vehicle-stale', hidden)).toBeNull();

        // A borderless white circle with a shadow, and a borderless route-color age badge with white text.
        const color = routeById.ronkonkoma.color;
        const badge = StyleSheet.flatten(screen.getByTestId('route-vehicle-badge-fresh', hidden).props.style);
        expect(badge).toMatchObject({ backgroundColor: '#FFFFFF' });
        expect(badge.borderWidth ?? 0).toBe(0);
        expect(badge.shadowOpacity).toBeGreaterThan(0);
        expect(badge.borderRadius).toBe(badge.width / 2);
        const ageBadge = StyleSheet.flatten(screen.getByTestId('route-vehicle-age-badge-fresh', hidden).props.style);
        expect(ageBadge.backgroundColor).toBe(color);
        expect(ageBadge.borderWidth ?? 0).toBe(0);
        expect(StyleSheet.flatten(screen.getByTestId('route-vehicle-age-fresh', hidden).props.style).color).toBe('#FFFFFF');

        act(() => jest.advanceTimersByTime(2000));
        expect(age()).toBe(`${start + 2}s`);
        act(() => jest.advanceTimersByTime(60_000));
        expect(age()).toBe('1m');
      });
    });
  });
  it('keeps the route map fixed while the page and its map controls scroll', async () => {
    const screen = await renderHome();
    fireEvent.press(await screen.findByTestId(`route-card-${PJ_CARD}-primary`));

    const routeScroll = screen.getByTestId('route-detail-scroll');
    // The same grip as Home's sheet: tapping it expands the sheet, tapping again collapses it.
    expect(screen.getByTestId('route-sheet-handle')).toBeTruthy();
    expect(screen.queryByTestId('route-sheet-anchor')).toBeNull();
    expect(routeScroll.props.bounces).toBe(false);
    expect(routeScroll.props.overScrollMode).toBe('never');
    expect(within(routeScroll).queryByTestId('route-detail-map')).toBeNull();
    expect(screen.getByTestId('route-detail-map')).toBeTruthy();
    expect(within(routeScroll).getByTestId('route-favorite')).toBeTruthy();
    expect(screen.queryByTestId('route-pin')).toBeNull();
    expect(within(routeScroll).getByTestId('route-back')).toBeTruthy();
    expect(screen.queryByTestId(`route-detail-${PJ_CARD}-header`)).toBeNull();
    expect(within(routeScroll).getByTestId('route-detail-content')).toBeTruthy();
    expect(screen.getByTestId('route-back')).toBeTruthy();
    // Locate sits on the live map (bottom right), not with the controls that scroll away.
    expect(within(routeScroll).queryByTestId('route-location')).toBeNull();
    expect(screen.getByTestId('route-favorite')).toBeTruthy();

    fireEvent.scroll(routeScroll, { nativeEvent: { contentOffset: { y: 140 } } });
    fireEvent.scroll(routeScroll, { nativeEvent: { contentOffset: { y: 280 } } });
    fireEvent.scroll(routeScroll, { nativeEvent: { contentOffset: { y: 0 } } });

    fireEvent.press(screen.getByTestId('route-direction-switch-1'));
    expect(screen.getByTestId('route-detail-destination').props.children).toBe('Port Jefferson');
    expect(screen.queryByText('Eastbound to Port Jefferson')).toBeNull();
  });
});
