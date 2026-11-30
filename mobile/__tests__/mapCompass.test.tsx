import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import mockSafeAreaContext from 'react-native-safe-area-context/jest/mock';

import { MapCompassButton } from '../src/components/MapCompassButton';
import { createMapBearing, isTurned, MapBearingContext } from '../src/map/mapBearing';
import { AppSettingsProvider } from '../src/theme/AppSettings';

jest.mock('react-native-safe-area-context', () => mockSafeAreaContext);

describe('the compass', () => {
  it('comes with the map turned, turns it back, and goes at north', async () => {
    const bearing = createMapBearing();
    const reset = jest.fn(() => bearing.set(0));
    bearing.setReset(reset);
    render(<AppSettingsProvider><MapBearingContext.Provider value={bearing}><MapCompassButton /></MapBearingContext.Provider></AppSettingsProvider>);
    await act(async () => undefined);
    expect(screen.queryByTestId('map-compass')).toBeNull();

    act(() => bearing.set(-30));
    expect(bearing.get()).toBe(330);
    fireEvent.press(screen.getByTestId('map-compass'));
    expect(reset).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(Boolean(screen.queryByTestId('map-compass'))).toBe(false));
  });

  it('counts a hair off north as north', () => {
    expect(isTurned(0.5)).toBe(false);
    expect(isTurned(359.6)).toBe(false);
    expect(isTurned(4)).toBe(true);
    expect(isTurned(350)).toBe(true);
  });
});
