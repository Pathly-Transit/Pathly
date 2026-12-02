import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { MapLine, MapLineKind } from '../data/lineLayers';
import { dotsClearOf, lineStopDots, STOPS_FROM_ZOOM } from '../data/lineStops';
import { themedRouteColor } from '../data/routeColors';
import type { SavedLocation } from '../data/userData';
import { useFade } from '../hooks/useFade';
import { MapCircles, MapPolyline } from '../map/MapCanvas';
import { mapLandColor } from '../map/mapStyle';
import type { MapCircle, MapPoint, MapStop } from '../map/mapTypes';
import { useTheme } from '../theme/AppSettings';
import { MapControlButton } from './MapControlButton';
import { StopPill } from './StopPill';

/**
 * What every map offers besides its own page's things, so nothing sends the rider back to the home
 * screen for it: the lines they switched on and the button for them, stations and bus stops to tap,
 * and their saved places' pins (HomeScreen provides them).
 */
export type MapExtras = {
  lines: readonly MapLine[];
  layersOn: boolean;
  openLayers: () => void;
  /** Lists the lines at a tapped stop. */
  openStop: (stop: MapStop) => void;
  openSavedPlace: (location: SavedLocation, stack: readonly SavedLocation[]) => void;
};

const MapExtrasContext = createContext<MapExtras | null>(null);

export function MapExtrasProvider({ children, value }: { children: ReactNode; value: MapExtras }) {
  return <MapExtrasContext.Provider value={value}>{children}</MapExtrasContext.Provider>;
}

/** Null on a map outside the app's pages. */
export function useMapExtras(): MapExtras | null {
  return useContext(MapExtrasContext);
}

/** The button that chooses which lines the map draws; nothing without any to choose. */
export function MapLayersButton({ style, testID = 'map-layers' }: { style?: StyleProp<ViewStyle>; testID?: string }) {
  const extras = useMapExtras();
  if (!extras) return null;
  return <MapControlButton accessibilityLabel="Map routes" icon="modes" onPress={extras.openLayers} selected={extras.layersOn} style={style} testID={testID} />;
}

/** The stop tapped on a map, if any: give `onStopPress` to the map, and `stop` to MapExtraLayers. */
export function useTappedStop() {
  const extras = useMapExtras();
  const [stop, setStop] = useState<MapStop | null>(null);
  return { stop, onStopPress: extras ? setStop : undefined, clearStop: () => setStop(null) };
}

type MapLineLayersProps = {
  lines: readonly MapLine[];
  center: MapPoint;
  zoom: number;
  /** A map with a line of its own draws these fainter, under it. */
  faint?: boolean;
  /** Lines the map already draws (lineLayerRouteKey). */
  except?: readonly string[];
  onStopPress?: (stop: MapStop) => void;
  /** The map's own stop dots: no other line's dot shows around one. */
  clearOf?: readonly Pick<MapCircle, 'coordinate'>[];
};

/** The lines a rider switched on, and up close their stops. Rendered before a map's own lines, which draw over them. */
export function MapLineLayers({ center, clearOf, except, faint = false, lines, onStopPress, zoom }: MapLineLayersProps) {
  const { colors, isDark, mapTheme } = useTheme();
  const land = mapLandColor(isDark, mapTheme);
  const shown = useMemo(() => (except?.length ? lines.filter((line) => !except.includes(line.key)) : lines), [except, lines]);
  const dots = useMemo(() => dotsClearOf(lineStopDots(shown, center, zoom), clearOf?.map((dot) => dot.coordinate) ?? [], zoom), [center, clearOf, shown, zoom]);
  const circles = useMemo(() => {
    const byKind: Record<MapLineKind, MapCircle[]> = { bus: [], ferry: [], rail: [], subway: [] };
    for (const dot of dots) byKind[dot.kind].push({
    key: dot.key,
    coordinate: dot.point,
    radius: dot.kind === 'bus' ? 4 : dot.color ? 5 : 6,
    color: land,
    // Where lines of different colors stop, the dot belongs to none of them.
    strokeColor: dot.color ? themedRouteColor(dot.color, isDark) : colors.ink,
    strokeWidth: 2,
    sortKey: dot.kind === 'bus' ? 0 : dot.color ? 1 : 2,
    testID: `map-line-stop-${dot.name}`,
    });
    return byKind;
  }, [colors.ink, dots, isDark, land]);
  const pressDot = (key: string) => {
    const dot = dots.find((entry) => entry.key === key);
    if (dot) onStopPress?.({ name: dot.name, kind: dot.kind, coordinate: dot.point });
  };
  return (
    <>
      {shown.map((line) => (
        <MapPolyline
          color={themedRouteColor(line.color, isDark)}
          coordinates={line.path}
          id={`home-line-${line.key}`}
          key={line.key}
          opacity={faint ? 0.45 : 0.9}
          testID={`map-line-${line.key}`}
          width={3}
          // Under the map's own street and stop names, which stay readable over it.
          zIndex={-1}
        />
      ))}
      {STOP_KINDS.map((kind) => (
        // A kind at a time: each fades in at the zoom it starts showing at. With the lines, under the map's names.
        <LineStops circles={circles[kind]} key={kind} kind={kind} onPress={onStopPress ? pressDot : undefined} zIndex={-1} />
      ))}
    </>
  );
}

const STOP_KINDS: readonly MapLineKind[] = ['bus', 'ferry', 'rail', 'subway'];

/** One kind of line's stops, fading in and out as the map zooms past where they show. */
function LineStops({ circles, kind, onPress, zIndex }: { circles: readonly MapCircle[]; kind: MapLineKind; onPress?: (key: string) => void; zIndex: number }) {
  const shown = circles.length > 0;
  const opacity = useFade(shown);
  // What it last showed stays while it fades away.
  const [last, setLast] = useState(circles);
  if (shown && last !== circles) setLast(circles);
  if (!shown && (opacity === 0 || last.length === 0)) return null;
  return <MapCircles circles={shown ? circles : last} fromZoom={STOPS_FROM_ZOOM[kind]} id={`map-line-stops-${kind}`} onPress={shown ? onPress : undefined} opacity={opacity} testID="map-line-stops" zIndex={zIndex} />;
}

type MapExtraLayersProps = Omit<MapLineLayersProps, 'lines'> & { stop: MapStop | null };

/** MapLineLayers with the lines the app provides, and the tapped stop's name pill. */
export function MapExtraLayers({ stop, ...layers }: MapExtraLayersProps) {
  const extras = useMapExtras();
  if (!extras) return null;
  return (
    <>
      <MapLineLayers {...layers} lines={extras.lines} />
      {stop ? <StopPill key={`${stop.name}@${stop.coordinate.latitude},${stop.coordinate.longitude}`} onPress={() => extras.openStop(stop)} stop={stop} /> : null}
    </>
  );
}
