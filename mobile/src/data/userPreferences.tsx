import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useAuth } from '../auth/AuthContext';
import type { TransitMode } from '../components/RouteBadge';
import { DEFAULT_AGENCY_ORDER, normalizeAgencyOrder, type RankedAgency } from './agencyOrder';
import type { FareType, ModeFeeling } from './tripPlanning';
import type { Units } from './units';

/**
 * A rider's own preferences (Settings -> Notifications, Travel preferences, step-free routes,
 * ride sharing), saved on this device per account so a shared device keeps riders apart. Display
 * settings (theme, text size, contrast, motion) are the device's and live in AppSettings.
 */
export type UserPreferences = {
  notifications: { enabled: boolean; serviceAlerts: boolean; tripReminders: boolean; disruptions: boolean };
  travel: {
    /** Modes Route Results starts with enabled. */
    modes: TransitMode[];
    /** Off asks Google for trips with less walking. */
    allowWalking: boolean;
    /** Route Results starts sorted by fewer transfers (and asks Google for them). */
    fewerTransfers: boolean;
    /** Trips walking longer than this in total are hidden when others fit; null is no limit. */
    maxWalkMinutes: number | null;
    /** Trips changing more often than this are hidden; null is no limit. */
    maxTransfers: number | null;
    /** Modes the rider would rather ride, or rather not (Best weighs them); never a mode turned off. */
    modeFeelings: Partial<Record<TransitMode, ModeFeeling>>;
    /** At least this many minutes to make each connection; 0 is whatever the timetable allows. */
    transferBufferMinutes: number;
    /** Route Results also offers walking the whole way when it takes at most this long; null is off. */
    walkOnlyMaxMinutes: number | null;
    /** Which fare trip cards show. A fare category, never an age, and never sent anywhere. */
    fareType: FareType;
  };
  /** How Nearby orders lines: by the rider's ranking of agencies (agencyOrder.ts), or with `ranked` off, closest first. */
  nearby: { ranked: boolean; agencyOrder: RankedAgency[] };
  /** Miles and feet, or kilometers and meters. */
  units: Units;
  stepFree: boolean;
  /** Off by default: lets rides be detected and shown to other riders (rideTracking.ts). */
  shareRides: boolean;
  /** The home screen's occasional "support Pathly or share feedback" popup (nudgePrompt.ts); off is "Don't ask again". */
  supportPrompts: boolean;
  /**
   * During a trip (useTripGuidanceAlerts): a notification with the current step, spoken
   * directions, and a vibration at each step (stronger the stop before getting off).
   */
  tripGuidance: { notification: boolean; voice: boolean; haptics: boolean;
    /** "Hurry up!" when walking to a stop with too little time to spare; off for riders who'd rather not be rushed. */
    hurry: boolean };
};

export const ALL_TRANSIT_MODES: readonly TransitMode[] = ['subway', 'bus', 'rail', 'ferry'];
export const WALK_LIMIT_OPTIONS: readonly (number | null)[] = [5, 10, 15, 20, 30, null];
/** Settings -> Travel preferences -> Maximum transfers. */
export const TRANSFER_LIMIT_OPTIONS: readonly (number | null)[] = [0, 1, 2, 3, null];
/** Settings -> Travel preferences -> Time to transfer, in minutes. */
export const TRANSFER_BUFFER_OPTIONS: readonly number[] = [0, 2, 3, 5, 8];
/** Choices for walking the whole way; 90 minutes is the most the backend plans. */
export const WALK_ONLY_OPTIONS: readonly (number | null)[] = [15, 20, 30, 40, 60, 90, null];

export const DEFAULT_PREFERENCES: UserPreferences = {
  notifications: { enabled: true, serviceAlerts: true, tripReminders: true, disruptions: true },
  travel: { modes: [...ALL_TRANSIT_MODES], allowWalking: true, fewerTransfers: false, maxWalkMinutes: null, maxTransfers: null, modeFeelings: {}, transferBufferMinutes: 0, walkOnlyMaxMinutes: 40, fareType: 'full' },
  nearby: { ranked: true, agencyOrder: [...DEFAULT_AGENCY_ORDER] },
  units: 'us',
  stepFree: false,
  shareRides: false,
  supportPrompts: true,
  // Spoken directions are opt-in: the phone's built-in voice can sound robotic.
  tripGuidance: { notification: true, voice: false, haptics: true, hurry: true },
};

export function preferencesKey(uid: string) {
  return `pathly.preferences.v1.${uid}`;
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** Merges a saved entry over the defaults, keeping only well-formed values. */
export function parsePreferences(text: string | null): UserPreferences {
  const base = DEFAULT_PREFERENCES;
  if (!text) return base;
  let saved: Record<string, any>;
  try {
    saved = JSON.parse(text) as Record<string, any>;
  } catch {
    return base;
  }
  const notifications = { ...base.notifications };
  for (const key of Object.keys(notifications) as (keyof UserPreferences['notifications'])[]) {
    if (isBoolean(saved.notifications?.[key])) notifications[key] = saved.notifications[key];
  }
  const travel = { ...base.travel };
  const modes = Array.isArray(saved.travel?.modes) ? ALL_TRANSIT_MODES.filter((mode) => saved.travel.modes.includes(mode)) : [];
  if (modes.length > 0) travel.modes = modes;
  if (isBoolean(saved.travel?.allowWalking)) travel.allowWalking = saved.travel.allowWalking;
  if (isBoolean(saved.travel?.fewerTransfers)) travel.fewerTransfers = saved.travel.fewerTransfers;
  if (saved.travel?.maxWalkMinutes === null || WALK_LIMIT_OPTIONS.includes(saved.travel?.maxWalkMinutes)) travel.maxWalkMinutes = saved.travel?.maxWalkMinutes ?? null;
  if (saved.travel?.maxTransfers === null || TRANSFER_LIMIT_OPTIONS.includes(saved.travel?.maxTransfers)) travel.maxTransfers = saved.travel?.maxTransfers ?? null;
  if (typeof saved.travel?.transferBufferMinutes === 'number' && TRANSFER_BUFFER_OPTIONS.includes(saved.travel.transferBufferMinutes)) travel.transferBufferMinutes = saved.travel.transferBufferMinutes;
  const feelings = saved.travel?.modeFeelings;
  if (feelings && typeof feelings === 'object') {
    travel.modeFeelings = Object.fromEntries(ALL_TRANSIT_MODES.flatMap((mode) => {
      const feeling = (feelings as Record<string, unknown>)[mode];
      return feeling === 'prefer' || feeling === 'avoid' ? [[mode, feeling]] : [];
    }));
  }
  if (saved.travel?.walkOnlyMaxMinutes === null || WALK_ONLY_OPTIONS.includes(saved.travel?.walkOnlyMaxMinutes)) travel.walkOnlyMaxMinutes = saved.travel?.walkOnlyMaxMinutes ?? null;
  if (['full', 'reduced', 'student', 'college', 'fairFares'].includes(saved.travel?.fareType as string)) travel.fareType = saved.travel!.fareType!;
  const tripGuidance = { ...base.tripGuidance };
  for (const key of Object.keys(tripGuidance) as (keyof UserPreferences['tripGuidance'])[]) {
    if (isBoolean(saved.tripGuidance?.[key])) tripGuidance[key] = saved.tripGuidance[key];
  }
  return {
    notifications,
    travel,
    nearby: {
      ranked: isBoolean(saved.nearby?.ranked) ? saved.nearby.ranked : base.nearby.ranked,
      agencyOrder: normalizeAgencyOrder(saved.nearby?.agencyOrder),
    },
    units: saved.units === 'metric' || saved.units === 'us' ? saved.units : base.units,
    stepFree: isBoolean(saved.stepFree) ? saved.stepFree : base.stepFree,
    shareRides: isBoolean(saved.shareRides) ? saved.shareRides : base.shareRides,
    supportPrompts: isBoolean(saved.supportPrompts) ? saved.supportPrompts : base.supportPrompts,
    tripGuidance,
  };
}

export type PreferencesPatch = {
  notifications?: Partial<UserPreferences['notifications']>;
  travel?: Partial<UserPreferences['travel']>;
  nearby?: Partial<UserPreferences['nearby']>;
  units?: Units;
  stepFree?: boolean;
  shareRides?: boolean;
  supportPrompts?: boolean;
  tripGuidance?: Partial<UserPreferences['tripGuidance']>;
};

export function applyPreferencesPatch(current: UserPreferences, patch: PreferencesPatch): UserPreferences {
  return {
    notifications: { ...current.notifications, ...patch.notifications },
    travel: { ...current.travel, ...patch.travel },
    nearby: { ...current.nearby, ...patch.nearby },
    units: patch.units ?? current.units,
    stepFree: patch.stepFree ?? current.stepFree,
    shareRides: patch.shareRides ?? current.shareRides,
    supportPrompts: patch.supportPrompts ?? current.supportPrompts,
    tripGuidance: { ...current.tripGuidance, ...patch.tripGuidance },
  };
}

type PreferencesValue = {
  preferences: UserPreferences;
  updatePreferences: (patch: PreferencesPatch) => void;
  /** Same optimistic change, with an awaitable, serialized device write for truthful feedback. */
  savePreferences: (patch: PreferencesPatch) => Promise<void>;
};

const PreferencesContext = createContext<PreferencesValue>({ preferences: DEFAULT_PREFERENCES, updatePreferences: () => undefined, savePreferences: async () => { throw new Error('Sign in to save preferences'); } });

/** Loads the signed-in rider's preferences and saves every change on the device. */
export function UserPreferencesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const [loaded, setLoaded] = useState<{ uid: string | null; preferences: UserPreferences }>({ uid: null, preferences: DEFAULT_PREFERENCES });
  const latest = useRef(loaded);
  const writes = useRef(new Map<string, Promise<void>>());
  const ownerScope = useMemo(() => ({ uid }), [uid]);
  const activeScope = useRef<typeof ownerScope | null>(ownerScope);
  const uidRef = useRef(uid);
  const ownerGeneration = useRef(0);
  useLayoutEffect(() => {
    uidRef.current = uid;
    activeScope.current = ownerScope;
    ownerGeneration.current += 1;
    return () => { uidRef.current = null; activeScope.current = null; ownerGeneration.current += 1; };
  }, [ownerScope, uid]);

  useEffect(() => {
    if (!uid) return undefined;
    let cancelled = false;
    AsyncStorage.getItem(preferencesKey(uid))
      .then((text) => {
        if (cancelled || !text) return;
        // A change made while loading wins over the saved entry.
        if (latest.current.uid === uid) return;
        const next = { uid, preferences: parsePreferences(text) };
        latest.current = next;
        setLoaded(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [uid]);

  const preferences = loaded.uid === uid ? loaded.preferences : DEFAULT_PREFERENCES;

  const savePreferences = useCallback((patch: PreferencesPatch): Promise<void> => {
    const owner = uid;
    const generation = ownerGeneration.current;
    if (!owner) return Promise.reject(new Error('Sign in to save preferences'));
    if (uidRef.current !== owner || activeScope.current !== ownerScope) return Promise.reject(new Error('Account changed before preferences were saved'));
    const next = { uid: owner, preferences: applyPreferencesPatch(latest.current.uid === owner ? latest.current.preferences : DEFAULT_PREFERENCES, patch) };
    latest.current = next;
    setLoaded(next);
    const write = (writes.current.get(owner) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      if (uidRef.current !== owner || ownerGeneration.current !== generation) throw new Error('Account changed before preferences were saved');
      await AsyncStorage.setItem(preferencesKey(owner), JSON.stringify(next.preferences));
      if (uidRef.current !== owner || ownerGeneration.current !== generation) throw new Error('Account changed while preferences were saved');
    });
    writes.current.set(owner, write);
    const clear = () => { if (writes.current.get(owner) === write) writes.current.delete(owner); };
    void write.then(clear, clear);
    return write;
  }, [ownerScope, uid]);

  const updatePreferences = useCallback((patch: PreferencesPatch) => { void savePreferences(patch).catch(() => undefined); }, [savePreferences]);
  const value = useMemo(() => ({ preferences, updatePreferences, savePreferences }), [preferences, updatePreferences, savePreferences]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function useUserPreferences() {
  return useContext(PreferencesContext);
}
