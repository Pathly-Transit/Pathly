import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deleteUser, EmailAuthProvider, reauthenticateWithCredential, sendPasswordResetEmail, updateProfile } from 'firebase/auth';
import { doc, getDoc, getDocs, collection, setDoc } from 'firebase/firestore';
import * as Location from 'expo-location';
import type { ReactNode } from 'react';
import { BackHandler, Linking, Share, StyleSheet } from 'react-native';
import mockSafeAreaContext from 'react-native-safe-area-context/jest/mock';

import { AuthProvider } from '../src/auth/AuthContext';
import { ProfileView } from '../src/components/ProfileView';
import type { Itinerary } from '../src/data/tripPlanning';
import { filterItinerariesByWalk, filterWalkOnlyItineraries } from '../src/data/tripPlanning';
import { resetLineIndexForTests } from '../src/data/lineIndex';
import { recordSearch, saveLocation } from '../src/data/userData';
import { DEFAULT_PREFERENCES, parsePreferences, preferencesKey, UserPreferencesProvider } from '../src/data/userPreferences';
import { pathlyMapStyle } from '../src/map/mapStyle';
import { AppSettingsProvider, DISPLAY_SETTINGS_KEY, scaleTypography, useAppSettings } from '../src/theme/AppSettings';
import { highContrastDarkColors, highContrastLightColors, lightColors } from '../src/theme/colors';

jest.mock('react-native-safe-area-context', () => mockSafeAreaContext);

// Settings' Google re-confirm (googleReauth.test.ts covers the hook itself).
const mockGoogleReauth = { available: true, reauthenticate: jest.fn((_user: unknown) => Promise.resolve()) };
jest.mock('../src/auth/googleReauth', () => ({ useGoogleReauth: () => mockGoogleReauth }));

const UID = 'test-uid';
const place = { id: 'places/sbu', title: 'Stony Brook University', subtitle: '100 Nicolls Rd, Stony Brook, NY', location: { latitude: 40.91, longitude: -73.12 } };

function Providers({ children }: { children: ReactNode }) {
  return (
    <AppSettingsProvider>
      <AuthProvider>
        <UserPreferencesProvider>{children}</UserPreferencesProvider>
      </AuthProvider>
    </AppSettingsProvider>
  );
}

function renderSettings(initialRoute?: 'places') {
  return render(<Providers><ProfileView initialRoute={initialRoute} onBack={jest.fn()} /></Providers>);
}

async function openPage(screen: ReturnType<typeof render>, id: string) {
  // Help is reached through the Support sheet.
  fireEvent.press(screen.getByTestId(`settings-row-${id}`));
  await act(async () => undefined);
}

describe('Settings', () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it("steps back one page at a time with Android's back gesture", async () => {
    const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    const onBack = jest.fn();
    const screen = render(<Providers><ProfileView onBack={onBack} /></Providers>);
    const pressBack = () => act(() => { handlers.at(-1)?.({} as never); });

    await openPage(screen, 'privacy');
    expect(screen.getByTestId('settings-privacy')).toBeTruthy();
    pressBack();
    expect(screen.getByTestId('profile-back')).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
    pressBack();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  describe('Account details', () => {
    it('renames the rider in Firebase Auth and the profile doc', async () => {
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-display-name'));
      fireEvent.changeText(screen.getByTestId('account-name-input'), '  Sam Rider ');
      await act(async () => {
        fireEvent.press(screen.getByTestId('account-name-save'));
      });

      expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({ uid: UID }), { displayName: 'Sam Rider' });
      expect(screen.getByText('Display name changed to Sam Rider')).toBeTruthy();
      expect(screen.getByTestId('account-display-name')).toHaveTextContent(/Sam Rider/);
      expect((await getDoc(doc({} as never, 'users', UID))).data()).toMatchObject({ displayName: 'Sam Rider' });
      fireEvent.press(screen.getByTestId('settings-back'));
      expect(screen.getByText('Sam Rider')).toBeTruthy();
    });

    it('emails a password reset link and has no placeholder rows', async () => {
      const screen = renderSettings();
      await openPage(screen, 'account');
      await act(async () => {
        fireEvent.press(screen.getByTestId('account-password'));
      });
      expect(sendPasswordResetEmail).toHaveBeenCalledWith(expect.anything(), 'rider@example.com');
      expect(screen.getByText('Reset link sent to rider@example.com')).toBeTruthy();
      expect(screen.queryByText(/Phone number|Two-step|Membership|coming soon/)).toBeNull();
    });
  });

  describe('Notifications', () => {
    it('saves toggles per rider and says alerts are not sent yet', async () => {
      const screen = renderSettings();
      await openPage(screen, 'notifications');
      expect(screen.getByTestId('notifications-not-sent')).toHaveTextContent(/push notifications in the Android and iOS app/);
      fireEvent(screen.getByTestId('toggle-service-alerts'), 'valueChange', false);
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(preferencesKey(UID)))!).notifications.serviceAlerts).toBe(false));
      screen.unmount();

      const again = renderSettings();
      await openPage(again, 'notifications');
      await waitFor(() => expect(again.getByTestId('toggle-service-alerts').props.accessibilityState.checked).toBe(false));
      // Turning notifications off hides the individual kinds.
      fireEvent(again.getByTestId('toggle-notifications'), 'valueChange', false);
      expect(again.queryByTestId('toggle-service-alerts')).toBeNull();
    });

    it('turns the feedback & support popups off and on', async () => {
      const screen = renderSettings();
      await openPage(screen, 'notifications');
      expect(screen.getByTestId('toggle-support-prompts').props.accessibilityState.checked).toBe(true);
      fireEvent(screen.getByTestId('toggle-support-prompts'), 'valueChange', false);
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(preferencesKey(UID)))!).supportPrompts).toBe(false));
      expect(screen.getByTestId('toggle-support-prompts').props.accessibilityState.checked).toBe(false);
    });

    it('searches for a line in a popup and turns its alerts on, without starring it', async () => {
      resetLineIndexForTests([
        { agencyId: 'suffolk', agencyDisplayName: 'Suffolk County Transit', routeId: '51', shortName: '51', routeName: 'Patchogue RR to Port Jefferson', color: '#C43D4B' },
        { agencyId: 'lirr', agencyDisplayName: 'LIRR', routeId: '10', shortName: 'Port Jefferson Branch', routeName: 'Port Jefferson Branch', color: '#006EC7' },
      ]);
      const screen = renderSettings();
      await openPage(screen, 'notifications');
      expect(screen.getByTestId('notifications-add-line')).toHaveTextContent(/Get alerts for a line/);
      fireEvent.press(screen.getByTestId('notifications-add-line'));
      fireEvent.changeText(screen.getByTestId('notifications-add-line-input'), 'port jeff');
      // The branch by its name; not the 51 bus, whose name only says it runs there.
      expect(screen.queryByTestId('notifications-add-line-suffolk-51')).toBeNull();
      await act(async () => {
        fireEvent.press(screen.getByTestId('notifications-add-line-lirr-10'));
      });
      const saved = (await getDocs(collection({} as never, 'users', UID, 'savedRoutes'))).docs.map((entry) => entry.data());
      expect(saved).toContainEqual(expect.objectContaining({ routeId: '10', agencyId: 'lirr', alerts: 'all', favorite: false }));
      expect(screen.getByText(/PJ alerts: All times/)).toBeTruthy();
      expect(screen.getByText(/Push notifications are not ready on this device/)).toBeTruthy();
      resetLineIndexForTests();
    });

    it('lists only lines with alerts on, and turning one off takes it off the list', async () => {
      await setDoc(doc({} as never, 'users', UID, 'savedRoutes', 'suffolk:51'), {
        agencyId: 'suffolk', routeId: '51', agencyName: 'Suffolk County Transit', routeName: 'Patchogue RR to Port Jefferson', shortName: '51', color: '#C43D4B',
        favorite: true, alerts: 'all', direction0: null, direction1: null, dateSaved: 1,
      });
      await setDoc(doc({} as never, 'users', UID, 'savedRoutes', 'suffolk:54'), {
        agencyId: 'suffolk', routeId: '54', agencyName: 'Suffolk County Transit', routeName: 'Patchogue to Sayville', shortName: '54', color: '#C43D4B',
        favorite: true, alerts: 'off', direction0: null, direction1: null, dateSaved: 2,
      });
      const screen = renderSettings();
      await openPage(screen, 'notifications');
      expect(screen.getByText('Line alerts')).toBeTruthy();
      expect(screen.queryByText('Favorite lines')).toBeNull();
      const row = await screen.findByTestId('favorite-line-suffolk:51');
      expect(row).toHaveTextContent(/Patchogue RR to Port Jefferson/);
      expect(row).toHaveTextContent(/All times/);
      expect(screen.queryByTestId('favorite-line-suffolk:54')).toBeNull();

      fireEvent.press(screen.getByTestId('line-alerts-suffolk:51'));
      await act(async () => {
        fireEvent.press(screen.getByTestId('line-alerts-suffolk:51-never'));
      });
      // Still starred, so it stays saved, just without alerts.
      const saved = (await getDocs(collection({} as never, 'users', UID, 'savedRoutes'))).docs.map((entry) => entry.data());
      expect(saved).toContainEqual(expect.objectContaining({ routeId: '51', alerts: 'off', favorite: true }));
      await waitFor(() => expect(screen.queryByTestId('favorite-line-suffolk:51')).toBeNull());
      expect(screen.getByText('51 alerts off')).toBeTruthy();
    });
  });

  describe('Accessibility', () => {
    it('scales every themed font size and saves the text size on the device', async () => {
      const screen = renderSettings();
      await openPage(screen, 'accessibility');
      const before = StyleSheet.flatten(screen.getByText('Text size').props.style).fontSize as number;
      fireEvent.press(screen.getByTestId('text-size-large'));
      const after = StyleSheet.flatten(screen.getByText('Text size').props.style).fontSize as number;
      expect(after).toBeGreaterThan(before);
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(DISPLAY_SETTINGS_KEY))!)).toMatchObject({ textSize: 'large' }));
      screen.unmount();

      const again = renderSettings();
      await openPage(again, 'accessibility');
      expect(again.getByTestId('text-size-large').props.accessibilityState).toEqual({ selected: true });
      expect(StyleSheet.flatten(again.getByText('Text size').props.style).fontSize).toBe(after);
    });

    it('swaps to the high-contrast palette and persists it with reduced motion', async () => {
      const { result } = renderHook(() => useAppSettings(), { wrapper: ({ children }) => <AppSettingsProvider>{children}</AppSettingsProvider> });
      await act(async () => undefined);
      act(() => result.current.setHighContrast(true));
      expect(result.current.colors).toBe(highContrastLightColors);
      act(() => result.current.setAppearance('dark'));
      expect(result.current.colors).toBe(highContrastDarkColors);
      act(() => result.current.setReducedMotion(true));
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(DISPLAY_SETTINGS_KEY))!)).toEqual({ appearance: 'dark', reducedMotion: true, pathlingMotion: true, easyMode: false, textSize: 'default', highContrast: true, mapDotColor: 'default', mapTheme: 'default', transitIcons: 'all', destinationPin: { color: 'red' }, leftHanded: false }));

      const reloaded = renderHook(() => useAppSettings(), { wrapper: ({ children }) => <AppSettingsProvider>{children}</AppSettingsProvider> });
      await waitFor(() => expect(reloaded.result.current.colors).toBe(highContrastDarkColors));
      expect(reloaded.result.current.reducedMotion).toBe(true);
    });

    it('hides bus stops, or every transit icon, on the map and remembers the choice', async () => {
      const screen = renderSettings();
      await openPage(screen, 'appearance');
      expect(screen.getByTestId('transit-icons-all-stops').props.accessibilityState).toEqual({ selected: true });
      fireEvent.press(screen.getByTestId('transit-icons-stations-only'));
      expect(screen.getByTestId('transit-icons-stations-only').props.accessibilityState).toEqual({ selected: true });
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(DISPLAY_SETTINGS_KEY))!)).toMatchObject({ transitIcons: 'stations' }));
      screen.unmount();

      const visibility = (choice: 'all' | 'stations' | 'none', id: string) =>
        (pathlyMapStyle(false, 'default', choice).layers.find((layer) => layer.id === id)?.layout as { visibility?: string } | undefined)?.visibility ?? 'visible';
      expect([visibility('all', 'station-bus-icon'), visibility('all', 'station-icon')]).toEqual(['visible', 'visible']);
      expect([visibility('stations', 'station-bus-icon'), visibility('stations', 'station-icon')]).toEqual(['none', 'visible']);
      expect([visibility('none', 'station-bus-icon'), visibility('none', 'station-icon')]).toEqual(['none', 'none']);
    });

    it('keeps text styles unchanged at the default size and ignores bad saved entries', async () => {
      const styles = { a: { fontSize: 14, lineHeight: 20 }, b: { width: 3 } };
      expect(scaleTypography(styles, 1)).toBe(styles);
      expect(scaleTypography(styles, 0.9)).toEqual({ a: { fontSize: 12.5, lineHeight: 18 }, b: styles.b });
      await AsyncStorage.setItem(DISPLAY_SETTINGS_KEY, '{"textSize":"huge","highContrast":"yes"}');
      const { result } = renderHook(() => useAppSettings(), { wrapper: ({ children }) => <AppSettingsProvider>{children}</AppSettingsProvider> });
      await act(async () => undefined);
      expect(result.current.textSize).toBe('default');
      expect(result.current.colors).toBe(lightColors);
    });

    it('saves the step-free preference and explains how trips are marked', async () => {
      const screen = renderSettings();
      await openPage(screen, 'accessibility');
      fireEvent(screen.getByTestId('toggle-step-free'), 'valueChange', true);
      expect(screen.getByTestId('step-free-note')).toHaveTextContent(/marked with a red slashed wheelchair and listed last/);
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(preferencesKey(UID)))!).stepFree).toBe(true));
    });
  });

  describe('Travel preferences', () => {
    it('sets walking with the slider and keeps at least one mode', async () => {
      const screen = renderSettings();
      await openPage(screen, 'travel');
      expect(screen.getByTestId('walking-value')).toHaveTextContent('Any amount');
      expect(screen.queryByTestId('transfer-limit')).toBeNull();
      expect(screen.queryByTestId('toggle-walking')).toBeNull();
      const slide = (actionName: 'increment' | 'decrement') => fireEvent(screen.getByTestId('walking-slider'), 'accessibilityAction', { nativeEvent: { actionName } });
      for (let step = 0; step < 4; step += 1) slide('decrement');
      expect(screen.getByTestId('walking-value')).toHaveTextContent('Up to 10 min');
      expect(screen.getByTestId('walking-slider').props.accessibilityValue).toEqual({ text: 'Up to 10 min' });

      for (const mode of ['subway', 'bus', 'rail']) fireEvent.press(screen.getByTestId(`travel-mode-${mode}`));
      fireEvent.press(screen.getByTestId('travel-mode-ferry'));
      expect(screen.getByText('Keep at least one mode')).toBeTruthy();
      expect(screen.getByTestId('travel-mode-ferry').props.accessibilityState).toEqual({ checked: true });
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(preferencesKey(UID)))!).travel).toEqual({ ...DEFAULT_PREFERENCES.travel, modes: ['ferry'], maxWalkMinutes: 10, allowWalking: false }));

      slide('increment');
      expect(screen.getByTestId('walking-value')).toHaveTextContent('Up to 15 min');
      await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(preferencesKey(UID)))!).travel).toMatchObject({ maxWalkMinutes: 15, allowWalking: true }));
    });

    it('hides trips over the walking limit unless none fit', () => {
      const walk = (walkSeconds: number) => ({ kind: 'walk', durationSeconds: walkSeconds, distanceMeters: 0, toName: '', path: [] });
      const trip = (id: string, walkSeconds: number) => ({ id, steps: [walk(walkSeconds), { kind: 'transit', mode: 'bus' }] }) as unknown as Itinerary;
      const trips = [trip('short', 300), trip('long', 1500)];
      expect(filterItinerariesByWalk(trips, null)).toBeNull();
      expect(filterItinerariesByWalk(trips, 10)?.map((item) => item.id)).toEqual(['short']);
      expect(filterItinerariesByWalk(trips, 2)).toBeNull();
      // Walking the whole way has its own cap, so this limit keeps it.
      const walkOnly = { id: 'walk', durationSeconds: 1500, steps: [walk(1500)] } as unknown as Itinerary;
      expect(filterItinerariesByWalk([...trips, walkOnly], 10)?.map((item) => item.id)).toEqual(['short', 'walk']);
      expect(filterWalkOnlyItineraries([...trips, walkOnly], 40).map((item) => item.id)).toEqual(['short', 'long', 'walk']);
      expect(filterWalkOnlyItineraries([...trips, walkOnly], 20).map((item) => item.id)).toEqual(['short', 'long']);
      expect(filterWalkOnlyItineraries([...trips, walkOnly], null).map((item) => item.id)).toEqual(['short', 'long']);
    });

    it('reads only well-formed saved preferences', () => {
      expect(parsePreferences('not json')).toEqual(DEFAULT_PREFERENCES);
      expect(parsePreferences(JSON.stringify({ travel: { modes: ['rail', 'boat'], maxWalkMinutes: 7, allowWalking: false } }))).toEqual({
        ...DEFAULT_PREFERENCES,
        travel: { ...DEFAULT_PREFERENCES.travel, modes: ['rail'], allowWalking: false },
      });
    });
  });

  describe('Privacy', () => {
    it('shows the real location permission and asks for it when it has not been asked', async () => {
      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'undetermined', canAskAgain: true }).mockResolvedValueOnce({ status: 'granted', canAskAgain: true });
      const screen = renderSettings();
      await openPage(screen, 'privacy');
      expect(screen.getByTestId('privacy-location')).toHaveTextContent(/Not asked yet/);
      await act(async () => {
        fireEvent.press(screen.getByTestId('privacy-location'));
      });
      expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalled();
      expect(screen.getByTestId('privacy-location')).toHaveTextContent(/Allowed/);
    });

    it('opens device settings once location was denied', async () => {
      const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
      const screen = renderSettings();
      await openPage(screen, 'privacy');
      await act(async () => {
        fireEvent.press(screen.getByTestId('privacy-location'));
      });
      expect(openSettings).toHaveBeenCalled();
    });

    it('clears search history after confirming, keeping saved places', async () => {
      await recordSearch(UID, place);
      await saveLocation(UID, place, 'Destination');
      const screen = renderSettings();
      await openPage(screen, 'privacy');
      fireEvent.press(screen.getByTestId('privacy-clear-searches'));
      expect((await getDocs(collection({} as never, 'users', UID, 'searches'))).docs).toHaveLength(1);
      await act(async () => {
        fireEvent.press(screen.getByTestId('clear-searches-dialog-confirm'));
      });
      expect((await getDocs(collection({} as never, 'users', UID, 'searches'))).docs).toEqual([]);
      expect((await getDocs(collection({} as never, 'users', UID, 'savedLocations'))).docs).toHaveLength(1);
      expect(screen.getByText('Search history cleared')).toBeTruthy();
    });

    it('leaves search history alone when the confirm is canceled', async () => {
      await recordSearch(UID, place);
      const screen = renderSettings();
      await openPage(screen, 'privacy');
      fireEvent.press(screen.getByTestId('privacy-clear-searches'));
      fireEvent.press(screen.getByTestId('clear-searches-dialog-cancel'));
      await act(async () => undefined);
      expect((await getDocs(collection({} as never, 'users', UID, 'searches'))).docs).toHaveLength(1);
    });

    it("exports the rider's searches, recent destinations, and saved places as JSON", async () => {
      await recordSearch(UID, place);
      await saveLocation(UID, place, 'Destination');
      const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
      const screen = renderSettings();
      await openPage(screen, 'privacy');
      await act(async () => {
        fireEvent.press(screen.getByTestId('privacy-download'));
      });

      const data = JSON.parse(share.mock.calls[0]![0].message!);
      expect(data.account).toEqual({ uid: UID, email: 'rider@example.com', displayName: 'Pathly Rider' });
      expect(data.searches).toEqual([expect.objectContaining({ id: encodeURIComponent(place.id), address: expect.objectContaining({ name: place.title }) })]);
      expect(data.savedLocations).toHaveLength(1);
      expect(data.prevDests).toEqual([]);
      expect(screen.getByText('Your data is ready to save or share')).toBeTruthy();
    });

    it('re-authenticates, then deletes Firestore data and the Auth user after confirming', async () => {
      await recordSearch(UID, place);
      await saveLocation(UID, place, 'Destination');
      await AsyncStorage.setItem(preferencesKey(UID), JSON.stringify({ stepFree: true }));
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-delete'));
      expect(screen.getByTestId('delete-account-submit').props.accessibilityState).toMatchObject({ disabled: true });
      fireEvent.changeText(screen.getByTestId('delete-account-password'), 'hunter22');
      fireEvent.press(screen.getByTestId('delete-account-submit'));
      expect(deleteUser).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(screen.getByTestId('delete-account-dialog-confirm'));
      });

      expect(EmailAuthProvider.credential).toHaveBeenCalledWith('rider@example.com', 'hunter22');
      expect(reauthenticateWithCredential).toHaveBeenCalled();
      expect(deleteUser).toHaveBeenCalledWith(expect.objectContaining({ uid: UID }));
      expect((await getDocs(collection({} as never, 'users', UID, 'searches'))).docs).toEqual([]);
      expect((await getDocs(collection({} as never, 'users', UID, 'savedLocations'))).docs).toEqual([]);
      expect((await getDoc(doc({} as never, 'users', UID))).exists()).toBe(false);
      expect(await AsyncStorage.getItem(preferencesKey(UID))).toBeNull();
    });

    it('keeps everything when the password is wrong or the dialog is cancelled', async () => {
      await saveLocation(UID, place, 'Destination');
      (reauthenticateWithCredential as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('bad'), { code: 'auth/invalid-credential' }));
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-delete'));
      fireEvent.changeText(screen.getByTestId('delete-account-password'), 'nope');
      fireEvent.press(screen.getByTestId('delete-account-submit'));
      fireEvent.press(screen.getByTestId('delete-account-dialog-cancel'));
      expect(reauthenticateWithCredential).not.toHaveBeenCalled();

      fireEvent.press(screen.getByTestId('delete-account-submit'));
      await act(async () => {
        fireEvent.press(screen.getByTestId('delete-account-dialog-confirm'));
      });
      expect(screen.getByTestId('delete-account-error')).toHaveTextContent('That password is incorrect.');
      expect(deleteUser).not.toHaveBeenCalled();
      expect((await getDocs(collection({} as never, 'users', UID, 'savedLocations'))).docs).toHaveLength(1);
    });
  });

  describe('Deleting an account made with Google', () => {
    const asGoogleRider = () => {
      (globalThis as unknown as { __mockAuthUser: { providerData: unknown[] } }).__mockAuthUser.providerData = [{ providerId: 'google.com' }];
    };

    it('confirms with Google instead of a password, then deletes everything', async () => {
      // Google Play requires every rider who can make an account to be able to delete it.
      asGoogleRider();
      await saveLocation(UID, place, 'Destination');
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-delete'));
      expect(screen.queryByTestId('delete-account-password')).toBeNull();
      expect(screen.getByText(/confirm with Google/)).toBeTruthy();
      expect(screen.getByTestId('delete-account-submit').props.accessibilityState).toMatchObject({ disabled: false });

      fireEvent.press(screen.getByTestId('delete-account-submit'));
      expect(mockGoogleReauth.reauthenticate).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(screen.getByTestId('delete-account-dialog-confirm'));
      });

      expect(mockGoogleReauth.reauthenticate).toHaveBeenCalledWith(expect.objectContaining({ uid: UID }));
      expect(EmailAuthProvider.credential).not.toHaveBeenCalled();
      expect(deleteUser).toHaveBeenCalledWith(expect.objectContaining({ uid: UID }));
      expect((await getDocs(collection({} as never, 'users', UID, 'savedLocations'))).docs).toEqual([]);
    });

    it('keeps everything, quietly, when the rider backs out of Google', async () => {
      asGoogleRider();
      await saveLocation(UID, place, 'Destination');
      mockGoogleReauth.reauthenticate.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { code: 'auth/user-cancelled' }));
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-delete'));
      fireEvent.press(screen.getByTestId('delete-account-submit'));
      await act(async () => {
        fireEvent.press(screen.getByTestId('delete-account-dialog-confirm'));
      });

      expect(screen.queryByTestId('delete-account-error')).toBeNull();
      expect(screen.getByTestId('delete-account-submit').props.accessibilityState).toMatchObject({ disabled: false });
      expect(deleteUser).not.toHaveBeenCalled();
      expect((await getDocs(collection({} as never, 'users', UID, 'savedLocations'))).docs).toHaveLength(1);
    });

    it('says so when a different Google account is picked', async () => {
      asGoogleRider();
      mockGoogleReauth.reauthenticate.mockRejectedValueOnce(Object.assign(new Error('mismatch'), { code: 'auth/user-mismatch' }));
      const screen = renderSettings();
      await openPage(screen, 'account');
      fireEvent.press(screen.getByTestId('account-delete'));
      fireEvent.press(screen.getByTestId('delete-account-submit'));
      await act(async () => {
        fireEvent.press(screen.getByTestId('delete-account-dialog-confirm'));
      });

      expect(screen.getByTestId('delete-account-error')).toHaveTextContent("That Google account isn't the one you signed in with.");
      expect(deleteUser).not.toHaveBeenCalled();
    });
  });

  describe('Help & About', () => {
    it('shows the FAQ on its own page', async () => {
      const screen = renderSettings();
      await openPage(screen, 'faq');
      expect(screen.getByTestId('faq-content')).toHaveTextContent(/Where does Pathly work\?/);
    });

    it('opens the full privacy policy from About and Privacy, and shows the terms in About', async () => {
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      const screen = renderSettings();
      await openPage(screen, 'about');
      fireEvent.press(screen.getByTestId('about-privacy'));
      await waitFor(() => expect(openURL).toHaveBeenCalledWith('https://pathly.web.app/privacy'));
      fireEvent.press(screen.getByTestId('about-terms'));
      expect(screen.getByTestId('about-terms-content')).toHaveTextContent(/provided as is/);

      const privacy = renderSettings();
      await openPage(privacy, 'privacy');
      fireEvent.press(privacy.getByTestId('privacy-policy'));
      await waitFor(() => expect(openURL).toHaveBeenCalledTimes(2));
      openURL.mockRestore();
    });

    it('credits OpenStreetMap for streets, footpaths, lakes, transit ways, and walking routes, in About and on the map', async () => {
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      const screen = renderSettings();
      await openPage(screen, 'about');
      expect(screen.getByText('Streets, footpaths, lakes, transit ways, and walking routes © OpenStreetMap contributors')).toBeTruthy();
      await act(async () => {
        fireEvent.press(screen.getByTestId('about-credit-osm'));
      });
      expect(openURL).toHaveBeenCalledWith('https://www.openstreetmap.org/copyright');
      openURL.mockRestore();
      expect(screen.queryByText(/Microsoft/)).toBeNull();
      for (const label of ['Trails: U.S. Geological Survey', 'Buildings outside NYC: FEMA', 'Buildings and plazas: City of New York', 'Landmarks: Wikidata']) {
        expect(screen.getByText(label)).toBeTruthy();
      }
      // The map's own source declares the credit too (MapCredit shows it on every map).
      for (const isDark of [false, true]) {
        for (const source of Object.values(pathlyMapStyle(isDark, 'default', 'all').sources)) expect((source as { attribution?: string }).attribution).toBe('© OpenStreetMap contributors');
      }
    });

    it('credits the map’s data, renderer, and font sources, each linking to its source or license', async () => {
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      const screen = renderSettings();
      await openPage(screen, 'about');
      for (const label of ['Map data: U.S. Census Bureau', 'Place names: U.S. Geological Survey', 'Buildings and plazas: City of New York', 'Made with Natural Earth', 'Map display: MapLibre', 'Map labels: Nunito', 'Place search: Google']) {
        expect(screen.getByText(label)).toBeTruthy();
      }
      expect(screen.getByText('© MapLibre contributors, © Mapbox · BSD license')).toBeTruthy();
      await act(async () => {
        fireEvent.press(screen.getByTestId('about-credit-census'));
      });
      expect(openURL).toHaveBeenCalledWith('https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html');
      openURL.mockRestore();
    });
  });
});
