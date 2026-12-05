import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useAuth } from '../auth/AuthContext';
import { hasAppleSignIn, reauthenticateWithAppleForDeletion } from '../auth/appleAuth';
import { useGoogleReauth } from '../auth/googleReauth';
import { BeanAvatar } from '../avatars/BeanAvatarImage';
import {
  deleteAccount,
  deleteAccountAfter,
  deleteAccountProblem,
  exportUserData,
  hasPassword,
  MAX_DISPLAY_NAME,
  sendPasswordReset,
  shareUserData,
  updateDisplayName,
} from '../data/accountData';
import { DEFAULT_AGENCY_ORDER } from '../data/agencyOrder';
import { orderWithPicks } from '../data/riderAgencies';
import type { Units } from '../data/units';
import { searchLineIndex, useLineIndex, type IndexedLine } from '../data/lineIndex';
import { clearAlertInbox, subscribeToAlertInbox, type AlertInboxEntry } from '../data/alertInbox';
import { describeRouteAlerts, removeSavedRoute, ROUTE_ALERT_OPTIONS, saveRoute, savedRouteFromLine, setRouteAlerts, setRouteAlertsPaused, setRouteFavorite, subscribeToSavedRoutes, type SavedRoute } from '../data/savedRoutes';
import type { FareType } from '../data/tripPlanning';
import { clearSearchHistory } from '../data/userData';
import { ALL_TRANSIT_MODES, useUserPreferences, WALK_LIMIT_OPTIONS, WALK_ONLY_OPTIONS } from '../data/userPreferences';
import { lineInWords } from '../data/subwayExpress';
import { registerForRouteAlerts } from '../lib/notifications';
import { AccountWriteCancelled, useAccountWrites } from '../hooks/useAccountWrites';
import { useAppSettings, useTheme, useThemedStyles, type TextSize } from '../theme/AppSettings';
import type { Palette } from '../theme/colors';
import { fontFamilies, typography } from '../theme/typography';
import { SheetModal, SheetPanel } from './SheetPanel';
import { ConfirmDialog } from './ConfirmDialog';
import { RouteAlertsPrompt, type RouteAlertsRequest } from './RouteAlertsPrompt';
import { Card, ChoiceRow, createStyles as createProfileStyles, SettingRow, ToggleRow } from './SettingsKit';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';
import { ReorderList } from './ReorderList';
import { StepSlider } from './StepSlider';
import { AgencyPicker } from './AgencyPicker';
import { badgeLabel, RouteBadge, transitModeForAgency, type TransitMode } from './RouteBadge';
import { radii } from '../theme/shape';

/** Settings pages behind Profile & Settings; each reports what it did through `onFeedback`. */
type PageProps = { onFeedback: (message: string) => void };

/** Where Help -> Contact support goes: EXPO_PUBLIC_SUPPORT_EMAIL when set, else the project's issues. */
export const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL ?? '';
export const ISSUES_URL = 'https://github.com/Pathly-Transit/Pathly/issues';

function useStyles() {
  return { profile: useThemedStyles(createProfileStyles), page: useThemedStyles(createStyles) };
}

// ---------------------------------------------------------------------------------------------
// Account details

export function AccountSettings({ onEditAvatar, onFeedback }: PageProps & { onEditAvatar: () => void }) {
  const { avatar, refreshUser, user } = useAuth();
  const { colors } = useTheme();
  const { page, profile } = useStyles();
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);

  const startEditing = () => {
    setName(user?.displayName ?? '');
    setEditingName(true);
  };
  const saveName = async () => {
    if (!user || saving) return;
    if (!name.trim()) {
      onFeedback('Enter a name to save');
      return;
    }
    setSaving(true);
    try {
      const saved = await updateDisplayName(user, name);
      refreshUser();
      setEditingName(false);
      onFeedback(`Display name changed to ${saved}`);
    } catch {
      onFeedback('Your name could not be saved. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };
  const resetPassword = async () => {
    if (!user?.email) {
      onFeedback('This account has no email address to send a reset link to');
      return;
    }
    try {
      await sendPasswordReset(user.email);
      setResetSentTo(user.email);
      onFeedback(`Password reset link sent to ${user.email}`);
    } catch {
      onFeedback('The reset link could not be sent. Try again in a moment.');
    }
  };

  return (
    <>
      <Card>
        <PressableScale accessibilityHint="Change your Pathling's color, eyes, mouth and hair" accessibilityLabel="Your Pathling" accessibilityRole="button" onPress={onEditAvatar} style={profile.settingRow} testID="profile-edit-avatar">
          <BeanAvatar config={avatar} size={44} />
          <View style={profile.rowCopy}><Text style={profile.settingText}>Your Pathling</Text></View>
          <Icon color={colors.mutedInk} name="forward" size={20} />
        </PressableScale>
        {editingName ? (
          <View style={page.editBlock}>
            <Text style={profile.settingText}>Display name</Text>
            <TextInput
              accessibilityLabel="Display name"
              autoCapitalize="words"
              autoFocus={true}
              maxLength={MAX_DISPLAY_NAME}
              onChangeText={setName}
              onSubmitEditing={() => void saveName()}
              placeholder="Your name"
              placeholderTextColor={colors.mutedInk}
              returnKeyType="done"
              style={page.input}
              testID="account-name-input"
              value={name}
            />
            <View style={page.buttonRow}>
              <PressableScale accessibilityRole="button" onPress={() => setEditingName(false)} style={[page.button, page.secondaryButton]} testID="account-name-cancel"><Text style={page.secondaryButtonText}>Cancel</Text></PressableScale>
              <PressableScale accessibilityRole="button" accessibilityState={{ disabled: saving }} disabled={saving} onPress={() => void saveName()} style={[page.button, page.primaryButton]} testID="account-name-save"><Text style={page.primaryButtonText}>{saving ? 'Saving…' : 'Save'}</Text></PressableScale>
            </View>
          </View>
        ) : (
          <SettingRow detail={user?.displayName || 'Not set'} label="Display name" onPress={startEditing} testID="account-display-name" />
        )}
        <SettingRow detail={user?.email ?? 'Not signed in'} label="Email" testID="account-email" />
      </Card>
      <Text style={profile.sectionLabel}>Security</Text>
      <Card>
        <SettingRow detail={resetSentTo ? `Reset link sent to ${resetSentTo}` : undefined} label="Reset password" onPress={() => void resetPassword()} testID="account-password" />
      </Card>
      <DeleteAccountSection />
    </>
  );
}

/** Account -> Delete account: a row that opens the panel to confirm with a password, Apple or Google. */
function DeleteAccountSection() {
  const { user } = useAuth();
  const { colors } = useTheme();
  const { page } = useStyles();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const googleReauth = useGoogleReauth();
  // A rider who joined only with Apple or Google has no password; they confirm with that instead.
  const confirmsWithProvider = Boolean(user && !user.isAnonymous && !hasPassword(user));
  const confirmsWithApple = confirmsWithProvider && Boolean(user && hasAppleSignIn(user));
  const confirmsWithGoogle = confirmsWithProvider && !confirmsWithApple;
  const canSubmitDelete = confirmsWithApple || (confirmsWithGoogle ? googleReauth.available : Boolean(password));
  const confirmDelete = async () => {
    setConfirmingDelete(false);
    if (!user) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (confirmsWithApple) await deleteAccountAfter(user, reauthenticateWithAppleForDeletion);
      else if (confirmsWithGoogle) await deleteAccountAfter(user, googleReauth.reauthenticate);
      else await deleteAccount(user, password);
      // Deleting the Auth user signs out, which leaves Settings for the sign-in screen.
    } catch (error) {
      const problem = deleteAccountProblem(error);
      if (problem === 'cancelled') {
        setDeleting(false);
        return;
      }
      setDeleteError(problem === 'wrong-password'
        ? 'That password is incorrect.'
        : problem === 'wrong-account'
          ? `That ${confirmsWithApple ? 'Apple' : 'Google'} account isn't the one you signed in with.`
          : problem === 'too-many-attempts'
            ? 'Too many attempts. Try again later.'
            : 'Your account could not be deleted. Check your connection and try again.');
      setDeleting(false);
    }
  };

  if (!user || user.isAnonymous) return null;
  return (
    <>
      <Card>
        <SettingRow label="Delete account" onPress={() => { setDeleteOpen((open) => !open); setDeleteError(''); }} testID="account-delete" />
      </Card>
      {deleteOpen ? (
        <View style={page.dangerCard} testID="delete-account-panel">
          <Text style={page.dangerTitle}>Delete your account</Text>
          <Text style={page.dangerBody}>{confirmsWithProvider
            ? `This removes your favorites, searches, recent trips, and sign-in. You'll confirm with ${confirmsWithApple ? 'Apple' : 'Google'} to continue.`
            : 'This removes your favorites, searches, recent trips, and sign-in. Enter your password to continue.'}</Text>
          {confirmsWithProvider ? null : <TextInput
            accessibilityLabel="Password"
            autoCapitalize="none"
            autoComplete="current-password"
            onChangeText={(text) => { setPassword(text); setDeleteError(''); }}
            placeholder="Password"
            placeholderTextColor={colors.mutedInk}
            secureTextEntry={true}
            style={page.input}
            testID="delete-account-password"
            textContentType="password"
            value={password}
          />}
          {deleteError ? <Text accessibilityLiveRegion="polite" style={page.error} testID="delete-account-error">{deleteError}</Text> : null}
          <PressableScale accessibilityRole="button" accessibilityState={{ disabled: !canSubmitDelete || deleting }} disabled={!canSubmitDelete || deleting} onPress={() => setConfirmingDelete(true)} style={[page.dangerButton, (!canSubmitDelete || deleting) && page.disabled]} testID="delete-account-submit">
            <Text style={page.dangerButtonText}>{deleting ? 'Deleting…' : 'Delete account'}</Text>
          </PressableScale>
        </View>
      ) : null}
      <ConfirmDialog
        body="Your account, favorites, searches, and recent destinations will be permanently deleted. This can't be undone."
        confirmLabel="Delete"
        destructive={true}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => void confirmDelete()}
        testID="delete-account-dialog"
        title="Delete account?"
        visible={confirmingDelete}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Inbox

const inboxDate = (date: Date | null) => (date ? date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Just now');

/** The agency names RouteBadge reads a line's shape from, for an inbox entry whose line isn't saved anymore. */
const INBOX_AGENCY_NAMES: Record<string, string> = {
  lirr: 'LIRR',
  metronorth: 'Metro-North Railroad',
  subway: 'MTA Subway',
  nice: 'NICE Bus',
  suffolk: 'Suffolk County Transit',
  nycferry: 'NYC Ferry',
  siferry: 'Staten Island Ferry',
  path: 'PATH',
  njtrail: 'NJ Transit Rail',
  njtbus: 'NJ Transit Bus',
};

/**
 * The line an inbox alert is about, as a route card badges it: from the rider's saved line when
 * it's still saved (its own color), else from the line list on the device (its color there), else
 * named from the alert's title ("S93 service alert") in `fallbackColor`.
 */
export function inboxLineBadge(entry: AlertInboxEntry, savedRoutes: readonly SavedRoute[], fallbackColor: string, lineIndex: readonly IndexedLine[] | null = null): { agency: string; color: string; shortName: string } | null {
  const sameLine = (route: { agencyId: string; routeId: string }) => route.agencyId === entry.agencyId && route.routeId === entry.routeId;
  const saved = entry.agencyId && entry.routeId ? savedRoutes.find(sameLine) : undefined;
  const savedName = saved ? saved.shortName || saved.routeName : '';
  if (saved && savedName) return { agency: saved.agencyName, color: saved.color, shortName: badgeLabel({ agency: saved.agencyName, shortName: savedName }) };
  const indexed = entry.agencyId && entry.routeId ? lineIndex?.find(sameLine) : undefined;
  const indexedName = indexed ? indexed.shortName || indexed.routeName : '';
  if (indexed?.color && indexedName) return { agency: indexed.agencyDisplayName, color: indexed.color, shortName: badgeLabel({ agency: indexed.agencyDisplayName, shortName: indexedName }) };
  const named = entry.title.replace(/\s+service alert$/i, '').trim();
  if (!named || named === entry.title) return null;
  const agency = (entry.agencyId ? INBOX_AGENCY_NAMES[entry.agencyId] : undefined) ?? 'MTA Bus';
  return { agency, color: fallbackColor, shortName: badgeLabel({ agency, shortName: named }) };
}

type InboxProps = Partial<PageProps> & {
  /** Bumped by the page header's Clear button: asks to clear the inbox. */
  clearRequest?: number;
  /** Whether there's anything to clear, so the header shows its Clear button. */
  onCanClear?: (canClear: boolean) => void;
};

/** The history of alerts on the rider's saved lines, newest first, each badged with its line. */
export function InboxSettings({ clearRequest = 0, onCanClear, onFeedback }: InboxProps = {}) {
  const { page, profile } = useStyles();
  const { colors } = useTheme();
  const { user } = useAuth();
  const uid = user?.uid;
  const [entries, setEntries] = useState<readonly AlertInboxEntry[] | null>(null);
  const [savedRoutes, setSavedRoutes] = useState<readonly SavedRoute[]>([]);
  const [failed, setFailed] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [askedClear, setAskedClear] = useState(clearRequest);
  if (askedClear !== clearRequest) {
    setAskedClear(clearRequest);
    setConfirmingClear(true);
  }
  const clear = async () => {
    setConfirmingClear(false);
    if (!uid) return;
    try {
      await clearAlertInbox(uid);
      onFeedback?.('Inbox cleared');
    } catch {
      onFeedback?.('Your inbox could not be cleared. Try again.');
    }
  };
  // Colors the badges of lines the rider has since unsaved.
  const lineIndex = useLineIndex(entries != null && entries.length > 0);
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToAlertInbox(uid, setEntries, () => setFailed(true));
  }, [uid]);
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToSavedRoutes(uid, setSavedRoutes);
  }, [uid]);
  const canClear = (entries?.length ?? 0) > 0;
  useEffect(() => {
    onCanClear?.(canClear);
  }, [canClear, onCanClear]);
  useEffect(() => () => onCanClear?.(false), [onCanClear]);
  if (failed && !entries) return <Text style={page.lineSubtitle} testID="inbox-error">Your inbox could not be loaded. Check your connection and try again.</Text>;
  if (!entries) return null;
  if (entries.length === 0) return <Text style={page.lineSubtitle} testID="inbox-empty">No updates yet. Service alerts on lines you get alerts for will show up here, and stay for 30 days.</Text>;
  return (
    <>
    <Card>
      {entries.map((entry) => {
        const line = inboxLineBadge(entry, savedRoutes, colors.mutedInk, lineIndex);
        return (
          <View accessible={true} key={entry.id} style={profile.settingRow} testID={`inbox-${entry.id}`}>
            {line ? <RouteBadge agency={line.agency} color={line.color} mode={transitModeForAgency(line.agency)} shortName={line.shortName} size="small" testID={`inbox-${entry.id}-badge`} /> : null}
            <View style={profile.rowCopy}>
              <Text style={profile.settingText}>{entry.title}</Text>
              <Text style={profile.settingDetail}>{`${entry.body}\n${inboxDate(entry.sentAt)}`}</Text>
            </View>
          </View>
        );
      })}
    </Card>
    <ConfirmDialog
      body="Every alert in your inbox will be removed. New alerts on your lines will keep coming."
      confirmLabel="Clear"
      destructive={true}
      onCancel={() => setConfirmingClear(false)}
      onConfirm={() => void clear()}
      testID="inbox-clear-dialog"
      title="Clear inbox?"
      visible={confirmingClear}
    />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Notifications

export function NotificationSettings({ onFeedback }: PageProps) {
  const { profile } = useStyles();
  const { preferences, updatePreferences, savePreferences } = useUserPreferences();
  const { notifications } = preferences;
  const { user } = useAuth();
  const uid = user?.isAnonymous ? undefined : user?.uid;
  const { run: writeAccount, isCurrent: isCurrentAccount } = useAccountWrites(user?.uid);
  // Each saved line's own alert setting, stored with it on the account (the backend reads it).
  const [saved, setSaved] = useState<{ uid: string; routes: readonly SavedRoute[] } | null>(null);
  const savedRoutes = saved && saved.uid === uid ? saved.routes : [];
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToSavedRoutes(uid, (routes) => setSaved({ uid, routes }));
  }, [uid]);
  const notificationIntent = useRef(notifications);
  const notificationVersions = useRef(new Map<string, number>());
  const lineVersions = useRef(new Map<string, number>());
  useEffect(() => { notificationIntent.current = notifications; }, [notifications]);
  const set = (key: keyof typeof notifications, value: boolean) => {
    const next = { ...notificationIntent.current, [key]: value };
    notificationIntent.current = next;
    const controlsPause = key === 'enabled' || key === 'serviceAlerts';
    const intentKey = controlsPause ? 'pause' : key;
    const version = (notificationVersions.current.get(intentKey) ?? 0) + 1;
    notificationVersions.current.set(intentKey, version);
    const latestIntent = () => notificationVersions.current.get(intentKey) === version;
    // Attach a rejection handler immediately while retaining optimistic switch behavior.
    const local = savePreferences({ notifications: { [key]: value } }).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    void writeAccount(`notification-preferences:${intentKey}`, async (owner) => {
      const result = await local;
      if (!result.ok) throw result.error;
      if (uid && controlsPause) await setRouteAlertsPaused(owner, !(next.enabled && next.serviceAlerts));
    }).then(async () => {
      if (!isCurrentAccount() || !latestIntent()) return;
      const needsRegistration = uid && controlsPause && value && next.enabled && next.serviceAlerts;
      const ready = !needsRegistration || !uid || await registerForRouteAlerts(uid).catch(() => false);
      if (isCurrentAccount() && latestIntent()) onFeedback(ready
        ? 'Notification preferences saved'
        : 'Notification preferences saved. Push notifications are not ready on this device. Check notification permissions.');
    }, (error) => {
      if (isCurrentAccount() && latestIntent() && !(error instanceof AccountWriteCancelled)) onFeedback('Notification preferences could not be saved. Check your connection and try again.');
    });
  };
  // Custom hours open the route view's hours sheet, so the times can be set (or changed) here too.
  const [hoursPrompt, setHoursPrompt] = useState<(RouteAlertsRequest & { route: SavedRoute }) | null>(null);
  const saveLineAlerts = async (route: SavedRoute, setting: SavedRoute['alerts'], hours: SavedRoute['alertHours']) => {
    if (!uid || !setting) return;
    const version = (lineVersions.current.get(route.id) ?? 0) + 1;
    lineVersions.current.set(route.id, version);
    try {
      await writeAccount(`line:${route.id}`, (owner) => setRouteAlerts(owner, route.id, setting, hours));
      if (!isCurrentAccount() || lineVersions.current.get(route.id) !== version) return;
      const readiness = setting === 'off' ? Promise.resolve(true) : registerForRouteAlerts(uid).catch(() => false);
      void readiness.then((ready) => {
        if (isCurrentAccount() && lineVersions.current.get(route.id) === version) onFeedback(`${lineInWords(route.shortName || route.routeName)} alerts: ${describeRouteAlerts(setting, hours)}${ready ? '' : '. Preference saved; push notifications are not ready on this device. Check notification permissions.'}`);
      });
    } catch (error) {
      if (isCurrentAccount() && lineVersions.current.get(route.id) === version && !(error instanceof AccountWriteCancelled)) onFeedback('Alert preference could not be saved. Check your connection and try again.');
      throw error;
    }
  };
  const setLineAlerts = (route: SavedRoute, label: string) => {
    const option = ROUTE_ALERT_OPTIONS.find((candidate) => candidate.label === label);
    if (!uid || !option) return;
    if (option.value === 'custom') {
      setHoursPrompt({ id: route.id, route, setting: 'custom', hours: route.alertHours });
      return;
    }
    void saveLineAlerts(route, option.value, route.alertHours).catch(() => undefined);
  };
  // Added here, a line gets alerts at all times; it isn't starred (that's under Favorites).
  const addLine = async (line: IndexedLine) => {
    if (!uid) return;
    const id = `${line.agencyId}:${line.routeId}`;
    const existing = savedRoutes.find((route) => route.id === id);
    const name = lineInWords(badgeLabel({ agency: line.agencyDisplayName, shortName: line.shortName }));
    try {
      await writeAccount(`line:${id}`, (owner) => existing ? setRouteAlerts(owner, id, 'all') : saveRoute(owner, { ...savedRouteFromLine(line), favorite: false }));
      const ready = isCurrentAccount() && await registerForRouteAlerts(uid).catch(() => false);
      if (isCurrentAccount()) onFeedback(`${name} alerts: All times${ready ? '' : '. Push notifications are not ready on this device. Check notification permissions.'}`);
    } catch (error) {
      if (isCurrentAccount() && !(error instanceof AccountWriteCancelled)) onFeedback('Alerts could not be turned on. Check your connection and try again.');
      throw error;
    }
  };
  const alertLines = savedRoutes.filter((route) => route.alerts !== 'off');
  // Never: the line leaves this list; one that isn't starred has nothing left to keep, so it's removed.
  const turnOff = (route: SavedRoute) => {
    if (!uid) return;
    lineVersions.current.set(route.id, (lineVersions.current.get(route.id) ?? 0) + 1);
    const name = lineInWords(lineName(route));
    void writeAccount(`line:${route.id}`, (owner) => route.favorite ? setRouteAlerts(owner, route.id, 'off') : removeSavedRoute(owner, route.id)).then(
      () => { if (isCurrentAccount()) onFeedback(`${name} alerts off`); },
      (error) => { if (isCurrentAccount() && !(error instanceof AccountWriteCancelled)) onFeedback(`${name} alerts could not be turned off. Check your connection and try again.`); },
    );
  };
  const [promptOwner, setPromptOwner] = useState(uid);
  if (promptOwner !== uid) {
    setPromptOwner(uid);
    if (hoursPrompt) setHoursPrompt(null);
  }
  return (
    <>
      <Card>
        <ToggleRow label="Allow notifications" onChange={(value) => set('enabled', value)} testID="toggle-notifications" value={notifications.enabled} />
        {notifications.enabled ? (
          <>
            <ToggleRow label="Service alerts" onChange={(value) => set('serviceAlerts', value)} testID="toggle-service-alerts" value={notifications.serviceAlerts} />
            <ToggleRow label="Trip reminders" onChange={(value) => set('tripReminders', value)} testID="toggle-trip-reminders" value={notifications.tripReminders} />
            <ToggleRow label="Disruption updates" onChange={(value) => set('disruptions', value)} testID="toggle-disruptions" value={notifications.disruptions} />
          </>
        ) : null}
        {/* The home screen's occasional ask (nudgePrompt.ts); its "Don't ask again" turns this off. */}
        <ToggleRow label="Feedback & support popups" onChange={(value) => { updatePreferences({ supportPrompts: value }); onFeedback(value ? 'Feedback & support popups on' : 'Feedback & support popups off'); }} testID="toggle-support-prompts" value={preferences.supportPrompts} />
      </Card>
      <Text style={profile.sectionLabel}>During a trip</Text>
      <Card>
        {/* A notification needs notifications allowed; voice and vibration don't. */}
        {notifications.enabled ? (
          <ToggleRow label="Trip progress notification" onChange={(value) => { updatePreferences({ tripGuidance: { notification: value } }); onFeedback(value ? 'Trip progress will show on your lock screen' : 'Trip progress notification off'); }} testID="toggle-trip-notification" value={preferences.tripGuidance.notification} />
        ) : null}
        <ToggleRow label="Spoken directions" onChange={(value) => { updatePreferences({ tripGuidance: { voice: value } }); onFeedback(value ? 'Spoken directions on' : 'Spoken directions off'); }} testID="toggle-trip-voice" value={preferences.tripGuidance.voice} />
        <ToggleRow label="Vibrate at each step" onChange={(value) => { updatePreferences({ tripGuidance: { haptics: value } }); onFeedback(value ? 'Trip vibrations on' : 'Trip vibrations off'); }} testID="toggle-trip-haptics" value={preferences.tripGuidance.haptics} />
        <ToggleRow label="Hurry up reminders" onChange={(value) => { updatePreferences({ tripGuidance: { hurry: value } }); onFeedback(value ? 'Hurry up reminders on' : 'No more hurry up reminders'); }} testID="toggle-trip-hurry" value={preferences.tripGuidance.hurry} />
      </Card>
      <Text style={profile.sectionLabel}>Line alerts</Text>
      <Card>
        {alertLines.length === 0 ? (
          <SettingRow detail="Turn on alerts from a line's page, or add a line below." label="No lines with alerts" testID="notifications-no-saved-lines" />
        ) : alertLines.map((route) => (
          <LineAlertRow
            key={route.id}
            onSelect={(label) => {
              if (ROUTE_ALERT_OPTIONS.find((option) => option.label === label)?.value === 'off') turnOff(route);
              else setLineAlerts(route, label);
            }}
            route={route}
          />
        ))}
        {uid ? (
          <AddSavedLine
            buttonLabel="Get alerts for a line"
            intro="Its service alerts start at all times. Change when they come here."
            key={uid}
            onAdd={addLine}
            savedIds={alertLines.map((route) => route.id)}
            testPrefix="notifications-add-line"
          />
        ) : null}
      </Card>
      <Text style={profile.note} testID="notifications-not-sent">{"Line alerts arrive as push notifications in the Android and iOS app; the web app doesn't receive them."}</Text>
      <RouteAlertsPrompt
        onClose={() => setHoursPrompt(null)}
        onDone={async (setting, hours) => {
          const prompt = hoursPrompt;
          if (!prompt) return;
          await saveLineAlerts(prompt.route, setting, hours);
          if (isCurrentAccount()) setHoursPrompt((current) => current === prompt ? null : current);
        }}
        request={hoursPrompt}
      />
    </>
  );
}

const MAX_LINE_RESULTS = 6;

/** A saved line's short name for messages: "PJ", "S93". */
function lineName(route: SavedRoute): string {
  return badgeLabel({ agency: route.agencyName, shortName: route.shortName || route.routeName });
}

/** The words for a line's alert setting: "All times", "7:00 AM – 7:00 PM". */
const alertSummary = (route: SavedRoute) => describeRouteAlerts(route.alerts === 'peak' ? 'custom' : route.alerts, route.alertHours);

/**
 * A line with alerts on: its badge, name and when alerts come, all on one row. Tapping it opens
 * the choices underneath (All times, Custom hours, Never); Never takes it off the list.
 */
function LineAlertRow({ onSelect, route }: { onSelect: (label: string) => void; route: SavedRoute }) {
  const { page } = useStyles();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const label = lineName(route);
  const selected = ROUTE_ALERT_OPTIONS.find((option) => option.value === (route.alerts === 'peak' ? 'custom' : route.alerts))?.label ?? 'Never';
  return (
    <View style={page.lineBlock} testID={`favorite-line-${route.id}`}>
      <PressableScale
        accessibilityHint="Choose when its alerts come"
        accessibilityLabel={`${lineInWords(label)}, ${route.routeName}, alerts ${alertSummary(route)}`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((current) => !current)}
        style={page.lineHeader}
        testID={`line-alerts-${route.id}`}
      >
        <RouteBadge agency={route.agencyName} color={route.color} mode={transitModeForAgency(route.agencyName)} shortName={label} size="small" />
        <View style={page.lineCopy}>
          <Text numberOfLines={1} style={page.lineTitle}>{route.routeName || lineInWords(label)}</Text>
          <Text numberOfLines={1} style={page.lineSubtitle}>{route.agencyName}</Text>
        </View>
        <Text numberOfLines={1} style={page.lineAlertValue}>{alertSummary(route)}</Text>
        <Icon color={colors.mutedInk} name={open ? 'collapse' : 'expand'} size={16} />
      </PressableScale>
      {open ? (
        <View style={page.segments}>
          {ROUTE_ALERT_OPTIONS.map(({ label: option }) => {
            const on = selected === option;
            return (
              <Pressable
                accessibilityLabel={`${lineInWords(label)} alerts: ${option}`}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                key={option}
                onPress={() => onSelect(option)}
                style={[page.segment, on && page.segmentOn]}
                testID={`line-alerts-${route.id}-${option.toLowerCase().replaceAll(' ', '-')}`}
              >
                <Text numberOfLines={1} style={[page.segmentText, on && page.segmentTextOn]}>{option}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** Settings -> Favorites' starred lines: each with a star to unstar it, then a row to star another. */
export function FavoriteLinesSettings({ onFeedback }: PageProps) {
  const { page, profile } = useStyles();
  const { colors } = useTheme();
  const { user } = useAuth();
  const uid = user?.isAnonymous ? undefined : user?.uid;
  const { run: writeAccount, isCurrent: isCurrentAccount } = useAccountWrites(user?.uid);
  const [saved, setSaved] = useState<{ uid: string; routes: readonly SavedRoute[] } | null>(null);
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeToSavedRoutes(uid, (routes) => setSaved({ uid, routes }));
  }, [uid]);
  const savedRoutes = saved && saved.uid === uid ? saved.routes : [];
  const starred = savedRoutes.filter((route) => route.favorite);
  if (!uid) return null;
  // Unstarred, a line with alerts keeps them (under Notifications); one without has nothing left, so it's removed.
  const unstar = (route: SavedRoute) => {
    const name = lineInWords(lineName(route));
    void writeAccount(`line:${route.id}`, (owner) => route.alerts !== 'off' ? setRouteFavorite(owner, route.id, false) : removeSavedRoute(owner, route.id)).then(
      () => { if (isCurrentAccount()) onFeedback(`${name} removed from Favorite Lines`); },
      (error) => { if (isCurrentAccount() && !(error instanceof AccountWriteCancelled)) onFeedback(`${name} could not be removed. Check your connection and try again.`); },
    );
  };
  // Starred here as in Route View: its service alerts start at all times, as a star there does.
  const addLine = async (line: IndexedLine) => {
    const id = `${line.agencyId}:${line.routeId}`;
    const existing = savedRoutes.find((route) => route.id === id);
    const name = lineInWords(badgeLabel({ agency: line.agencyDisplayName, shortName: line.shortName }));
    try {
      await writeAccount(`line:${id}`, (owner) => existing ? setRouteFavorite(owner, id, true) : saveRoute(owner, { ...savedRouteFromLine(line), favorite: true }));
      if (!existing) void registerForRouteAlerts(uid).catch(() => false);
      if (isCurrentAccount()) onFeedback(`${name} added to Favorite Lines`);
    } catch (error) {
      if (isCurrentAccount() && !(error instanceof AccountWriteCancelled)) onFeedback('Favorite line could not be saved. Check your connection and try again.');
      throw error;
    }
  };
  return (
    <>
      <Text style={profile.sectionLabel}>Favorite lines</Text>
      <Card>
        {starred.length === 0 ? (
          <SettingRow detail="Tap the star on a line, or add one below." label="No Favorite Lines yet" testID="favorites-no-lines" />
        ) : starred.map((route) => {
          const label = lineName(route);
          return (
            <View key={route.id} style={[page.lineBlock, page.lineHeader]} testID={`favorites-line-${route.id}`}>
              <RouteBadge agency={route.agencyName} color={route.color} mode={transitModeForAgency(route.agencyName)} shortName={label} size="small" />
              <View style={page.lineCopy}>
                <Text numberOfLines={1} style={page.lineTitle}>{route.routeName || lineInWords(label)}</Text>
                <Text numberOfLines={1} style={page.lineSubtitle}>{route.agencyName}</Text>
              </View>
              <PressableScale
                accessibilityLabel={`Remove ${lineInWords(label)} from Favorite Lines`}
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => unstar(route)}
                style={page.starButton}
                testID={`favorites-line-unstar-${route.id}`}
              >
                <Icon color={colors.highlight} name="favorite" size={22} />
              </PressableScale>
            </View>
          );
        })}
        <AddSavedLine
          buttonLabel="Add a favorite line"
          intro="It's starred like a line saved in Route View, and leads Nearby and your widget."
          key={uid}
          onAdd={addLine}
          savedIds={starred.map((route) => route.id)}
          testPrefix="favorites-add-line"
        />
      </Card>
    </>
  );
}

/** A row that opens a search of every line by code or name; picking one hands it to `onAdd`. */
function AddSavedLine({ buttonLabel, intro, onAdd, savedIds, testPrefix }: { buttonLabel: string; intro: string; onAdd: (line: IndexedLine) => Promise<void>; savedIds: readonly string[]; testPrefix: string }) {
  const { page } = useStyles();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const index = useLineIndex(open);
  const trimmed = query.trim();
  const results = index && trimmed
    ? searchLineIndex(index, trimmed).filter((line) => !savedIds.includes(`${line.agencyId}:${line.routeId}`)).slice(0, MAX_LINE_RESULTS)
    : [];
  const add = async (line: IndexedLine) => {
    if (pending.current) return;
    pending.current = true;
    const id = `${line.agencyId}:${line.routeId}`;
    setAdding(id);
    try {
      await onAdd(line);
      if (mounted.current) setQuery('');
    } catch {
      // Offline or refused: the line just isn't added, and stays in the results to try again.
    } finally {
      pending.current = false;
      if (mounted.current) setAdding(null);
    }
  };
  const close = () => { setOpen(false); setQuery(''); };
  return (
    <>
      <PressableScale accessibilityRole="button" onPress={() => setOpen(true)} style={page.addLineRow} testID={testPrefix}>
        <View style={page.addLineIcon}><Icon color={colors.onPrimary} name="add" size={18} /></View>
        <Text style={page.addLineText}>{buttonLabel}</Text>
      </PressableScale>
      <SheetModal backdropTestID={`${testPrefix}-backdrop`} onClose={close} visible={open}>
          <SheetPanel style={page.sheet} testID={`${testPrefix}-panel`}>
            <Text style={page.sheetTitle}>{buttonLabel}</Text>
            <Text style={page.lineSubtitle}>{intro}</Text>
            <TextInput
              accessibilityLabel="Search lines"
              editable={adding == null}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={true}
              onChangeText={setQuery}
              placeholder="Line or route, like 51, E, or Port Jefferson"
              placeholderTextColor={colors.mutedInk}
              returnKeyType="search"
              style={[page.input, page.sheetInput]}
              testID={`${testPrefix}-input`}
              value={query}
            />
            <ScrollView keyboardShouldPersistTaps="handled" style={page.sheetResults}>
              {trimmed && !index ? <Text style={page.lineEmpty}>Loading lines…</Text> : null}
              {trimmed && index && results.length === 0 ? <Text style={page.lineEmpty} testID={`${testPrefix}-empty`}>No lines match</Text> : null}
              {results.map((line) => {
                const id = `${line.agencyId}:${line.routeId}`;
                const label = badgeLabel({ agency: line.agencyDisplayName, shortName: line.shortName });
                return (
                  <PressableScale
                    accessibilityLabel={`Add ${line.agencyDisplayName} ${lineInWords(label)}, ${line.routeName}`}
                    accessibilityRole="button"
                    disabled={adding != null}
                    key={id}
                    onPress={() => void add(line)}
                    style={page.lineRow}
                    testID={`${testPrefix}-${line.agencyId}-${line.routeId}`}
                  >
                    <RouteBadge agency={line.agencyDisplayName} color={line.color} mode={transitModeForAgency(line.agencyDisplayName)} shortName={label} size="small" />
                    <View style={page.lineCopy}>
                      <Text numberOfLines={1} style={page.lineTitle}>{line.routeName || lineInWords(label)}</Text>
                      <Text numberOfLines={1} style={page.lineSubtitle}>{line.agencyDisplayName}</Text>
                    </View>
                    {adding === id ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="add" size={22} />}
                  </PressableScale>
                );
              })}
            </ScrollView>
            <PressableScale accessibilityRole="button" onPress={close} style={[page.button, page.primaryButton, page.sheetDone]} testID={`${testPrefix}-done`}>
              <Text style={page.primaryButtonText}>Done</Text>
            </PressableScale>
          </SheetPanel>
      </SheetModal>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Accessibility

const textSizeOptions: readonly { label: string; value: TextSize }[] = [
  { label: 'Compact', value: 'compact' },
  { label: 'Default', value: 'default' },
  { label: 'Large', value: 'large' },
];

export function AccessibilitySettings({ onFeedback }: PageProps) {
  const { profile } = useStyles();
  const { easyMode, highContrast, leftHanded, pathlingMotion, reducedMotion, setHighContrast, setEasyMode, setLeftHanded, setPathlingMotion, setReducedMotion, setTextSize, textSize } = useAppSettings();
  const { preferences, updatePreferences } = useUserPreferences();
  return (
    <>
      <Card>
        <ToggleRow label="Easy mode" onChange={(value) => { setEasyMode(value); onFeedback(value ? 'Easy mode on' : 'Easy mode off'); }} testID="toggle-easy-mode" value={easyMode} />
      </Card>
      <Text style={profile.note} testID="easy-mode-note">Bigger text, Pathlings that stay still, and fewer buttons when planning a trip and riding.</Text>
      <Card>
        <ToggleRow label="Left-handed mode" onChange={(value) => { setLeftHanded(value); onFeedback(value ? 'Left-handed mode on' : 'Left-handed mode off'); }} testID="toggle-left-handed" value={leftHanded} />
      </Card>
      <Text style={profile.note} testID="left-handed-note">Moves the map buttons and GO to the left, within reach of your left thumb when your other hand is on the railing.</Text>
      <Card>
        <ChoiceRow
          label="Text size"
          onSelect={(label) => {
            const option = textSizeOptions.find((item) => item.label === label);
            if (!option) return;
            setTextSize(option.value);
            onFeedback(`Text size set to ${label}`);
          }}
          options={textSizeOptions.map((item) => item.label)}
          selected={textSizeOptions.find((item) => item.value === textSize)?.label ?? 'Default'}
          testPrefix="text-size"
        />
        <ToggleRow label="Reduce motion" onChange={(value) => { setReducedMotion(value); onFeedback(value ? 'Motion reduced' : 'Motion restored'); }} testID="toggle-reduced-motion" value={reducedMotion} />
        <ToggleRow label="Pathling animations" onChange={(value) => { setPathlingMotion(value); onFeedback(value ? 'Pathlings can move and talk' : 'Pathlings will stay still'); }} testID="toggle-pathling-motion" value={pathlingMotion} />
        <ToggleRow label="High contrast" onChange={(value) => { setHighContrast(value); onFeedback(value ? 'High contrast on' : 'High contrast off'); }} testID="toggle-high-contrast" value={highContrast} />
        <ToggleRow label="Step-free routes" onChange={(value) => { updatePreferences({ stepFree: value }); onFeedback('Step-free preference saved'); }} testID="toggle-step-free" value={preferences.stepFree} />
      </Card>
      <Text style={profile.note} testID="step-free-note">Station access comes from the MTA and can change when an elevator is out. Every bus and ferry is step-free. Google&apos;s transit planner doesn&apos;t report step-free access, so trips are checked against the MTA&apos;s and each agency&apos;s station lists: one using a station without access is marked with a red slashed wheelchair and listed last.</Text>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Travel preferences

const modeLabels: Record<TransitMode, string> = { subway: 'Subway', bus: 'Bus', rail: 'Commuter rail', ferry: 'Ferry' };

const FARE_TYPE_LABELS: Record<FareType, string> = { full: 'Full fare', reduced: 'Reduced fare', student: 'K-12 student', college: 'College student', fairFares: 'Fair Fares' };

export function walkOnlyLabel(minutes: number | null) {
  return minutes === null ? 'Off' : `Up to ${minutes} min`;
}

const UNIT_LABELS: Record<Units, string> = { us: 'Miles and feet', metric: 'Kilometers and meters' };

/** Which agencies' lines lead Nearby: a switch between the rider's ranking and closest first, and the ranking itself. */
function NearbyOrder({ onFeedback }: PageProps) {
  const { profile } = useStyles();
  const { colors } = useTheme();
  const { preferences, updatePreferences } = useUserPreferences();
  const { units } = preferences;
  const { agencyOrder, ranked } = preferences.nearby;
  const changed = agencyOrder.some((agency, index) => agency !== DEFAULT_AGENCY_ORDER[index]);
  return (
    <>
      <Text style={profile.sectionLabel}>Nearby order</Text>
      <Card>
        <ToggleRow label="Rank agencies" onChange={(value) => { updatePreferences({ nearby: { ranked: value } }); onFeedback(value ? 'Nearby follows your ranking' : 'Nearby shows the closest lines first'); }} testID="toggle-rank-agencies" value={ranked} />
        {ranked ? (
          <ReorderList
            icon={(agency) => <Icon color={colors.mutedInk} name={transitModeForAgency(agency)} size={20} />}
            items={agencyOrder}
            onReorder={(next, moved) => {
              updatePreferences({ nearby: { agencyOrder: next } });
              onFeedback(`${moved} is now number ${next.indexOf(moved) + 1}`);
            }}
            testPrefix="agency"
          />
        ) : null}
        {ranked && changed ? <SettingRow label="Reset order" onPress={() => { updatePreferences({ nearby: { agencyOrder: [...DEFAULT_AGENCY_ORDER] } }); onFeedback('Agency order reset'); }} testID="agency-order-reset" /> : null}
      </Card>
      <Text style={profile.note} testID="agency-order-note">{ranked
        ? `Lines within about a 10-minute walk, or ${units === 'metric' ? '3 km' : '2 miles'} for commuter rail, show in this order. Hold the lines on the right to drag an agency. Farther lines follow, closest first. Your Favorite Lines always lead.`
        : 'The closest lines show first. Your Favorite Lines always lead.'}</Text>
    </>
  );
}

/** The walking slider's stops, least first: each is a limit on a trip's walking. */
const WALK_STOPS = WALK_LIMIT_OPTIONS;
/** At these limits and under, trips are also ranked for less walking. */
const LESS_WALKING_UP_TO = 10;

export function walkStopLabel(minutes: number | null) {
  return minutes === null ? 'Any amount' : `Up to ${minutes} min`;
}

export function TravelSettings({ onFeedback }: PageProps) {
  const { page, profile } = useStyles();
  const { preferences, updatePreferences } = useUserPreferences();
  const { travel } = preferences;
  const [pickingWalkOnly, setPickingWalkOnly] = useState(false);
  const walkIndex = Math.max(0, WALK_STOPS.indexOf(travel.maxWalkMinutes));
  const toggleMode = (mode: TransitMode) => {
    const enabled = travel.modes.includes(mode);
    if (enabled && travel.modes.length === 1) {
      onFeedback('Keep at least one mode');
      return;
    }
    const modes = enabled ? travel.modes.filter((item) => item !== mode) : ALL_TRANSIT_MODES.filter((item) => item === mode || travel.modes.includes(item));
    updatePreferences({ travel: { modes } });
    onFeedback('Travel preferences saved');
  };
  const setWalking = (index: number) => {
    const minutes = WALK_STOPS[index] ?? null;
    updatePreferences({ travel: { maxWalkMinutes: minutes, allowWalking: minutes === null || minutes > LESS_WALKING_UP_TO } });
    onFeedback(minutes === null ? 'Any amount of walking' : `Walking up to ${minutes} min`);
  };
  return (
    <>
      <Text style={profile.sectionLabel}>What you take</Text>
      <Card>
        <View style={profile.choiceBlock}>
          <Text style={profile.settingText}>Preferred modes</Text>
          <View style={profile.choices}>
            {ALL_TRANSIT_MODES.map((mode) => {
              const selected = travel.modes.includes(mode);
              return (
                <PressableScale accessibilityRole="checkbox" accessibilityState={{ checked: selected }} key={mode} onPress={() => toggleMode(mode)} style={[profile.choice, selected && profile.choiceSelected]} testID={`travel-mode-${mode}`}>
                  <Text style={[profile.choiceText, selected && profile.choiceTextSelected]}>{modeLabels[mode]}</Text>
                </PressableScale>
              );
            })}
          </View>
        </View>
        <View style={[profile.choiceBlock, page.lastBlock]}>
          <Text style={profile.settingText}>Preferred agencies</Text>
          <Text style={profile.settingDetail} testID="settings-agency-note">Their lines lead Nearby, map routes and search.</Text>
          <View style={page.agencyPicker}>
            <AgencyPicker
              align="start"
              onChange={(next) => {
                // Picked agencies move to the top of the Nearby ranking, keeping their order there.
                updatePreferences({ agencies: next, nearby: { agencyOrder: orderWithPicks(preferences.nearby.agencyOrder, next) } });
                onFeedback(next.length > 0 ? 'Your agencies come first' : 'No agencies picked');
              }}
              selected={preferences.agencies}
              testID="settings-agency"
            />
          </View>
        </View>
      </Card>
      <Text style={profile.sectionLabel}>How you get there</Text>
      <Card>
        <View style={profile.choiceBlock}>
          <View style={page.sliderHeader}>
            <Text style={profile.settingText}>Walking</Text>
            <Text style={page.sliderValue} testID="walking-value">{walkStopLabel(WALK_STOPS[walkIndex] ?? null)}</Text>
          </View>
          <StepSlider
            accessibilityLabel="Walking"
            count={WALK_STOPS.length}
            describe={(index) => walkStopLabel(WALK_STOPS[index] ?? null)}
            ends={['Less', 'Any amount']}
            onChange={setWalking}
            testID="walking-slider"
            value={walkIndex}
          />
        </View>
        <ToggleRow detail="Fewer changes, even if it takes a bit longer" label="Fewer transfers" onChange={(value) => { updatePreferences({ travel: { fewerTransfers: value } }); onFeedback(value ? 'Trips with fewer transfers come first' : 'Fastest trips come first'); }} testID="toggle-fewer-transfers" value={travel.fewerTransfers} />
        <SettingRow detail={walkOnlyLabel(travel.walkOnlyMaxMinutes)} label="Walk the whole way" onPress={() => setPickingWalkOnly((open) => !open)} testID="walk-only-limit" />
        {pickingWalkOnly ? (
          <View style={[profile.choices, page.limitChoices]} testID="walk-only-picker">
            {WALK_ONLY_OPTIONS.map((minutes) => {
              const selected = travel.walkOnlyMaxMinutes === minutes;
              const label = minutes === null ? 'Off' : `${minutes} min`;
              return (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  key={label}
                  onPress={() => {
                    updatePreferences({ travel: { walkOnlyMaxMinutes: minutes } });
                    setPickingWalkOnly(false);
                    onFeedback(minutes === null ? 'Walking the whole way turned off' : `Walking the whole way shown up to ${label}`);
                  }}
                  style={[profile.choice, selected && profile.choiceSelected]}
                  testID={`walk-only-${minutes ?? 'off'}`}
                >
                  <Text style={[profile.choiceText, selected && profile.choiceTextSelected]}>{label}</Text>
                </PressableScale>
              );
            })}
          </View>
        ) : null}
      </Card>
      <Text style={profile.note} testID="walking-note">{"Slide toward Less and trips with the least walking come first; trips that walk more than your limit are hidden when another trip fits. Walking the whole way shows with your trips when it's within its own limit."}</Text>
      <NearbyOrder onFeedback={onFeedback} />
      <Text style={profile.sectionLabel}>Units and fares</Text>
      <Card>
        <ChoiceRow
          label="Distances"
          onSelect={(label) => { updatePreferences({ units: label === UNIT_LABELS.metric ? 'metric' : 'us' }); onFeedback(label === UNIT_LABELS.metric ? 'Distances show in kilometers' : 'Distances show in miles'); }}
          options={Object.values(UNIT_LABELS)}
          selected={UNIT_LABELS[preferences.units]}
          testPrefix="units"
        />
        <ChoiceRow
          label="Fare type"
          onSelect={(label) => { updatePreferences({ travel: { fareType: (Object.keys(FARE_TYPE_LABELS) as FareType[]).find((type) => FARE_TYPE_LABELS[type] === label) ?? 'full' } }); onFeedback('Fare type saved'); }}
          options={Object.values(FARE_TYPE_LABELS)}
          selected={FARE_TYPE_LABELS[travel.fareType]}
          testPrefix="fare-type"
        />
      </Card>
      <Text style={profile.note} testID="fare-type-note">{"Reduced is for riders 65 or older, with a qualifying disability, or on Medicare; agencies may ask for proof. Pathly doesn't ask your age, and this choice stays on this device. Where a reduced fare isn't known, the full fare shows.\n\nYoung children ride free with a paying adult: up to 3 kids 44 inches or under on the subway and local buses, and kids under 5 on the LIRR."}</Text>
      <Text style={profile.note} testID="fare-student-note">K-12 student uses a school-issued Student OMNY card or NICE pass. College students get no MTA discount; Suffolk buses charge students 14 to 22 less with an ID. Fair Fares is New York City&apos;s half-price program for low-income riders. Children under 44 inches ride subways and local buses free with a paying adult.</Text>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Privacy

type PermissionState = { status: 'granted' | 'denied' | 'undetermined' | 'unknown'; canAskAgain: boolean };

/** The device's real location permission, re-read whenever the app comes back to the foreground. */
function useLocationPermission() {
  const [permission, setPermission] = useState<PermissionState>({ status: 'unknown', canAskAgain: true });
  const read = useCallback(() => Location.getForegroundPermissionsAsync().then(
    (result) => setPermission({ status: result.status as PermissionState['status'], canAskAgain: result.canAskAgain !== false }),
    () => setPermission({ status: 'unknown', canAskAgain: false }),
  ), []);
  useEffect(() => {
    void read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => subscription.remove();
  }, [read]);
  return { permission, read };
}

const permissionDetail: Record<PermissionState['status'], string> = {
  granted: 'Allowed. Maps and trips start from where you are',
  denied: 'Not allowed. Tap to change it in settings',
  undetermined: 'Not asked yet. Tap to allow',
  unknown: 'Unavailable on this device',
};

export function PrivacySettings({ onFeedback }: PageProps) {
  const { user } = useAuth();
  const { page } = useStyles();
  const { preferences, updatePreferences } = useUserPreferences();
  const { permission, read } = useLocationPermission();
  const [exporting, setExporting] = useState(false);
  const [confirmingClearSearches, setConfirmingClearSearches] = useState(false);

  const clearSearches = async () => {
    setConfirmingClearSearches(false);
    if (!user) return;
    try {
      const cleared = await clearSearchHistory(user.uid);
      onFeedback(cleared > 0 ? 'Search history cleared' : 'No search history to clear');
    } catch {
      onFeedback('Your search history could not be cleared. Check your connection and try again.');
    }
  };

  const changeLocation = async () => {
    if (permission.status === 'undetermined' || (permission.status === 'denied' && permission.canAskAgain && Platform.OS !== 'web')) {
      try {
        await Location.requestForegroundPermissionsAsync();
      } catch {
        // Read back whatever the device decided.
      }
      await read();
      return;
    }
    if (Platform.OS === 'web') {
      onFeedback('Change location access for this site in your browser’s site settings');
      return;
    }
    await Linking.openSettings().catch(() => onFeedback('Open your device settings to change location access'));
  };

  const download = async () => {
    if (!user || exporting) return;
    setExporting(true);
    try {
      const data = await exportUserData(user);
      const how = await shareUserData(data);
      onFeedback(how === 'downloaded' ? 'Your data was downloaded as pathly-data.json' : 'Your data is ready to save or share');
    } catch {
      onFeedback('Your data could not be exported. Check your connection and try again.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Card>
        <SettingRow detail="pathly.web.app/privacy" label="Privacy policy" onPress={() => void openLink(PRIVACY_POLICY_URL, onFeedback)} testID="privacy-policy" />
        <SettingRow detail={permissionDetail[permission.status]} label="Location access" onPress={permission.status === 'unknown' ? undefined : () => void changeLocation()} testID="privacy-location" />
        {user ? <SettingRow detail="Removes your recent searches. Favorites and trips stay." label="Clear search history" onPress={() => setConfirmingClearSearches(true)} testID="privacy-clear-searches" /> : null}
        {user?.isAnonymous ? null : <>
        <ToggleRow label="Share my rides" onChange={(value) => { updatePreferences({ shareRides: value }); onFeedback(value ? 'Ride sharing on' : 'Ride sharing off'); }} testID="toggle-share-rides" value={preferences.shareRides} />
        <SettingRow detail={exporting ? 'Preparing your data…' : undefined} label="Download your data" onPress={() => void download()} testID="privacy-download" />
        </>}
      </Card>
      {user?.isAnonymous ? null : <Text style={page.lineSubtitle} testID="share-rides-note">{"When you're on a vehicle during an active trip or with Route View open, your location helps place it for other riders, who see your avatar next to it, never your name. It's used only while you're moving with the vehicle, and it's erased about 90 seconds after you stop."}</Text>}
      <ConfirmDialog
        body="Your recent searches will be removed from this account on every device. Favorites and recent trips stay."
        confirmLabel="Clear"
        destructive={true}
        onCancel={() => setConfirmingClearSearches(false)}
        onConfirm={() => void clearSearches()}
        testID="clear-searches-dialog"
        title="Clear search history?"
        visible={confirmingClearSearches}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Help & About


/** Opens a web page, saying where it is when it can't open. */
export async function openLink(url: string, onFeedback: (message: string) => void): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    onFeedback(`See ${url}`);
  }
}

/** Opens an email to support (or the issue tracker), saying where to write when that can't open. */
export async function contactSupport(onFeedback: (message: string) => void): Promise<void> {
  const url = SUPPORT_EMAIL ? `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Pathly support')}` : ISSUES_URL;
  try {
    await Linking.openURL(url);
  } catch {
    onFeedback(SUPPORT_EMAIL ? `Email ${SUPPORT_EMAIL} for support` : `Report problems at ${ISSUES_URL}`);
  }
}

const FAQ: readonly { q: string; a: string }[] = [
  { q: 'Where does Pathly work?', a: 'Pathly plans trips and shows live times for transit around New York, Long Island and New Jersey, including the LIRR, Metro-North, MTA subway and buses, NICE and Suffolk County buses, NYC Ferry, and PATH.' },
  { q: 'Where do arrival times come from?', a: 'Live times come from each agency’s real-time feed when one is available, marked with a live signal. Otherwise Pathly shows the published timetable.' },
  { q: 'How are trips planned?', a: 'Pathly plans trips itself from the transit agencies’ schedules and live data. Your travel preferences set the modes, sorting, and walking used for each new search.' },
  { q: 'How do I add a favorite?', a: 'Tap the star on a trip, or go to Settings > Favorites to set Home, Work, and other places.' },
  { q: 'Why can’t Pathly find my location?', a: 'Check Settings > Privacy > Location access. Without it, Pathly centers on Stony Brook and you can search for a starting point.' },
];

const TERMS: readonly string[] = [
  'Pathly is a prototype trip planner provided as is, without warranty.',
  'Schedules, live times, fares, and trip plans come from transit agencies’ data and can be late, incomplete, or wrong. Check official agency sources for critical travel.',
  'Don’t use Pathly while driving or in ways that put you or others at risk.',
  'Place search results come from Google and are subject to Google’s terms.',
];

/**
 * Where the map, its labels, and Pathly's data come from. OpenStreetMap's license (ODbL) asks for its
 * credit on the map too (MapCredit); the renderer's (BSD) and font's (SIL OFL) ask for their notices
 * somewhere in the app; the government sources are public domain and credited as their publishers ask.
 */
const CREDITS: readonly { id: string; label: string; detail: string; url?: string }[] = [
  { id: 'osm', label: 'Streets, footpaths, lakes, transit ways, and walking routes © OpenStreetMap contributors', detail: 'Open Database License', url: 'https://www.openstreetmap.org/copyright' },
  { id: 'census', label: 'Map data: U.S. Census Bureau', detail: 'TIGER/Line water, parks, railroads, and places; population estimates', url: 'https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html' },
  { id: 'usgs', label: 'Place names: U.S. Geological Survey', detail: 'Geographic Names Information System', url: 'https://www.usgs.gov/us-board-on-geographic-names/domestic-names' },
  { id: 'usgs-trails', label: 'Trails: U.S. Geological Survey', detail: 'National Digital Trails', url: 'https://www.usgs.gov/national-digital-trails' },
  { id: 'nyc', label: 'Buildings and plazas: City of New York', detail: 'NYC Open Data building footprints and planimetric plazas', url: 'https://opendata.cityofnewyork.us' },
  { id: 'fema', label: 'Buildings outside NYC: FEMA', detail: 'USA Structures, from the USGS National Map', url: 'https://gis-fema.hub.arcgis.com/pages/usa-structures' },
  { id: 'wikidata', label: 'Landmarks: Wikidata', detail: 'Public domain (CC0)', url: 'https://www.wikidata.org' },
  { id: 'natural-earth', label: 'Made with Natural Earth', detail: 'Coastlines and cities around the region', url: 'https://www.naturalearthdata.com' },
  {
    id: 'maplibre',
    label: 'Map display: MapLibre',
    detail: '© MapLibre contributors, © Mapbox · BSD license',
    url: Platform.OS === 'web' ? 'https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt' : 'https://github.com/maplibre/maplibre-native/blob/main/LICENSE.md',
  },
  { id: 'nunito', label: 'Map labels: Nunito', detail: '© The Nunito Project Authors · SIL Open Font License', url: 'https://github.com/googlefonts/nunito' },
  { id: 'transit', label: 'Schedules and live times', detail: 'MTA, NICE, Suffolk County Transit, NYC Ferry, and NYC DOT' },
  { id: 'google', label: 'Place search: Google', detail: 'Google Places', url: 'https://maps.google.com/help/terms_maps/' },
];
/** The full policy, with account deletion, as Google Play links to it (mobile/public/privacy). */
export const PRIVACY_POLICY_URL = 'https://pathly.web.app/privacy';

/** The FAQ page, answers showing. */
export function FaqSettings() {
  const { page } = useStyles();
  return <Card><View style={page.doc} testID="faq-content">{FAQ.map((item) => <View key={item.q} style={page.docItem}><Text style={page.docHeading}>{item.q}</Text><Text style={page.docBody}>{item.a}</Text></View>)}</View></Card>;
}

/** About's policies and credits. */
export function LegalSettings({ onFeedback }: PageProps) {
  const { page, profile } = useStyles();
  const [termsOpen, setTermsOpen] = useState(false);
  return (
    <>
      <Card>
        {/* The whole policy, the same page Google Play links to, rather than a shorter copy in the app. */}
        <SettingRow detail="pathly.web.app/privacy" label="Privacy policy" onPress={() => void openLink(PRIVACY_POLICY_URL, onFeedback)} testID="about-privacy" />
        <SettingRow label="Terms of use" onPress={() => setTermsOpen((open) => !open)} testID="about-terms" />
        {termsOpen ? <View style={page.doc} testID="about-terms-content">{TERMS.map((line) => <Text key={line} style={[page.docBody, page.docItem]}>{line}</Text>)}</View> : null}
      </Card>
      <Text style={profile.sectionLabel}>Credits</Text>
      <Card>
        {CREDITS.map((credit) => (
          <SettingRow
            detail={credit.detail}
            key={credit.id}
            label={credit.label}
            onPress={credit.url ? () => void openLink(credit.url!, onFeedback) : undefined}
            testID={`about-credit-${credit.id}`}
          />
        ))}
      </Card>
    </>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  sheetViewport: { flex: 1, justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 540, maxHeight: '80%', alignSelf: 'center', gap: 6, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 30, backgroundColor: colors.surface },
  sheetTitle: { color: colors.ink, ...typography.sectionHeading, fontSize: 18 },
  sheetInput: { marginTop: 8 },
  sheetResults: { flexGrow: 0, minHeight: 60 },
  sheetDone: { marginTop: 8 },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  lineCopy: { flex: 1, minWidth: 0 },
  lineTitle: { color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 15 },
  lineSubtitle: { color: colors.mutedInk, fontFamily: fontFamilies.semibold, fontSize: 12 },
  lineEmpty: { color: colors.mutedInk, fontFamily: fontFamilies.semibold, fontSize: 13, paddingVertical: 6 },
  lineBlock: { borderBottomWidth: 1, borderBottomColor: colors.border },
  lineHeader: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 15, paddingVertical: 10 },
  lineAlertValue: { maxWidth: '38%', color: colors.primary, fontFamily: fontFamilies.extraBold, fontSize: 13 },
  starButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20 },
  segments: { flexDirection: 'row', gap: 4, marginHorizontal: 15, marginBottom: 14, padding: 4, borderRadius: radii.pill, backgroundColor: colors.background },
  segment: { minHeight: 36, flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, borderRadius: radii.pill },
  segmentOn: { backgroundColor: colors.primary },
  segmentText: { color: colors.mutedInk, fontFamily: fontFamilies.extraBold, fontSize: 13 },
  segmentTextOn: { color: colors.onPrimary },
  addLineRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 15 },
  addLineIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.primary },
  addLineText: { color: colors.primary, ...typography.bodyStrong, fontSize: 15 },
  editBlock: { padding: 15, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  input: { minHeight: 46, paddingHorizontal: 13, borderWidth: 1, borderColor: colors.border, borderRadius: radii.control, color: colors.ink, backgroundColor: colors.background, ...typography.body, fontSize: 15 },
  buttonRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  button: { minHeight: 40, minWidth: 84, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: radii.pill },
  primaryButton: { backgroundColor: colors.primary },
  primaryButtonText: { color: colors.onPrimary, fontFamily: fontFamilies.extraBold, fontSize: 14 },
  secondaryButton: { backgroundColor: colors.background },
  secondaryButtonText: { color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 14 },
  limitChoices: { marginTop: 0, padding: 15, borderBottomWidth: 1, borderBottomColor: colors.border },
  lastBlock: { borderBottomWidth: 0 },
  agencyPicker: { marginTop: 12 },
  sliderHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6 },
  sliderValue: { color: colors.primary, fontFamily: fontFamilies.extraBold, fontSize: 14 },
  dangerCard: { gap: 10, marginTop: 16, padding: 15, borderWidth: 1, borderColor: colors.red, borderRadius: radii.card, backgroundColor: colors.surface },
  dangerTitle: { color: colors.red, ...typography.bodyStrong, fontSize: 15 },
  dangerBody: { color: colors.mutedInk, ...typography.metadata },
  dangerButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: colors.red },
  dangerButtonText: { color: colors.white, fontFamily: fontFamilies.extraBold, fontSize: 15 },
  disabled: { opacity: 0.5 },
  error: { color: colors.red, ...typography.metadata },
  doc: { gap: 10, paddingHorizontal: 15, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surfaceMuted },
  docItem: { gap: 3 },
  docHeading: { color: colors.ink, ...typography.bodyStrong },
  docBody: { color: colors.mutedInk, ...typography.body },
});
