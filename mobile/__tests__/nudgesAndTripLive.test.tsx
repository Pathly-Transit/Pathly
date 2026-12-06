import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import { Linking } from 'react-native';

import { ratingMood, SupportPopup, swipeDismissTarget } from '../src/components/SupportPopup';
import { throwDuration } from '../src/components/SwipePopup';
import { FEEDBACK_FORM_URL, MIN_GAP_MS, OPENS_BEFORE_ASKING, QUIET_AFTER_ACTION_MS, QUIET_AFTER_DISMISS_MS, resetNudgeLaunchForTests, shouldAskForSupport, USE_BEFORE_ASKING_MS, useSupportPopup, type NudgeState } from '../src/data/nudgePrompt';
import { itineraryNote, legNotes } from '../src/data/tripLive';
import type { Itinerary, TransitStep } from '../src/data/tripPlanning';
import { AppSettingsProvider } from '../src/theme/AppSettings';

const NOW = Date.parse('2026-10-26T16:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const state = (patch: Partial<NudgeState> = {}): NudgeState => ({ opens: OPENS_BEFORE_ASKING, firstOpenAt: NOW - USE_BEFORE_ASKING_MS, lastShownAt: 0, quietUntil: 0, ...patch });

describe('shouldAskForSupport', () => {
  it('waits until the rider has used Pathly a while: enough opens, over enough days', () => {
    expect(shouldAskForSupport(state({ opens: OPENS_BEFORE_ASKING - 1 }), NOW)).toBe(false);
    expect(shouldAskForSupport(state({ firstOpenAt: NOW - USE_BEFORE_ASKING_MS + 1 }), NOW)).toBe(false);
    expect(shouldAskForSupport(state(), NOW)).toBe(true);
  });

  it('never asks twice within the gap, nor while resting after an answer', () => {
    expect(shouldAskForSupport(state({ lastShownAt: NOW - MIN_GAP_MS + 1 }), NOW)).toBe(false);
    expect(shouldAskForSupport(state({ lastShownAt: NOW - MIN_GAP_MS }), NOW)).toBe(true);
    expect(shouldAskForSupport(state({ quietUntil: NOW + 1 }), NOW)).toBe(false);
  });
});

describe('swipeDismissTarget', () => {
  it('throws the popup away in whichever direction it was dragged, any direction', () => {
    expect(swipeDismissTarget(120, 0)!.x).toBeGreaterThan(0);
    expect(swipeDismissTarget(-120, 0)!.x).toBeLessThan(0);
    expect(swipeDismissTarget(0, -120)!.y).toBeLessThan(0);
    expect(swipeDismissTarget(0, 120)!.y).toBeGreaterThan(0);
    const diagonal = swipeDismissTarget(-60, 60)!;
    expect(diagonal.x).toBeLessThan(0);
    expect(diagonal.y).toBeGreaterThan(0);
    // A quick flick counts even when short.
    expect(swipeDismissTarget(20, 0, 1.2, 0)).not.toBeNull();
  });

  it('springs back from a small drag, or one pulled back toward the middle', () => {
    expect(swipeDismissTarget(20, -15)).toBeNull();
    expect(swipeDismissTarget(160, 0, -0.4, 0)).toBeNull();
    expect(swipeDismissTarget(160, 0, 0.2, 0)).not.toBeNull();
  });

  it('throws at the speed it was let go, never too slow or abrupt', () => {
    expect(throwDuration(300, 3)).toBe(300);
    expect(throwDuration(800, 20)).toBe(180);
    expect(throwDuration(800, 0)).toBe(360);
  });
});

describe('SupportPopup', () => {
  afterEach(() => jest.useRealTimers());

  it('asks for stars first, then for feedback or "Don’t ask again"', () => {
    jest.useFakeTimers();
    const handlers = { onDismiss: jest.fn(), onFeedback: jest.fn(), onNeverAsk: jest.fn(), onRate: jest.fn() };
    const screen = render(<AppSettingsProvider><SupportPopup {...handlers} /></AppSettingsProvider>);
    expect(screen.getByText('How’s Pathly treating you?')).toBeTruthy();
    // Draggable: it carries the swipe handlers.
    expect(screen.getByTestId('support-popup').props.onResponderMove).toEqual(expect.any(Function));
    expect(screen.queryByTestId('support-popup-feedback')).toBeNull();
    fireEvent.press(screen.getByTestId('support-popup-star-4'));
    expect(handlers.onRate).toHaveBeenCalledWith(4);
    act(() => { jest.runAllTimers(); });
    expect(screen.getByText('Thank you!')).toBeTruthy();
    fireEvent.press(screen.getByTestId('support-popup-feedback'));
    fireEvent.press(screen.getByTestId('support-popup-never'));
    fireEvent.press(screen.getByTestId('support-popup-close'));
    expect(handlers.onFeedback).toHaveBeenCalledTimes(1);
    expect(handlers.onNeverAsk).toHaveBeenCalledTimes(1);
    expect(handlers.onDismiss).toHaveBeenCalledTimes(1);
    // Centered over a dimmed overlay; tapping the overlay closes it too.
    // (The card is the modal for screen readers, so the overlay is hidden from them; Close is their way out.)
    fireEvent.press(screen.getByTestId('support-popup-overlay', { includeHiddenElements: true }));
    expect(handlers.onDismiss).toHaveBeenCalledTimes(2);
  });

  it('answers a low rating with an apology', () => {
    jest.useFakeTimers();
    const screen = render(<AppSettingsProvider><SupportPopup onDismiss={jest.fn()} onFeedback={jest.fn()} onNeverAsk={jest.fn()} /></AppSettingsProvider>);
    fireEvent.press(screen.getByTestId('support-popup-star-2'));
    act(() => { jest.runAllTimers(); });
    expect(screen.getByText('Sorry about that')).toBeTruthy();
    expect([ratingMood(null), ratingMood(5), ratingMood(3), ratingMood(1)]).toEqual(['own', 'happy', 'curious', 'sad']);
  });
});

describe('useSupportPopup', () => {
  const KEY = 'pathly.nudges.v2';
  beforeEach(async () => {
    resetNudgeLaunchForTests();
    await AsyncStorage.clear();
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const seasoned = () => AsyncStorage.setItem(KEY, JSON.stringify({ opens: OPENS_BEFORE_ASKING, firstOpenAt: NOW - 10 * DAY, lastShownAt: 0, quietUntil: 0 }));

  it('stays away on a new rider’s first opens, counting each launch once', async () => {
    const { result } = renderHook(() => useSupportPopup(false, true, () => NOW));
    await act(async () => {});
    expect(result.current.visible).toBe(false);
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!)).toMatchObject({ opens: 1, firstOpenAt: NOW });
  });

  it('shows once the rider has used it a while, and a swipe rests it for weeks', async () => {
    await seasoned();
    const { result } = renderHook(() => useSupportPopup(false, true, () => NOW));
    await act(async () => {});
    expect(result.current.visible).toBe(true);
    await act(async () => result.current.dismiss());
    expect(result.current.visible).toBe(false);
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!).quietUntil).toBe(NOW + QUIET_AFTER_DISMISS_MS);
  });

  it('opens the feedback form, and once rated rests for months', async () => {
    await seasoned();
    const { result } = renderHook(() => useSupportPopup(false, true, () => NOW));
    await act(async () => {});
    await act(async () => result.current.feedback());
    expect(Linking.openURL).toHaveBeenCalledWith(FEEDBACK_FORM_URL);
    expect(result.current.visible).toBe(false);
    await act(async () => result.current.rate(5));
    await act(async () => result.current.dismiss());
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!)).toMatchObject({ rating: 5, quietUntil: NOW + QUIET_AFTER_ACTION_MS });
  });

  it('never shows with the Settings switch off ("Don’t ask again")', async () => {
    await seasoned();
    const { result } = renderHook(() => useSupportPopup(false, false, () => NOW));
    await act(async () => {});
    expect(result.current.visible).toBe(false);
    // Not counted as shown, so turning it back on can ask.
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!).lastShownAt).toBe(0);
  });
});

const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const leg = (patch: Partial<TransitStep> = {}): TransitStep => ({
  kind: 'transit',
  mode: 'bus',
  agency: { name: 'Suffolk County Transit' },
  line: { name: '62', shortName: '62' },
  from: { name: 'A', location: { lat: 0, lng: 0 }, time: at(0) },
  to: { name: 'B', location: { lat: 0, lng: 0 }, time: at(20) },
  stopCount: 5,
  durationSeconds: 1200,
  path: [],
  ...patch,
});
const trip = (steps: TransitStep[]): Itinerary => ({ id: 't', departureTime: at(0), arrivalTime: at(40), durationSeconds: 2400, transfers: steps.length - 1, steps });

describe('live trip notes', () => {
  it('reads live times as on time, late, or early', () => {
    expect(legNotes(leg({ live: { status: 'tracked', departs: at(0), delaySeconds: 20 } }))).toEqual([{ kind: 'live', text: 'Live: on time', tone: 'live' }]);
    expect(legNotes(leg({ live: { status: 'tracked', departs: at(4), delaySeconds: 240 } }))[0]).toMatchObject({ kind: 'late', tone: 'warning' });
    expect(legNotes(leg({ live: { status: 'tracked', departs: at(4), delaySeconds: 240 } }))[0]!.text).toMatch(/^Live: 4 min late, leaves /);
    expect(legNotes(leg({ live: { status: 'tracked', delaySeconds: -120 } }))[0]).toMatchObject({ kind: 'live', text: 'Live: 2 min early' });
  });

  it('flags a cancelled trip, but not a tight or missed connection', () => {
    expect(legNotes(leg({ live: { status: 'cancelled' } }))).toEqual([{ kind: 'cancelled', text: 'Cancelled', tone: 'danger' }]);
    expect(legNotes(leg({ connection: { status: 'tight', spareSeconds: 70 } }))).toEqual([]);
    expect(legNotes(leg({ connection: { status: 'missed', spareSeconds: -60 } }))).toEqual([]);
  });

  it("gives the results card the trip's worst problem, naming the line", () => {
    const first = leg({ live: { status: 'tracked', delaySeconds: 0 } });
    const second = leg({ line: { name: 'S92', shortName: 'S92' }, live: { status: 'cancelled' } });
    expect(itineraryNote(trip([first, second]))).toMatchObject({ text: 'S92 is cancelled', tone: 'danger' });
    expect(itineraryNote(trip([first]))).toMatchObject({ text: '62 on time', tone: 'live' });
    // A later leg's live time alone isn't worth the card's space.
    expect(itineraryNote(trip([leg(), leg({ live: { status: 'tracked', delaySeconds: 0 } })]))).toBeNull();
  });
});

describe('live trip notes for skipped stops', () => {
  it('says where the rider gets on or off is skipped, or which stop on the way is', () => {
    expect(legNotes(leg({ skipped: { from: true } }))).toEqual([{ kind: 'skips-stop', text: 'Not stopping where you get on', tone: 'danger' }]);
    expect(legNotes(leg({ skipped: { to: true } }))[0]).toMatchObject({ text: 'Not stopping where you get off', tone: 'danger' });
    const stops = ['1 Av', '2 Av', '3 Av'].map((name) => ({ name, location: { lat: 0, lng: 0 }, time: at(5) }));
    expect(legNotes(leg({ stops, skipped: { stops: [2] } }))).toEqual([{ kind: 'skips-between', text: 'Skipping 3 Av on the way', tone: 'warning' }]);
    expect(legNotes(leg({ stops, skipped: { stops: [0, 2] } }))[0]!.text).toBe('Skipping 2 stops on the way');
    expect(itineraryNote(trip([leg({ stops, skipped: { stops: [2] } })]))).toMatchObject({ text: '62 skipping 3 Av on the way' });
  });
});
