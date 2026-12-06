import { useRef, useState, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { addressAfterHeading } from '../data/placesSearch';
import { useRouteColor } from '../data/routeColors';
import { withAlpha } from '../data/routeDirection';
import { routes, type ServiceAlert } from '../data/transit';
import type { TripLegNote } from '../data/tripLive';
import { formatDurationMinutes } from '../data/tripPlanning';
import { useClock } from '../hooks/useClock';
import { useViewportSize } from '../hooks/useViewportSize';

import { ThemedStatusBar, useTheme, useThemedStyles } from '../theme/AppSettings';
import { useLayoutEase } from '../theme/motion';
import type { Palette } from '../theme/colors';
import { fontFamilies, typography } from '../theme/typography';
import { SheetModal, SheetPanel } from './SheetPanel';
import { Collapsible, FadeSwap } from './SmoothChange';
import { StepFreeBadge } from './StepFreeBadge';
import { FareSheet } from './FareSheet';
import type { FareType, TripFare } from '../data/tripPlanning';
import { lineInWords } from '../data/subwayExpress';
import { ConfirmDialog } from './ConfirmDialog';
import { DetailMapPage } from './DetailMapPage';
import { Icon } from './Icon';
import { LiveSignal, useLivePulse } from './LiveSignal';
import { MapBackdrop } from './MapBackdrop';
import { RouteBadge, transitModeForAgency, type TransitMode } from './RouteBadge';
import { DestinationPin, orientLegs, routeFocus, RouteLines, type MapLeg } from './RouteMapOverlay';
import { MAP_CONTROL_SIZE, MapControlButton } from './MapControlButton';
import { MapLayersButton } from './MapExtras';
import { mapPageMapHeight } from './mapSheetLayout';
import { PressableScale } from './PressableScale';
import { TripNotePill } from './TripNotePill';
import { radii } from '../theme/shape';


/** Agencies by the short names riders use; Google sends their full names ("MTA New York City Transit"). */
const AGENCY_SHORT_NAMES: readonly [RegExp, string][] = [
  [/long island rail/i, 'LIRR'],
  [/metro[\s-]*north/i, 'Metro-North'],
  [/^path$|port authority trans[\s-]*hudson/i, 'PATH'],
  [/nassau inter[\s-]*county|^nice\b/i, 'NICE'],
  [/suffolk/i, 'Suffolk Transit'],
  [/staten island ferry/i, 'Staten Island Ferry'],
  [/nyc ferry/i, 'NYC Ferry'],
  [/nj\s*transit/i, 'NJ Transit'],
  [/\bmta\b|new york city transit/i, 'MTA'],
];
const MODE_WORDS: Record<TransitMode, string> = { subway: 'Subway', rail: 'Train', bus: 'Bus', ferry: 'Ferry' };

/** A leg's agency and kind of vehicle, for its pill: "LIRR Train", "MTA Subway", "PATH Train", "NICE Bus". */
export function legKindLabel(agency: string, mode: TransitMode): string {
  const name = AGENCY_SHORT_NAMES.find(([pattern]) => pattern.test(agency.trim()))?.[1] ?? agency.trim();
  // PATH rides like the subway, but riders call it a train.
  const word = name === 'PATH' ? 'Train' : MODE_WORDS[mode];
  if (!name) return word;
  return new RegExp(`\\b${word}$`, 'i').test(name) ? name : `${name} ${word}`;
}

/** Walking before a leg (or, on the model, after the last one). */
export type TripDetailWalk = { minutes: number; distance: string; toName: string;
  /** Where it goes, which the map shows when its card is pressed. */
  area?: readonly { lat: number; lng: number }[] };

/** A stop the leg passes without the rider getting off. */
export type TripDetailStop = { name: string; time: string;
  /** Which of the leg's lines stop here, when not all do ("R only"). */
  lines?: string;
  /** Live vehicles aren't stopping here right now (a detour, or trips marked to skip it). */
  skipped?: true;
  point: { lat: number; lng: number };
  /** What the map keeps in view around it, seen from farther than a stop on its own. */
  area?: readonly { lat: number; lng: number }[] };
/** Where to go into or out of a station ("Exit by the stair at the NE corner"), shown on the map when pressed. */
export type TripDetailEntrance = {
  /** The card's heading, when it isn't Best Entrance or Best Exit. */
  title?: string;
  text: string;
  point: { lat: number; lng: number };
  /** Its part of the route: the walk beside it and the platform. */
  area?: readonly { lat: number; lng: number }[];
  /** About how long between this way in or out and the platform, when it's known. */
  minutes?: number;
};

/** One departure in a leg's departure box. `key` identifies it to `onSelectDeparture`. */
export type TripDetailDeparture = { key: string; time: string; arriveTime: string; selected: boolean; reachable: boolean;
  /** Its line, when the leg's departures are on several. */
  line?: TripDetailLine;
  /** Gets there before the next one to leave (an express passing a local). */
  firstThere?: boolean;
  /** How soon it leaves, as Home's time cards say it ("5 min", or the clock an hour or more out), for a leg on several lines. */
  countdown?: { text: string; accessibility: string } };

/** One of the lines that go a leg's way. */
export type TripDetailLine = { key: string; agency: string; color: string; mode: TransitMode; shortName: string; textColor?: string };

export type TripDetailLeg = {
  agency: string;
  /** The lines that go this way, when there's more than one. */
  lines?: readonly TripDetailLine[];
  /** Departures to choose between (planned trips): the box shows a few, and all on request. */
  departures?: readonly TripDetailDeparture[];
  /** The few `departures` shown before "All departures". */
  quickDepartures?: readonly TripDetailDeparture[];
  /** The line's sign, e.g. "Penn Station" (planned trips). */
  headsign?: string;
  /** What the platform's signs call this way ("Downtown & Brooklyn"), where the agency names it (directionSigns.ts). */
  sign?: string;
  /** The ride's path, which the map shows when its card is pressed. */
  area?: readonly { lat: number; lng: number }[];
  /** Badge shape when the agency name alone can't tell (planned trips). */
  mode?: TransitMode;
  /** Stops ridden (planned trips). */
  stopCount?: number;
  /** The stops in between, when known: listed under the stop count, which then expands. */
  stops?: readonly TripDetailStop[];
  /** Badge label color (planned trips). */
  textColor?: string;
  /** The walk to this leg's boarding stop. */
  walkBefore?: TripDetailWalk;
  /** Between the previous leg and this one: minutes waiting for this departure. */
  waitBeforeMinutes?: number;
  /** Live notes: live times, a cancelled trip, a tight or missed connection (planned trips). */
  notes?: readonly TripLegNote[];
  routeId: string;
  color: string;
  direction: string;
  durationMinutes: number;
  endName: string;
  endTime: string;
  routeName: string;
  shortName: string;
  startName: string;
  startTime: string;
  /** With Step-free routes on: the boarding or alighting stop isn't (planned trips). */
  startNotStepFree?: boolean;
  endNotStepFree?: boolean;
  /** The agency's live feed is tracking this ride, so its times follow the real vehicle. */
  live?: boolean;
  /** The line's service alerts (delays, detours, planned work), shown under the ride. */
  alerts?: readonly ServiceAlert[];
  /** The way into the boarding station and out of the alighting one, for subway and PATH (planned trips). */
  enter?: TripDetailEntrance;
  exit?: TripDetailEntrance;
};

export type TripDetailModel = {
  arriveTime: string;
  arrivalLabel?: string;
  contextLabel: string;
  destination: string;
  /** The destination's address, for the closing card (a searched place's subtitle). */
  destinationAddress?: string;
  /** The destination stop's lines, when it's a transit stop, badged on the closing card. */
  destinationLines?: readonly { agency: string; color: string; mode: TransitMode; shortName: string }[];
  detailNote?: string;
  durationMinutes: number;
  fare: string;
  /** The fare behind `fare`, opening its explanation when tapped. */
  fareDetail?: { fare: TripFare; fareType: FareType };
  id: string;
  leaveTime: string;
  /** When the rider has to set off (ISO), for the "Leave within" card; absent hides it. */
  leavesAt?: string;
  legs: readonly TripDetailLeg[];
  origin: string;
  statusLabel: string;
  transferCount: number;
  /** The walk from the last stop to the destination (planned trips). */
  walkAfter?: TripDetailWalk;
};

/** The card the rider is on: a ride, the walk before it, or the last walk (its leg is past the last ride). */
export type TripDetailCurrent = { part: 'walk' | 'ride'; legIndex: number };

type SharedTripDetailViewProps = {
  /** Under way: the walk or ride the rider is tracked on, its card outlined thicker. */
  current?: TripDetailCurrent | null;
  actionLabel: string;
  backLabel: string;
  isFavorite: boolean;
  model: TripDetailModel;
  onAction: () => void;
  onBack: () => void;
  onToggleFavorite: () => void;
  rootTestID: string;
  /** Between the map's top buttons (the admin's checkpoint stepper). */
  mapPanel?: ReactNode;
  /** Asks for the trip's live times and vehicles now (the map's refresh button). */
  onRefresh?: () => Promise<unknown>;
  /** A real map for the trip; recent trips keep the illustrated one. */
  map?: ReactNode;
  /** Recent trips keep the service-alert row; planned trips have no real alert data for it. */
  showServiceAlerts?: boolean;
  /** The map takes gestures where the content doesn't cover it (planned trips' real map). */
  interactiveMap?: boolean;
  /** A stop row in an expanded list was pressed: the map shows that stop. */
  onFocusStop?: (stop: TripDetailStop) => void;
  /** The location button was pressed: the real map centers on the rider. */
  onCenterOnLocation?: () => void;
  /** Whether the map is centered on the rider (the location button's state), when the map reports it. */
  locationSelected?: boolean;
  /** A departure was picked from a leg's box (by transit leg index). */
  onSelectDeparture?: (legIndex: number, key: string) => void;
  testPrefix: 'search-trip' | 'recent-trip' | 'ride-guide';
  tone?: 'planned' | 'recent';
  /** Shown between the times and the legs (Route View's GO: the stop to get off at). */
  beforeSteps?: ReactNode;
  /** A gentle reminder that slides in above the leave and arrive times (walking with too little time to spare). */
  hurry?: { title: string; body: string } | null;
  /** The star saves the destination; a page with nothing to save hides it. */
  showFavorite?: boolean;
  /**
   * Route View's GO: the ride's last stop is where the rider gets off, picked right in the ride's
   * card. Tapping it lists every stop after boarding (with when the ride gets there); picking one
   * updates the trip, its map, and the times.
   */
  endStopPicker?: EndStopPicker;
};

export type EndStopPicker = {
  /** The leg whose last stop is picked. */
  legIndex: number;
  choices: readonly { index: number; name: string; time: string; selected: boolean }[];
  onPick: (index: number) => void;
};

/** The border of the card the rider is on, pulsing like the live signal. */
function CurrentBorder({ color }: { color: string }) {
  const styles = useThemedStyles(createStyles);
  const opacity = useLivePulse();
  return <Animated.View pointerEvents="none" style={[styles.currentBorder, { borderColor: color, opacity }]} testID="current-card-border" />;
}

/** Walking gets a card of its own; a transfer between legs adds the wait for the next one. */
function WalkCard({ current = false, onShow, testID, waitMinutes, walk }: { current?: boolean; onShow?: () => void; testID: string; waitMinutes?: number; walk: TripDetailWalk }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const duration = formatDurationMinutes(walk.minutes);
  const wait = waitMinutes !== undefined ? formatDurationMinutes(waitMinutes) : null;
  return (
    <PressableScale
      accessibilityHint={onShow ? 'Shows this walk on the map' : undefined}
      accessibilityLabel={`${current ? 'You are here. ' : ''}Walk ${duration.accessibility}, ${walk.distance}, to ${walk.toName}${wait ? `, then wait ${wait.accessibility}` : ''}`}
      accessibilityRole={onShow ? 'button' : undefined}
      disabled={!onShow}
      onPress={onShow}
      pressedScale={0.99}
      style={[styles.walkCard, current && styles.currentWalkCard]}
      testID={testID}
    >
      {current ? <CurrentBorder color={colors.primary} /> : null}
      <View style={styles.walkIcon}><Icon color={colors.ink} name="travel" size={20} /></View>
      <View style={styles.routeCopy}>
        <Text style={styles.walkTitle}>{`Walk to ${walk.toName}`}</Text>
        <Text style={styles.walkMeta}>{walk.distance}{wait ? `, then wait ${wait.visible}` : ''}</Text>
      </View>
      <Text style={styles.segmentDuration}>{duration.visible}</Text>
    </PressableScale>
  );
}

/**
 * The left edge of a timeline row: the line in the leg's color, through the row or ending at its
 * dot. Boarding and getting off are rings; the stops in between are filled dots on the line.
 */
function Rail({ color, dot, from = true, to = true, faded = false }: { color: string; dot?: 'terminal' | 'via'; from?: boolean; to?: boolean; faded?: boolean }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.rail}>
      {from ? <View style={[styles.railLine, styles.railTop, { backgroundColor: color }]} /> : null}
      {to ? <View style={[styles.railLine, styles.railBottom, { backgroundColor: color }]} /> : null}
      {dot === 'terminal' ? <View style={[styles.segmentDot, { borderColor: color }]} /> : null}
      {dot === 'via' ? <View style={[styles.viaDot, faded ? styles.viaDotSkipped : { backgroundColor: color }, faded ? { borderColor: color } : null]} /> : null}
    </View>
  );
}

/** Directions shrink with their length so the pill fits beside the agency's on one line. */
function directionFontSize(text: string): number {
  return text.length > 30 ? 9 : text.length > 22 ? 10 : 11;
}

/**
 * The best way into a station before a ride, or out of it after one, as its own simple card: the
 * heading, then which entrance or exit, and the time between it and the platform when known.
 * Pressed, the map shows it.
 */
function EntranceCard({ entrance, onFocusStop, testID, use }: { entrance: TripDetailEntrance; onFocusStop?: (stop: TripDetailStop) => void; testID: string; use: 'enter' | 'exit' }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const title = entrance.title ?? (use === 'enter' ? 'Best Entrance' : 'Best Exit');
  const duration = entrance.minutes !== undefined ? formatDurationMinutes(entrance.minutes) : null;
  return (
    <Pressable
      accessibilityHint={onFocusStop ? 'Shows it on the map' : undefined}
      accessibilityLabel={`${title}, ${entrance.text}${duration ? `, ${duration.accessibility} ${use === 'enter' ? 'to the platform' : 'from the platform'}` : ''}`}
      accessibilityRole={onFocusStop ? 'button' : undefined}
      disabled={!onFocusStop}
      // No press animation: the map moving to it is the answer.
      onPress={() => onFocusStop?.({ name: entrance.text, time: '', point: entrance.point, area: entrance.area })}
      style={styles.walkCard}
      testID={testID}
    >
      <View style={styles.walkIcon}><Icon color={colors.ink} name={use === 'enter' ? 'entrance' : 'exit'} size={20} /></View>
      <View style={styles.routeCopy}>
        <Text style={styles.walkTitle}>{title}</Text>
        <Text style={styles.walkMeta}>{entrance.text}</Text>
      </View>
      {duration ? <Text style={styles.segmentDuration}>{duration.visible}</Text> : null}
    </Pressable>
  );
}

function DepartureChip({ color, departure, live = false, onPress, testID, textColor }: { color: string; departure: TripDetailDeparture; live?: boolean; onPress?: () => void; testID: string; textColor?: string }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { line } = departure;
  return (
    <PressableScale
      accessibilityLabel={`${line ? `${lineInWords(line.shortName)}, depart` : 'Depart'} ${departure.countdown ? (departure.countdown.accessibility.startsWith('at ') ? departure.countdown.accessibility : `in ${departure.countdown.accessibility}`) : departure.time}, arrive ${departure.arriveTime}${departure.firstThere ? ', arrives first' : ''}${live ? ', live' : ''}`}
      accessibilityRole="button"
      accessibilityState={{ selected: departure.selected, disabled: !departure.reachable }}
      disabled={!departure.reachable || !onPress}
      onPress={onPress}
      style={[styles.departureChip, live && styles.departureChipLive, line && styles.departureChipLined, departure.selected && { borderColor: color, backgroundColor: color }, !departure.reachable && styles.departureUnreachable]}
      testID={testID}
    >
      {line ? <RouteBadge agency={line.agency} color={color} mode={line.mode} shortName={line.shortName} size="small" textColor={line.textColor} /> : null}
      <View>
        <Text style={[styles.departureChipText, departure.selected && { color: textColor ?? '#FFFFFF' }]}>{departure.countdown?.text ?? departure.time}</Text>
        {line ? <Text style={[styles.departureChipArrive, departure.firstThere && styles.departureFirstThere, departure.selected && { color: textColor ?? '#FFFFFF' }]}>{`${departure.firstThere ? 'first there' : 'arrive'} ${departure.arriveTime}`}</Text> : null}
      </View>
      {/* On the picked (filled) chip the signal takes the label's color so it stays visible. */}
      {live ? <LiveSignal color={departure.selected ? textColor ?? '#FFFFFF' : colors.green} style={styles.departureChipSignal} /> : null}
    </PressableScale>
  );
}

/** A ride's service alerts: one row naming the most pressing, opening onto each alert's details. */
function LegAlerts({ alerts, expanded, onToggle, testID }: { alerts: readonly ServiceAlert[]; expanded: boolean; onToggle: () => void; testID: string }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  // Disruptions now come before notices and upcoming changes.
  const ordered = [...alerts].sort((a, b) => Number(b.warning ?? true) - Number(a.warning ?? true));
  const summary = ordered[0]?.label ?? 'Service alert';
  return (
    <View style={styles.legAlerts} testID={testID}>
      <PressableScale
        accessibilityLabel={`${summary}${ordered.length > 1 ? `, ${ordered.length} alerts` : ''}`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={styles.legAlertsToggle}
        testID={`${testID}-toggle`}
      >
        <View style={styles.legAlertsDot}><Text style={styles.legAlertsMark}>!</Text></View>
        <Text numberOfLines={1} style={styles.legAlertsSummary}>{summary}</Text>
        {ordered.length > 1 ? <Text style={styles.legAlertsCount}>{`+${ordered.length - 1} more`}</Text> : null}
        <Icon color={colors.mutedInk} name={expanded ? 'collapse' : 'expand'} size={14} />
      </PressableScale>
      <Collapsible open={expanded}>
        <View style={styles.legAlertsList} testID={`${testID}-list`}>
          {ordered.map((alert) => (
            <View key={alert.id} style={styles.legAlert}>
              <Text style={styles.legAlertHeader}>{alert.header}</Text>
              {alert.description ? <Text style={styles.legAlertDescription}>{alert.description}</Text> : null}
            </View>
          ))}
        </View>
      </Collapsible>
    </View>
  );
}

/** The "Leave within" card shows for trips leaving within this long. */
const LEAVE_WITHIN_HORIZON_MIN = 90;
/** Clear of the button at each end of the top row. */
const MAP_PANEL_INSET = 14 + MAP_CONTROL_SIZE + 8;
/** Just below the top corner's stack of `count` map buttons (its 8 pt top padding, the buttons, then a gap). */
const topStackBottom = (count: number) => (count === 0 ? 8 : 8 + count * MAP_CONTROL_SIZE + (count - 1) * 10 + 12);
// GO's touch area reaches past its edge, and a press survives the finger drifting this far.
const ACTION_HIT_SLOP = { top: 12, right: 12, bottom: 12, left: 12 };
const ACTION_PRESS_RETENTION = { top: 40, right: 40, bottom: 40, left: 40 };

/**
 * Room the trip map keeps clear when it frames the trip, so no stop hides under the page's own
 * buttons: the status bar and the top corner (back; layers on top, then save) with Locate under it, and
 * GO riding the sheet's edge at the bottom. `topInset` is the status bar's height.
 */
export function tripDetailMapPadding(topInset: number, showFavorite = true, layers = true): { top: number; right: number; bottom: number; left: number } {
  // Refresh and Locate sit under layers and save, or in the corner with neither; the sides clear the lower one.
  return { top: topInset + topStackBottom(Math.max(1, (showFavorite ? 1 : 0) + (layers ? 1 : 0))) + MAP_CONTROL_SIZE + 12, right: 64, bottom: 60 + 16 + 20, left: 64 };
}

/**
 * How long the rider has before setting off, counting down: "Leave within 6 min", then "Leave now"
 * (in warning yellow). Live when the first ride's feed is tracking it.
 */
function LeaveWithinCard({ leavesAt, model, testID }: { leavesAt: string; model: TripDetailModel; testID: string }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const now = useClock(15_000);
  const minutes = Math.round((Date.parse(leavesAt) - now) / 60_000);
  if (!Number.isFinite(minutes) || minutes > LEAVE_WITHIN_HORIZON_MIN) return null;
  const firstLeg = model.legs[0];
  const urgent = minutes <= 1;
  const catching = firstLeg ? ` to catch the ${firstLeg.startTime}` : '';
  const title = `${minutes > 0 ? `Leave within ${minutes} min` : 'Leave now'}${catching}`;
  return (
    <View accessibilityLabel={`${title}${firstLeg?.live ? ', live' : ''}`} accessible={true} style={[styles.leaveCard, urgent && styles.leaveCardUrgent]} testID={testID}>
      <View style={[styles.leaveIcon, urgent && styles.leaveIconUrgent]}><Icon color={urgent ? colors.onAlertYellow : colors.primary} name="time" size={15} /></View>
      <View style={styles.leaveTitleRow}>
        <Text style={styles.leaveTitle}>{title}</Text>
        {firstLeg?.live ? <LiveSignal color={colors.green} style={styles.leaveSignal} /> : null}
      </View>
    </View>
  );
}

/** Slow enough to read as a reminder rather than an alarm. */
const HURRY_MS = 900;

/** "Hurry up", fading in as it eases the leave and arrive times down to make room, and away again once there's no need. */
function HurryReminder({ hurry }: { hurry: { title: string; body: string } | null }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  // What it last said stays while it fades away.
  const [said, setSaid] = useState(hurry);
  if (hurry && (hurry.title !== said?.title || hurry.body !== said.body)) setSaid(hurry);
  return (
    <Collapsible durationMs={HURRY_MS} fadeAfter={0.35} open={hurry != null}>
      {said ? (
        <View style={styles.hurryRoom}>
          <View accessibilityLiveRegion="polite" style={styles.hurryCard} testID="active-trip-hurry-up">
            <Icon color={colors.highlightInk} name="travel" size={20} />
            <View style={styles.hurryCopy}>
              <Text style={styles.leaveTitle}>{said.title}</Text>
              <Text style={styles.hurryBody}>{said.body}</Text>
            </View>
          </View>
        </View>
      ) : null}
    </Collapsible>
  );
}

const LINE_MODE_HEADINGS: readonly { mode: TransitMode; title: string }[] = [
  { mode: 'rail', title: 'Rail' },
  { mode: 'subway', title: 'Subway' },
  { mode: 'bus', title: 'Bus' },
  { mode: 'ferry', title: 'Ferry' },
];

/** Every line at the destination stop, from the bottom like Route View's transfers, by mode. */
function DestinationLinesSheet({ lines, onClose, stopName }: { lines: TripDetailModel['destinationLines'] | null; onClose: () => void; stopName: string }) {
  const styles = useThemedStyles(createStyles);
  const tint = useRouteColor();
  return (
    <SheetModal backdropLabel="Close lines" backdropTestID="destination-lines-backdrop" onClose={onClose} visible={lines != null}>
      {lines ? (
        <SheetPanel style={styles.linesSheet} testID="destination-lines-sheet">
          <View style={styles.linesSheetHeader}>
            <Text accessibilityRole="header" numberOfLines={2} style={styles.linesSheetTitle}>{stopName}</Text>
            <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={onClose} testID="destination-lines-close"><Icon name="close" size={26} /></PressableScale>
          </View>
          <ScrollView contentContainerStyle={styles.linesSheetContent}>
            {LINE_MODE_HEADINGS.map(({ mode, title }) => {
              const ofMode = lines.filter((line) => line.mode === mode);
              if (ofMode.length === 0) return null;
              return (
                <View key={mode} testID={`destination-lines-${mode}`}>
                  <Text style={styles.linesSheetHeading}>{title}</Text>
                  <View style={styles.linesSheetBadges}>
                    {ofMode.map((line) => <RouteBadge key={line.shortName} agency={line.agency} color={tint(line.color)} mode={line.mode} shortName={line.shortName} />)}
                  </View>
                </View>
              );
            })}
          </ScrollView>
        </SheetPanel>
      ) : null}
    </SheetModal>
  );
}

/** Lines badged on the closing card before the rest are counted ("+4"). */
const MAX_ARRIVAL_BADGES = 6;

type SummaryPart = { kind: 'walk'; minutes: number } | { kind: 'leg'; leg: TripDetailLeg };

/** The trip in order for the header strip: each walk (with its minutes) and each ride. */
function summaryParts(model: TripDetailModel): SummaryPart[] {
  const parts: SummaryPart[] = [];
  for (const leg of model.legs) {
    if (leg.walkBefore) parts.push({ kind: 'walk', minutes: leg.walkBefore.minutes });
    parts.push({ kind: 'leg', leg });
  }
  if (model.walkAfter) parts.push({ kind: 'walk', minutes: model.walkAfter.minutes });
  return parts;
}

/** `color` mixed into `base` by `amount` (0–1): a ride card's light wash of its line color. Non-hex colors give `base`. */
function shade(color: string, base: string, amount: number): string {
  const hex = /^#([0-9a-f]{6})$/i;
  const a = hex.exec(color)?.[1];
  const b = hex.exec(base)?.[1];
  if (!a || !b) return base;
  const channel = (offset: number) => {
    const mixed = Math.round(parseInt(b.slice(offset, offset + 2), 16) * (1 - amount) + parseInt(a.slice(offset, offset + 2), 16) * amount);
    return mixed.toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/** The border of the card the rider is on. */
const CURRENT_BORDER_WIDTH = 4;

/** "4 stops"; nothing when unknown, or for a ride of one stop. */
/** A delay shows in the times themselves; a ride that won't come, or stops it won't make, is called out. */
const shownNote = (note: { tone: string; kind: string }) => note.tone === 'danger' || note.kind === 'skips-between';

function stopCountLabel({ stopCount, stops }: Pick<TripDetailLeg, 'stopCount' | 'stops'>): string {
  // A ride of one stop (a ferry across) says nothing: there's nothing in between to count.
  if (!stopCount || stopCount <= 1) return '';
  const skipped = stops?.filter((stop) => stop.skipped).length ?? 0;
  return skipped > 0 ? `${stopCount} stops, ${skipped} skipped` : `${stopCount} stops`;
}

export function SharedTripDetailView({ actionLabel, backLabel, beforeSteps, current = null, endStopPicker, hurry = null, interactiveMap = false, isFavorite, locationSelected, map: tripMap, mapPanel, model, onAction, onBack, onCenterOnLocation, onFocusStop, onRefresh, onSelectDeparture, onToggleFavorite, rootTestID, showFavorite = true, showServiceAlerts = true, testPrefix, tone = 'planned' }: SharedTripDetailViewProps) {
  const insets = useSafeAreaInsets();
  const tint = useRouteColor();
  const styles = useThemedStyles(createStyles);
  const { colors, isDark } = useTheme();
  const [isLocationCentered, setIsLocationCentered] = useState(false);
  const [fareOpen, setFareOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  // Legs whose stops in between the rider opened (or, for one skipping stops, closed), by index.
  const [expandedLegs, setExpandedLegs] = useState<ReadonlySet<number>>(new Set());
  // Legs whose full departure list is open, by index.
  const [allDeparturesLegs, setAllDeparturesLegs] = useState<ReadonlySet<number>>(new Set());
  const [openAlertLegs, setOpenAlertLegs] = useState<ReadonlySet<number>>(new Set());
  const [destinationLinesOpen, setDestinationLinesOpen] = useState(false);
  const [pickingEndStop, setPickingEndStop] = useState(false);
  // Only a list cut off to "+N" has more to show.
  const hasDestinationLines = (model.destinationLines?.length ?? 0) > MAX_ARRIVAL_BADGES;
  // An address destination is already named by its street above, so only the rest of it shows.
  const destinationAddress = model.destinationAddress ? addressAfterHeading(model.destination, model.destinationAddress) : '';
  const toggleLegAlerts = (index: number) => {
    setOpenAlertLegs((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };
  const toggleAllDepartures = (index: number) => {
    ease();
    setAllDeparturesLegs((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  const toggleLeg = (index: number) => {
    setExpandedLegs((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  const ease = useLayoutEase();
  // The fare and minutes hold the first row's right side at any width (the badges wrap
  // instead); only very large text stacks them under the badges.
  const { fontScale, height, width } = useViewportSize();
  const mapHeight = mapPageMapHeight(height);
  const stackLargeTextMetrics = fontScale >= 1.5;
  const isEndAction = actionLabel.startsWith('End');
  const totalDuration = formatDurationMinutes(model.durationMinutes);

  // This view only ever shows legs from the static demo catalog (its own illustrative map
  // path), never a dynamically-discovered route — a `.find` (rather than `routeById[id]`)
  // keeps the lookup type-safe without assuming `leg.routeId` is one of its exhaustive ids.
  const legPaths = orientLegs(model.legs.map((leg) => routes.find((route) => route.id === leg.routeId)?.mapPath ?? []));
  const mapLegs: MapLeg[] = model.legs.map((leg, index) => {
    const path = legPaths[index]!;
    return {
      color: tint(leg.color),
      path,
      stops: [
        { label: index === 0 ? leg.startName : undefined, point: path[0]! },
        { label: index === model.legs.length - 1 ? leg.endName : undefined, point: path.at(-1)! },
      ],
    };
  });
  const destination = legPaths.at(-1)?.at(-1);

  const map = tripMap ?? (
    <MapBackdrop
      focus={routeFocus(legPaths)}
      initialSize={{ width: Math.min(width, 540), height: mapHeight }}
      padding={tripDetailMapPadding(insets.top, showFavorite, interactiveMap)}
      renderMarkers={(projection) => (destination ? <DestinationPin point={destination} projection={projection} /> : null)}
      renderOverlay={({ scale }) => <RouteLines legs={mapLegs} scale={scale} showConnectors={true} showStart={true} />}
      showUserLocation={true}
    />
  );

  const controls = (
    <View pointerEvents="box-none" style={styles.topBar}>
      <MapControlButton accessibilityLabel={backLabel} icon="back" onPress={onBack} testID={`${testPrefix}-back`} />
      {showFavorite || interactiveMap ? (
        <View style={styles.mapActions}>
          {/* Layers always tops the right-hand buttons, on every map. */}
          {interactiveMap ? <MapLayersButton /> : null}
          {showFavorite ? <MapControlButton accessibilityLabel={isFavorite ? 'Remove destination from saved' : 'Save destination'} icon="favorite" onPress={onToggleFavorite} selected={isFavorite} testID={`${testPrefix}-favorite`} variant="save" /> : null}
        </View>
      ) : null}
    </View>
  );

  // An entrance shows on the map with its part of the route, so a sheet pulled over the map comes back down.
  const [revealMap, setRevealMap] = useState(0);
  // A card pressed shows its part of the trip on the map: the ride's path, or the walk.
  const showArea = (name: string, area: TripDetailWalk['area']) => (onFocusStop && area && area.length > 0 ? () => {
    setRevealMap((count) => count + 1);
    onFocusStop({ name, time: '', point: area[0]!, area: area.length > 1 ? area : undefined });
  } : undefined);
  const showEntrance = onFocusStop ? (stop: TripDetailStop) => {
    setRevealMap((count) => count + 1);
    onFocusStop(stop);
  } : undefined;
  const [refreshing, setRefreshing] = useState(false);
  const refreshCount = useRef(0);
  const refresh = () => {
    // Pressed again while one is stuck, only the latest is waited on.
    const count = (refreshCount.current += 1);
    setRefreshing(true);
    void Promise.resolve(onRefresh?.()).catch(() => undefined).finally(() => { if (refreshCount.current === count) setRefreshing(false); });
  };
  const locateButton = (
    <MapControlButton accessibilityLabel="Center trip map on current location" icon="locate" onPress={() => {
      setIsLocationCentered(true);
      onCenterOnLocation?.();
    }} selected={locationSelected ?? isLocationCentered} testID={`${testPrefix}-location`} />
  );

  // GO (or END) rides the sheet's top edge and scrolls away with it. It sits on a scrolling sheet
  // over a draggable map, so a tap that wobbles a little still counts: a wider touch area, a press
  // that holds while the finger drifts, and no press-in delay.
  const action = (
    <PressableScale accessibilityLabel={actionLabel} accessibilityRole="button" hitSlop={ACTION_HIT_SLOP} pressRetentionOffset={ACTION_PRESS_RETENTION} unstable_pressDelay={0} onPress={isEndAction ? () => setConfirmingEnd(true) : onAction} style={[styles.goButton, isEndAction && styles.endTripAction]} testID={isEndAction ? `${testPrefix}-end` : `${testPrefix}-go`}>
      <Icon color={colors.onPrimary} name={isEndAction ? 'stop' : 'go'} size={20} />
      <Text style={styles.goButtonText}>{isEndAction ? 'END' : 'GO'}</Text>
    </PressableScale>
  );

  return (
    <DetailMapPage
      action={action}
      actionSticks={false}
      interactiveMap={interactiveMap}
      contentStyle={styles.content}
      contentTestID={`${testPrefix}-content`}
      controls={controls}
      controlsScrollWithMap={true}
      // As long as the trip's cards, no empty screen below them.
      fitContent={true}
      handle={{ accessibilityHint: 'Expands or collapses the trip details.', accessibilityLabel: 'Trip details handle', testID: `${testPrefix}-sheet-handle` }}
      map={map}
      mapButtons={(
        <View pointerEvents="box-none" style={styles.mapButtonColumn}>
          {onRefresh ? <MapControlButton accessibilityLabel="Refresh trip times" busy={refreshing} icon="refresh" onPress={refresh} testID={`${testPrefix}-refresh`} /> : null}
          {locateButton}
        </View>
      )}
      mapOverlay={mapPanel ? <View pointerEvents="box-none" style={[styles.mapPanel, { top: insets.top + 8 }]}>{mapPanel}</View> : undefined}
      // GO (or END) rides the sheet's edge, so Refresh and Locate move up under layers and save, clear of it.
      // With neither (a guided ride's still map), Locate takes the top-right corner itself.
      mapButtonsTop={topStackBottom((showFavorite ? 1 : 0) + (interactiveMap ? 1 : 0))}
      mapHeight={mapHeight}
      revealMapRequest={revealMap}
      mapTestID={`${testPrefix}-map`}
      scrollTestID={`${testPrefix}-scroll`}
      showHeader={false}
      testID={rootTestID}
    >
      <ThemedStatusBar />
      <ConfirmDialog
        body="You'll stop following this trip. You can start it again from its trip details."
        confirmLabel="End trip"
        destructive={true}
        onCancel={() => setConfirmingEnd(false)}
        onConfirm={() => {
          setConfirmingEnd(false);
          onAction();
        }}
        testID={`${testPrefix}-end-confirm`}
        title="End this trip?"
        visible={confirmingEnd}
      />
      <View style={[styles.summaryHeader, stackLargeTextMetrics && styles.summaryHeaderLargeText]} testID={`${testPrefix}-summary-layout`}>
        <View style={[styles.modeStrip, stackLargeTextMetrics && styles.modeStripLargeText]}>
          {/* Every walk with its minutes, transfers' short ones too, so the total walking is clear.
              A long trip wraps its badges onto more rows; the minutes and fare keep their place. */}
          {summaryParts(model).map((part, index, parts) => {
            const walkDuration = part.kind === 'walk' ? formatDurationMinutes(part.minutes) : null;
            return (
              <View key={`${part.kind}-${index}-summary`} style={styles.modeItem}>
                {part.kind === 'walk' && walkDuration ? (
                  <View accessibilityLabel={`Walk ${walkDuration.accessibility}`} accessible={true} style={styles.walkChip} testID={`${testPrefix}-summary-walk-${index}`}>
                    <Icon color={colors.mutedInk} name="travel" size={16} />
                    <Text style={styles.walkChipText}>{part.minutes >= 60 ? walkDuration.visible : part.minutes}</Text>
                  </View>
                ) : part.kind === 'leg' ? (
                  <View style={styles.modeLines}>
                    {(part.leg.lines ?? [{ ...part.leg, key: part.leg.shortName }]).map((line) => (
                      <RouteBadge key={line.key} agency={line.agency} alert={line.shortName === part.leg.shortName && !!part.leg.alerts?.length} color={tint(line.color)} mode={line.mode} shortName={line.shortName} size="small" textColor={line.textColor} />
                    ))}
                  </View>
                ) : null}
                {index < parts.length - 1 ? <Icon color={colors.mutedInk} name="forward" size={16} style={styles.modeArrow} /> : null}
              </View>
            );
          })}
        </View>
        <View style={[styles.primaryMetrics, stackLargeTextMetrics && styles.primaryMetricsLargeText]} testID={`${testPrefix}-summary`}>
          {model.fareDetail ? (
            <PressableScale accessibilityHint="Explains how this fare adds up" accessibilityRole="button" hitSlop={8} onPress={() => setFareOpen(true)} testID={`${testPrefix}-fare`}>
              <Text style={styles.fare}>{model.fare}</Text>
            </PressableScale>
          ) : <Text style={styles.fare}>{model.fare}</Text>}
          <FareSheet fare={fareOpen ? model.fareDetail?.fare : undefined} fareType={model.fareDetail?.fareType ?? 'full'} onClose={() => setFareOpen(false)} />
          <Text accessibilityLabel={totalDuration.accessibility} style={[styles.metricValue, styles.minutes]} testID={`${testPrefix}-duration`}>{totalDuration.visible}</Text>
        </View>
      </View>

      {model.leavesAt ? <LeaveWithinCard leavesAt={model.leavesAt} model={model} testID={`${testPrefix}-leave-within`} /> : null}
      <HurryReminder hurry={hurry} />
      <View style={styles.timeCard}>
        <View><Text style={styles.timeLabel}>Leave</Text><FadeSwap swapKey={model.leaveTime}><Text style={styles.timeValue} testID={`${testPrefix}-leave-time`}>{model.leaveTime}</Text></FadeSwap></View>
        <Icon color={colors.border} name="forward" size={22} />
        <View style={styles.arriveTime}><Text style={styles.timeLabel}>{model.arrivalLabel ?? 'Arrive'}</Text><FadeSwap swapKey={model.arriveTime}><Text style={styles.timeValue} testID={`${testPrefix}-arrive-time`}>{model.arriveTime}</Text></FadeSwap></View>
      </View>

      {showServiceAlerts ? (
        <PressableScale accessibilityLabel="Service alerts" accessibilityRole="button" accessibilityState={{ expanded: alertsOpen }} onPress={() => setAlertsOpen((value) => !value)} style={styles.alertButton} testID={`${testPrefix}-service-alerts`}>
          <Icon color={colors.success} name="ok" size={18} style={styles.alertIcon} /><Text style={styles.alertText}>Service alerts</Text><Text style={styles.alertStatus}>No delays</Text><Icon color={colors.mutedInk} name={alertsOpen ? 'collapse' : 'expand'} size={18} style={styles.chevron} />
        </PressableScale>
      ) : null}
      {showServiceAlerts ? <Collapsible open={alertsOpen}><Text style={styles.alertBody}>No active service advisories affect this trip.</Text></Collapsible> : null}
      {model.detailNote ? <Text style={styles.detailNote}>{model.detailNote}</Text> : null}
      {beforeSteps}

      <View style={styles.steps}>
        {model.legs.map((leg, index) => {
          const riding = current?.part === 'ride' && current.legIndex === index;
          // A ride with stops it's skipping starts open, so they show without a tap; pressing flips it either way.
          const expanded = expandedLegs.has(index) !== (leg.stops?.some((stop) => stop.skipped) ?? false);
          const allDepartures = allDeparturesLegs.has(index);
          const stops = leg.stops && leg.stops.length > 0 && leg.stopCount ? leg.stops : null;
          const quick = leg.quickDepartures ?? leg.departures?.slice(0, 3) ?? [];
          const selectedDeparture = leg.departures?.findIndex((departure) => departure.selected) ?? -1;
          const selectDeparture = onSelectDeparture ? (key: string) => onSelectDeparture(index, key) : undefined;
          const duration = formatDurationMinutes(leg.durationMinutes);
          const transferWait = leg.waitBeforeMinutes !== undefined ? formatDurationMinutes(leg.waitBeforeMinutes) : null;
          return (
            <View key={`${leg.shortName}-${index}`} style={styles.stepGroup}>
              {leg.walkBefore ? (
                <WalkCard current={current?.part === 'walk' && current.legIndex === index} onShow={showArea(leg.walkBefore.toName, leg.walkBefore.area)} testID={`${testPrefix}-walk-${index}`} waitMinutes={index > 0 ? leg.waitBeforeMinutes : undefined} walk={leg.walkBefore} />
              ) : index > 0 && transferWait ? (
                // A transfer at the same stop: no walk, just the wait.
                <View accessibilityLabel={`Transfer and wait ${transferWait.accessibility}`} accessible={true} style={styles.transferRow} testID={`${testPrefix}-transfer-${index}`}>
                  <Icon color={colors.primary} name="swap" size={16} />
                  <Text style={styles.walkText}><Text style={styles.walkStrong}>Transfer</Text>{` and wait ${transferWait.visible}`}</Text>
                </View>
              ) : null}
              {leg.enter ? <EntranceCard entrance={leg.enter} onFocusStop={showEntrance} testID={`${testPrefix}-enter-${index}`} use="enter" /> : null}
              <View style={[styles.stepCard, { borderColor: shade(tint(leg.color), colors.surface, 0.3), backgroundColor: shade(tint(leg.color), colors.surface, isDark ? 0.14 : 0.07) }, riding && styles.currentCard]} testID={`${testPrefix}-${tone === 'recent' ? 'leg' : 'step'}-${index}`}>
                {/* Grouped for screen readers; the departures and stop list below stay separately operable. */}
                <PressableScale
                  accessibilityHint={onFocusStop && leg.area ? 'Shows this ride on the map' : undefined}
                  accessibilityLabel={`${riding ? 'You are here. ' : ''}${leg.routeName}, ${leg.sign ? `${leg.sign}, ` : ''}${leg.direction}, ${duration.accessibility}, ${leg.startTime} to ${leg.endTime}`}
                  accessibilityRole={onFocusStop && leg.area ? 'button' : undefined}
                  disabled={!onFocusStop || !leg.area}
                  onPress={showArea(leg.startName, leg.area)}
                  pressedScale={0.99}
                  style={styles.stepHeader}
                  testID={`${testPrefix}-show-leg-${index}`}
                >
                  <RouteBadge agency={leg.agency} alert={!!leg.alerts?.length} color={tint(leg.color)} mode={leg.mode} shortName={leg.shortName} size="large" textColor={leg.textColor} />
                  <View style={styles.routeCopy}>
                    <Text style={styles.stepAction}>{leg.routeName}</Text>
                    {/* The agency and the direction, both pills in the line's color; a long direction shrinks to fit. */}
                    <View style={styles.directionRow}>
                      <View style={[styles.agencyPill, { backgroundColor: tint(leg.color) }]} testID={`${testPrefix}-agency-${index}`}>
                        <Text numberOfLines={1} style={[styles.agencyPillText, { color: leg.textColor ?? '#FFFFFF' }]}>{legKindLabel(leg.agency, leg.mode ?? transitModeForAgency(leg.agency))}</Text>
                      </View>
                      {(() => {
                        const direction = leg.headsign ? `Toward ${leg.headsign}` : leg.direction;
                        return (
                          <View style={[styles.directionPill, { backgroundColor: tint(leg.color) }]} testID={`${testPrefix}-direction-${index}`}>
                            <Text adjustsFontSizeToFit={true} minimumFontScale={0.7} numberOfLines={1} style={[styles.directionPillText, { color: leg.textColor ?? '#FFFFFF', fontSize: directionFontSize(direction) }]}>{direction}</Text>
                          </View>
                        );
                      })()}
                      {leg.sign ? (
                        // The platform's own name for this way, beside where it goes.
                        <View style={[styles.directionPill, { backgroundColor: tint(leg.color) }]} testID={`${testPrefix}-sign-${index}`}>
                          <Text adjustsFontSizeToFit={true} minimumFontScale={0.7} numberOfLines={1} style={[styles.directionPillText, { color: leg.textColor ?? '#FFFFFF', fontSize: directionFontSize(leg.sign) }]}>{leg.sign}</Text>
                        </View>
                      ) : null}
                    </View>
                  </View>
                  <View style={styles.segmentDurationLive}>
                    <FadeSwap swapKey={duration.visible}><Text style={styles.segmentDuration}>{duration.visible}</Text></FadeSwap>
                  </View>
                </PressableScale>
                {/* Only a ride that won't come as planned (cancelled, skipping the stop). */}
                {leg.notes && leg.notes.some(shownNote) ? (
                  <View style={styles.legNotes} testID={`${testPrefix}-notes-${index}`}>
                    {leg.notes.filter(shownNote).map((note) => <TripNotePill key={note.kind} note={note} testID={`${testPrefix}-note-${index}-${note.kind}`} />)}
                  </View>
                ) : null}
                {leg.alerts && leg.alerts.length > 0 ? (
                  <LegAlerts alerts={leg.alerts} expanded={openAlertLegs.has(index)} onToggle={() => toggleLegAlerts(index)} testID={`${testPrefix}-alerts-${index}`} />
                ) : null}

                {leg.departures && leg.departures.length > 1 ? (
                  <View style={styles.departureBox} testID={`${testPrefix}-departures-${index}`}>
                    <View style={styles.departureChips}>
                      {quick.map((departure) => (
                        <DepartureChip
                          key={departure.key}
                          color={tint(departure.line?.color ?? leg.color)}
                          departure={departure}
                          live={!!leg.live && departure.selected}
                          onPress={selectDeparture ? () => selectDeparture(departure.key) : undefined}
                          testID={`${testPrefix}-departure-${index}-${departure.key}`}
                          textColor={departure.line ? departure.line.textColor : leg.textColor}
                        />
                      ))}
                      {/* Only when the list has times the chips don't. */}
                      {leg.departures.length > quick.length ? <PressableScale
                        accessibilityHint="Shows every departure"
                        accessibilityLabel="More departures"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: allDepartures }}
                        onPress={() => toggleAllDepartures(index)}
                        style={styles.departureChip}
                        testID={`${testPrefix}-all-departures-${index}`}
                      >
                        <Text style={styles.allDeparturesText}>More</Text>
                      </PressableScale> : null}
                    </View>
                    {/* Every departure, in a popup from the bottom; picking one closes it. */}
                    <SheetModal backdropLabel="Close departures" backdropTestID={`${testPrefix}-departure-backdrop-${index}`} onClose={() => toggleAllDepartures(index)} visible={allDepartures}>
                      <SheetPanel style={styles.linesSheet}>
                        <View style={styles.linesSheetHeader}>
                          {/* The line's badge, then the title: "51 departures" read like a count. */}
                          <View style={styles.modeLines}>
                            {(leg.lines ?? [{ ...leg, key: leg.shortName }]).map((line) => <RouteBadge key={line.key} agency={line.agency} color={tint(line.color)} mode={line.mode} shortName={line.shortName} textColor={line.textColor} />)}
                          </View>
                          <Text accessibilityLabel={`Departures for ${lineInWords(leg.shortName)}`} accessibilityRole="header" numberOfLines={2} style={styles.linesSheetTitle}>Departures</Text>
                          <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={() => toggleAllDepartures(index)} testID={`${testPrefix}-departure-close-${index}`}><Icon name="close" size={26} /></PressableScale>
                        </View>
                      <ScrollView style={styles.departureList} testID={`${testPrefix}-departure-list-${index}`}>
                        {leg.departures.map((departure, departureIndex) => (
                          <PressableScale
                            key={departure.key}
                            accessibilityLabel={`${departure.line ? `${lineInWords(departure.line.shortName)}, depart` : 'Depart'} ${departure.time}, arrive ${departure.arriveTime}${departure.firstThere ? ', arrives first' : ''}${departure.reachable ? '' : ', too soon to make'}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: departure.selected, disabled: !departure.reachable }}
                            disabled={!departure.reachable || !selectDeparture}
                            onPress={() => {
                              selectDeparture?.(departure.key);
                              toggleAllDepartures(index);
                            }}
                            // Times before the one taken sit faded above it, like those too soon to make.
                            style={[styles.departureListRow, (!departure.reachable || departureIndex < selectedDeparture) && styles.departureUnreachable]}
                            testID={`${testPrefix}-departure-row-${index}-${departure.key}`}
                          >
                            <View style={[styles.departureRadio, departure.selected && { borderColor: tint(departure.line?.color ?? leg.color), backgroundColor: tint(departure.line?.color ?? leg.color) }]} />
                            {departure.line ? <RouteBadge agency={departure.line.agency} color={tint(departure.line.color)} mode={departure.line.mode} shortName={departure.line.shortName} size="small" textColor={departure.line.textColor} /> : null}
                            <View style={styles.departureListTimeRow}>
                              <Text style={[styles.departureListTime, departure.selected && styles.walkStrong]}>{departure.time}</Text>
                              {leg.live && departure.selected ? <LiveSignal color={colors.green} style={styles.departureListSignal} /> : null}
                            </View>
                            <Icon color={colors.mutedInk} name="forward" size={14} />
                            <Text style={[styles.departureListArrive, departure.firstThere && styles.departureFirstThere]}>{`${departure.firstThere ? 'first there' : 'arrive'} ${departure.arriveTime}`}</Text>
                          </PressableScale>
                        ))}
                      </ScrollView>
                      </SheetPanel>
                    </SheetModal>
                  </View>
                ) : null}

                <View style={styles.segmentTimeline}>
                  <PressableScale
                    accessibilityHint={showEntrance && leg.area?.length ? 'Shows this stop on the map' : undefined}
                    accessibilityRole={showEntrance && leg.area?.length ? 'button' : undefined}
                    disabled={!showEntrance || !leg.area?.length}
                    onPress={() => leg.area?.[0] && showEntrance?.({ name: leg.startName, time: leg.startTime, point: leg.area[0] })}
                    pressedScale={0.99}
                    style={styles.timelineRow}
                    testID={`${testPrefix}-start-stop-${index}`}
                  >
                    <Rail color={tint(leg.color)} dot="terminal" from={false} />
                    <View style={styles.stopRow}><View style={styles.stopNameRow}><Text style={styles.stopNameText}>{leg.startName}</Text>{leg.startNotStepFree ? <StepFreeBadge accessible={false} testID={`${testPrefix}-not-step-free-start-${index}`} /> : null}</View><View style={styles.stopTimeLive}><FadeSwap swapKey={leg.startTime}><Text style={styles.stopTime}>{leg.startTime}</Text></FadeSwap></View></View>
                  </PressableScale>
                  {stops ? (
                    <>
                      <View style={styles.timelineRow}>
                        <Rail color={tint(leg.color)} />
                        <PressableScale
                          accessibilityHint={expanded ? 'Hides the stops in between' : 'Lists every stop in between with its time'}
                          accessibilityLabel={stopCountLabel(leg)}
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          onPress={() => toggleLeg(index)}
                          style={styles.stopsToggle}
                          testID={`${testPrefix}-stops-toggle-${index}`}
                        >
                          <Text style={[styles.stopsToggleText, { color: tint(leg.color) }]}>{stopCountLabel(leg)}</Text>
                          <Icon color={colors.mutedInk} name={expanded ? 'collapse' : 'expand'} size={16} />
                        </PressableScale>
                      </View>
                      <Collapsible open={expanded}>
                        <View testID={`${testPrefix}-stops-${index}`}>
                          {stops.map((stop, stopIndex) => (
                            <PressableScale
                              key={`${stop.name}-${stopIndex}`}
                              accessibilityHint="Shows this stop on the map"
                              accessibilityLabel={stop.skipped ? `${stop.name}, skipped: live vehicles aren't stopping here right now` : `${stop.name}, ${stop.time}${stop.lines ? `, ${stop.lines}` : ''}`}
                              accessibilityRole="button"
                              disabled={!onFocusStop}
                              onPress={() => showEntrance?.(stop)}
                              style={styles.timelineRow}
                              testID={`${testPrefix}-stop-${index}-${stopIndex}`}
                            >
                              <Rail color={tint(leg.color)} dot="via" faded={stop.skipped === true} />
                              <View style={styles.viaRow}>
                                <Text numberOfLines={1} style={[styles.viaName, stop.skipped && styles.viaNameSkipped]}>{stop.name}</Text>
                                {stop.lines && !stop.skipped ? <View style={[styles.viaLines, { backgroundColor: withAlpha(tint(leg.color), 0.16) }]}><Text style={styles.viaLinesText}>{stop.lines}</Text></View> : null}
                                {stop.skipped
                                  ? <Text style={styles.viaSkipped} testID={`${testPrefix}-stop-skipped-${index}-${stopIndex}`}>Skipped</Text>
                                  : <FadeSwap swapKey={stop.time}><Text style={styles.viaTime}>{stop.time}</Text></FadeSwap>}
                              </View>
                            </PressableScale>
                          ))}
                        </View>
                      </Collapsible>
                    </>
                  ) : stopCountLabel(leg) ? (
                    <View style={styles.timelineRow}>
                      <Rail color={tint(leg.color)} />
                      <Text style={styles.direction}>{stopCountLabel(leg)}</Text>
                    </View>
                  ) : (
                    // One stop: just a short stretch of line between the two.
                    <View style={[styles.timelineRow, styles.oneStopGap]} testID={`${testPrefix}-one-stop-${index}`}>
                      <Rail color={tint(leg.color)} />
                    </View>
                  )}
                  {endStopPicker?.legIndex === index ? (
                    <>
                      <View style={styles.timelineRow}>
                        <Rail color={tint(leg.color)} dot="terminal" to={false} />
                        <View style={styles.stopRow}>
                          {/* The stop's name itself is the control, outlined in the line's color with a chevron. */}
                          <PressableScale
                            accessibilityHint="Opens the list of stops to pick where you get off"
                            accessibilityLabel={`Getting off at ${leg.endName}, ${leg.endTime}`}
                            accessibilityRole="button"
                            hitSlop={8}
                            onPress={() => setPickingEndStop(true)}
                            pressedScale={0.98}
                            style={[styles.endStopButton, { borderColor: tint(leg.color), backgroundColor: withAlpha(tint(leg.color), 0.08) }]}
                            testID={`${testPrefix}-stop-picker`}
                          >
                            <Text numberOfLines={2} style={styles.endStopName} testID={`${testPrefix}-stop-picked`}>{leg.endName}</Text>
                            <Icon color={colors.ink} name="expand" size={16} />
                          </PressableScale>
                          {leg.endNotStepFree ? <StepFreeBadge accessible={false} testID={`${testPrefix}-not-step-free-end-${index}`} /> : null}
                          <Text style={[styles.stopTime, styles.endStopTime]}>{leg.endTime}</Text>
                        </View>
                      </View>
                      {/* Every stop after boarding, in a popup from the bottom; picking one closes it. */}
                      <SheetModal backdropLabel="Close stops" backdropTestID={`${testPrefix}-stops-backdrop`} onClose={() => setPickingEndStop(false)} visible={pickingEndStop}>
                        {pickingEndStop ? (
                          <SheetPanel style={styles.linesSheet} testID={`${testPrefix}-stops`}>
                            <View style={styles.linesSheetHeader}>
                              <Text accessibilityRole="header" numberOfLines={2} style={styles.linesSheetTitle}>Where are you getting off?</Text>
                              <PressableScale accessibilityLabel="Close" accessibilityRole="button" hitSlop={8} onPress={() => setPickingEndStop(false)} testID={`${testPrefix}-stops-close`}><Icon name="close" size={26} /></PressableScale>
                            </View>
                            <Text style={styles.endChoicesHint}>{`From ${leg.startName}, on the ${leg.startTime}. Times are estimates.`}</Text>
                            <ScrollView style={styles.departureList}>
                              {endStopPicker.choices.map((choice, row) => (
                                <PressableScale
                                  key={`${choice.name}-${choice.index}`}
                                  accessibilityHint="Gets off here"
                                  accessibilityLabel={`${choice.name}, arrive about ${choice.time}`}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: choice.selected }}
                                  onPress={() => {
                                    // The sheet slides down to show the map framing the new trip.
                                    setRevealMap((count) => count + 1);
                                    endStopPicker.onPick(choice.index);
                                    setPickingEndStop(false);
                                  }}
                                  pressedScale={0.99}
                                  style={[styles.endChoice, choice.selected && { backgroundColor: withAlpha(tint(leg.color), 0.12) }]}
                                  testID={`${testPrefix}-stop-${choice.index}`}
                                >
                                  <Rail color={tint(leg.color)} dot="via" from={row > 0} to={row < endStopPicker.choices.length - 1} />
                                  <Text numberOfLines={2} style={[styles.viaName, styles.endChoiceName, choice.selected && styles.endChoiceSelected]}>{choice.name}</Text>
                                  {choice.selected ? <Icon color={tint(leg.color)} name="check" size={18} /> : null}
                                  <Text style={[styles.viaTime, choice.selected && styles.endChoiceSelected]} testID={`${testPrefix}-stop-time-${choice.index}`}>{choice.time}</Text>
                                </PressableScale>
                              ))}
                            </ScrollView>
                          </SheetPanel>
                        ) : null}
                      </SheetModal>
                    </>
                  ) : (
                    <PressableScale
                      accessibilityHint={showEntrance && leg.area?.length ? 'Shows this stop on the map' : undefined}
                      accessibilityRole={showEntrance && leg.area?.length ? 'button' : undefined}
                      disabled={!showEntrance || !leg.area?.length}
                      onPress={() => leg.area?.length && showEntrance?.({ name: leg.endName, time: leg.endTime, point: leg.area[leg.area.length - 1]! })}
                      pressedScale={0.99}
                      style={styles.timelineRow}
                      testID={`${testPrefix}-end-stop-${index}`}
                    >
                      <Rail color={tint(leg.color)} dot="terminal" to={false} />
                      <View style={styles.stopRow}><View style={styles.stopNameRow}><Text style={styles.stopNameText}>{leg.endName}</Text>{leg.endNotStepFree ? <StepFreeBadge accessible={false} testID={`${testPrefix}-not-step-free-end-${index}`} /> : null}</View><FadeSwap swapKey={leg.endTime}><Text style={styles.stopTime}>{leg.endTime}</Text></FadeSwap></View>
                    </PressableScale>
                  )}
                </View>
                {riding ? <CurrentBorder color={tint(leg.color)} /> : null}
              </View>
              {leg.exit ? <EntranceCard entrance={leg.exit} onFocusStop={showEntrance} testID={`${testPrefix}-exit-${index}`} use="exit" /> : null}
            </View>
          );
        })}
        {model.walkAfter ? <WalkCard current={current?.part === 'walk' && current.legIndex === model.legs.length} onShow={showArea(model.walkAfter.toName, model.walkAfter.area)} testID={`${testPrefix}-walk-end`} walk={model.walkAfter} /> : null}
        <PressableScale
          accessibilityHint={hasDestinationLines ? 'Shows every line at this stop' : undefined}
          accessibilityLabel={`Arrive at ${model.destination}${destinationAddress ? `, ${destinationAddress}` : ''}, ${model.arriveTime}`}
          accessibilityRole={hasDestinationLines ? 'button' : undefined}
          disabled={!hasDestinationLines}
          onPress={() => setDestinationLinesOpen(true)}
          style={styles.walkCard}
          testID={`${testPrefix}-arrival`}
        >
          <View style={[styles.walkIcon, styles.arrivalIcon]}><Icon color={colors.onPrimary} name="place" size={20} /></View>
          <View style={styles.routeCopy}>
            <Text numberOfLines={2} style={styles.stepAction}>{model.destination}</Text>
            {model.destinationLines && model.destinationLines.length > 0 ? (
              <View style={styles.arrivalLines} testID={`${testPrefix}-arrival-lines`}>
                {model.destinationLines.slice(0, MAX_ARRIVAL_BADGES).map((line) => <RouteBadge key={line.shortName} agency={line.agency} color={tint(line.color)} mode={line.mode} shortName={line.shortName} size="small" />)}
                {model.destinationLines.length > MAX_ARRIVAL_BADGES ? <Text style={styles.arrivalLabel}>{`+${model.destinationLines.length - MAX_ARRIVAL_BADGES}`}</Text> : null}
              </View>
            ) : destinationAddress ? <Text numberOfLines={2} style={styles.headerDirection}>{destinationAddress}</Text> : null}
          </View>
          <View style={styles.arrivalTime}>
            <Text style={styles.arrivalLabel}>{model.arrivalLabel ?? 'Arrive'}</Text>
            <Text style={styles.segmentDuration}>{model.arriveTime}</Text>
          </View>
        </PressableScale>
        <DestinationLinesSheet lines={destinationLinesOpen ? model.destinationLines ?? [] : null} onClose={() => setDestinationLinesOpen(false)} stopName={model.destination} />
      </View>
    </DetailMapPage>
  );
}

const createStyles = (colors: Palette) => StyleSheet.create({
  headerDirection: { marginTop: 2, color: colors.ink, ...typography.metadata, fontSize: 12 },
  directionRow: { marginTop: 3, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  directionText: { marginTop: 0, flexShrink: 1 },
  agencyPill: { flexShrink: 0, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radii.pill, backgroundColor: colors.background },
  agencyPillText: { color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 11 },
  directionPill: { minWidth: 0, flexShrink: 1, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radii.pill },
  directionPillText: { fontFamily: fontFamilies.bold, fontSize: 11 },
  segmentDurationLive: { flexDirection: 'row', alignItems: 'flex-start' },
  timelineRow: { flexDirection: 'row', alignItems: 'stretch' },
  oneStopGap: { height: 6 },
  rail: { width: 22, alignItems: 'center', justifyContent: 'center' },
  railLine: { position: 'absolute', left: 9, width: 4 },
  // Each reaches a point into the next row: Android rounds row edges and would leave a hairline gap.
  railTop: { top: -1, bottom: '50%' },
  railBottom: { top: '50%', bottom: -1 },
  walkCard: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14, borderWidth: 1, borderColor: colors.border, borderRadius: 20, backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.08, shadowRadius: 10, elevation: 2 },
  // The border is drawn over the card, inside it (a card clips what's outside), so it can pulse
  // without moving or dimming what's in it.
  currentCard: { borderWidth: 0, padding: CURRENT_BORDER_WIDTH },
  currentWalkCard: { borderWidth: 0, padding: 14 + CURRENT_BORDER_WIDTH },
  currentBorder: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderWidth: CURRENT_BORDER_WIDTH, borderRadius: 20 },
  walkIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: colors.surfaceMuted },
  walkTitle: { color: colors.ink, ...typography.bodyStrong, fontSize: 15 },
  walkMeta: { marginTop: 2, color: colors.mutedInk, ...typography.metadata },
  walkChip: { flexDirection: 'row', alignItems: 'center', gap: 1 },
  walkChipText: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 12 },
  viaLines: { flexShrink: 0, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radii.pill },
  viaLinesText: { color: colors.ink, fontFamily: fontFamilies.bold, fontSize: 10 },
  modeLines: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  mapButtonColumn: { gap: 10 },
  departureBox: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  departureChips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  departureChipLive: { flexDirection: 'row', alignItems: 'center' },
  departureChipSignal: { marginLeft: 2, marginTop: -6, transform: [{ scale: 0.8 }] },
  departureChipLined: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 8, paddingVertical: 5 },
  departureChipArrive: { color: colors.mutedInk, ...typography.metadata, fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] },
  departureFirstThere: { color: colors.success, fontFamily: fontFamilies.extraBold },
  departureListTimeRow: { minWidth: 72, flexDirection: 'row', alignItems: 'flex-start' },
  departureListSignal: { marginLeft: 1, transform: [{ scale: 0.8 }] },
  legAlerts: { marginHorizontal: 14, marginTop: 10, borderRadius: 14, backgroundColor: colors.highlightSoft, overflow: 'hidden' },
  legAlertsToggle: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9 },
  legAlertsDot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.alertYellow },
  legAlertsMark: { color: colors.onAlertYellow, fontFamily: fontFamilies.extraBold, fontSize: 12, includeFontPadding: false },
  legAlertsSummary: { minWidth: 0, flex: 1, color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 13 },
  legAlertsCount: { color: colors.mutedInk, ...typography.metadata, fontSize: 11 },
  legAlertsList: { gap: 12, paddingHorizontal: 12, paddingBottom: 12 },
  legAlert: { gap: 4 },
  legAlertHeader: { color: colors.ink, ...typography.bodyStrong, fontSize: 13 },
  legAlertDescription: { color: colors.mutedInk, ...typography.metadata, fontSize: 12, lineHeight: 17 },
  arrivalIcon: { backgroundColor: colors.primary },
  arrivalTime: { alignItems: 'flex-end' },
  linesSheet: { width: '100%', maxWidth: 540, alignSelf: 'center', maxHeight: '70%', paddingHorizontal: 18, paddingTop: 18, paddingBottom: 30, overflow: 'hidden', backgroundColor: colors.surface },
  linesSheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  linesSheetTitle: { flex: 1, color: colors.ink, ...typography.screenHeading, fontSize: 21 },
  linesSheetContent: { gap: 14, paddingTop: 6 },
  linesSheetHeading: { color: colors.mutedInk, ...typography.label },
  linesSheetBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  leaveCard: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 16, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.surface },
  hurryRoom: { paddingTop: 12 },
  hurryCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 16, backgroundColor: colors.highlightSoft },
  hurryCopy: { minWidth: 0, flex: 1, gap: 2 },
  hurryBody: { color: colors.ink, ...typography.metadata },
  leaveCardUrgent: { borderColor: colors.alertYellow, backgroundColor: colors.highlightSoft },
  leaveIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.blueSoft },
  leaveIconUrgent: { backgroundColor: colors.alertYellow },
  leaveTitleRow: { flexDirection: 'row', alignItems: 'flex-start' },
  leaveTitle: { color: colors.ink, ...typography.bodyStrong, fontSize: 14, lineHeight: 19 },
  leaveSignal: { marginLeft: 2 },
  arrivalLines: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginTop: 4 },
  arrivalLabel: { color: colors.mutedInk, ...typography.metadata, fontSize: 11 },
  departureChip: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: radii.pill, backgroundColor: colors.surface },
  departureChipText: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 13, fontVariant: ['tabular-nums'] },
  departureUnreachable: { opacity: 0.45 },
  allDeparturesText: { color: colors.primary, fontFamily: fontFamilies.extraBold, fontSize: 13 },
  departureList: { marginTop: 8, borderTopWidth: 1, borderTopColor: colors.border },
  departureListRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  departureRadio: { width: 14, height: 14, borderWidth: 2, borderColor: colors.border, borderRadius: 7 },
  departureListTime: { color: colors.ink, ...typography.body, fontSize: 14, fontVariant: ['tabular-nums'] },
  departureListArrive: { color: colors.mutedInk, ...typography.metadata, fontVariant: ['tabular-nums'] },
  // Sized by the stop's name, then the chevron, up to what the row has left beside the time (no flex:1 on the name, which measured it at zero).
  endStopButton: { flexGrow: 0, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1.5, borderRadius: radii.control },
  // The time keeps its width; the stop's box gives way, wrapping its name.
  endStopTime: { flexShrink: 0 },
  endStopName: { flexShrink: 1, minWidth: 0, color: colors.ink, ...typography.bodyStrong, fontSize: 14, fontFamily: fontFamilies.extraBold },
  endChoicesHint: { marginTop: 4, marginBottom: 6, color: colors.mutedInk, ...typography.metadata },
  endChoice: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 12, borderRadius: radii.control },
  endChoiceName: { fontSize: 15 },
  endChoiceSelected: { color: colors.ink, fontFamily: fontFamilies.extraBold },
  stopsToggle: { alignSelf: 'center', minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 10 },
  stopsToggleText: { fontFamily: fontFamilies.extraBold, fontSize: 13 },
  viaRow: { minWidth: 0, flex: 1, minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 10 },
  viaDot: { zIndex: 1, width: 10, height: 10, borderRadius: 5 },
  viaName: { flex: 1, color: colors.ink, ...typography.body, fontSize: 14 },
  viaTime: { color: colors.mutedInk, ...typography.metadata, fontVariant: ['tabular-nums'] },
  viaDotSkipped: { borderWidth: 2, backgroundColor: colors.surface, opacity: 0.5 },
  viaNameSkipped: { color: colors.mutedInk, textDecorationLine: 'line-through' },
  viaSkipped: { color: colors.red, ...typography.metadata, fontFamily: fontFamilies.bold },
  mapPanel: { position: 'absolute', right: MAP_PANEL_INSET, left: MAP_PANEL_INSET, zIndex: 2 },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 8, paddingHorizontal: 14 }, mapActions: { gap: 10 },
  goButton: { minWidth: 104, height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 18, borderWidth: 3, borderColor: colors.blueSoft, borderRadius: 30, backgroundColor: colors.primary, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.28, shadowRadius: 10, elevation: 9 }, endTripAction: { borderColor: '#992D38', backgroundColor: colors.red }, goButtonPressed: { opacity: 0.88, transform: [{ scale: 0.97 }] }, goButtonText: { color: colors.onPrimary, fontFamily: fontFamilies.extraBold, fontSize: 18 },
  content: { padding: 16, paddingTop: 20, paddingBottom: 28, backgroundColor: colors.surfaceMuted }, summaryHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }, summaryHeaderLargeText: { flexDirection: 'column', alignItems: 'stretch' }, modeStrip: { minWidth: 0, flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: 6, paddingTop: 4 }, modeStripLargeText: { flexGrow: 0 }, modeItem: { flexDirection: 'row', alignItems: 'center' }, modeArrow: { marginHorizontal: 3 }, primaryMetrics: { minWidth: 0, flexShrink: 0, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'flex-end', gap: 14 }, primaryMetricsLargeText: { alignSelf: 'stretch', flexShrink: 1, justifyContent: 'space-between' }, fare: { color: colors.primary, fontFamily: fontFamilies.extraBold, fontSize: 13 }, metricValue: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 10 }, minutes: { flexShrink: 1, fontSize: 25, lineHeight: 27, textAlign: 'right' },
  timeCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18, padding: 16, borderWidth: 1, borderColor: colors.border, borderRadius: radii.card, backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.08, shadowRadius: 9, elevation: 2 }, timeLabel: { color: colors.primary, ...typography.label, fontSize: 12 }, timeValue: { marginTop: 2, color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 20, lineHeight: 25 }, arriveTime: { alignItems: 'flex-end' },
  tripContext: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 16 }, tripContextCopy: { minWidth: 0, flex: 1 }, contextLabel: { color: colors.primary, ...typography.label, fontSize: 9 }, destination: { marginTop: 2, color: colors.ink, ...typography.sectionHeading, fontSize: 19 }, origin: { marginTop: 2, color: colors.mutedInk, ...typography.metadata }, detailNote: { marginTop: 2, color: colors.primary, ...typography.metadata }, status: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: radii.control, backgroundColor: colors.greenSoft }, statusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success }, statusText: { color: colors.success, fontFamily: fontFamilies.extraBold, fontSize: 10 }, recentStatus: { backgroundColor: colors.blueSoft }, recentStatusDot: { backgroundColor: colors.primary }, recentStatusText: { color: colors.primary }, transferLine: { flexDirection: 'row', alignItems: 'baseline', marginTop: 10 }, transferCount: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 16 }, transferText: { marginLeft: 4, color: colors.mutedInk, ...typography.metadata },
  alertButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', marginTop: 12, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.border, borderRadius: radii.pill, backgroundColor: colors.background }, alertIcon: { marginRight: 8 }, alertText: { flex: 1, color: colors.ink, ...typography.bodyStrong }, alertStatus: { color: colors.success, ...typography.metadata }, chevron: { marginLeft: 8, color: colors.mutedInk, fontFamily: fontFamilies.extraBold }, alertBody: { paddingHorizontal: 14, paddingTop: 8, color: colors.mutedInk, ...typography.metadata },
  steps: { gap: 14, marginTop: 14 }, stepGroup: { gap: 10 }, transferRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.control }, walkText: { flex: 1, color: colors.mutedInk, ...typography.metadata }, walkStrong: { color: colors.ink, fontFamily: fontFamilies.extraBold }, stepCard: { overflow: 'hidden', borderWidth: 1, borderColor: colors.border, borderRadius: 20, backgroundColor: colors.surface, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.08, shadowRadius: 10, elevation: 2 }, stepHeader: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14, borderBottomWidth: 1, borderBottomColor: colors.border }, legNotes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 14, paddingTop: 10 }, routeCopy: { minWidth: 0, flex: 1 }, stepAction: { color: colors.ink, ...typography.routeName, fontSize: 16, lineHeight: 20 }, segmentDuration: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 16 }, segmentTimeline: { paddingVertical: 8, paddingHorizontal: 15 }, segmentDot: { zIndex: 1, width: 17, height: 17, borderWidth: 5, borderRadius: 9, backgroundColor: colors.white }, stopRow: { minWidth: 0, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginLeft: 10, paddingVertical: 8 }, stopNameRow: { minWidth: 0, flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }, stopNameText: { flexShrink: 1, color: colors.ink, ...typography.bodyStrong, fontSize: 14 }, stopTime: { color: colors.ink, fontFamily: fontFamilies.extraBold, fontSize: 14 }, stopTimeLive: { flexDirection: 'row', alignItems: 'flex-start' }, direction: { alignSelf: 'center', marginLeft: 10, paddingVertical: 10, color: colors.mutedInk, ...typography.metadata, fontSize: 11 },
});
