import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { MapLine } from '../data/lineLayers';
import { themedRouteColor } from '../data/routeColors';
import type { SavedLocation } from '../data/userData';
import { MapPolyline } from '../map/MapCanvas';
import type { MapStop } from '../map/mapTypes';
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
  /** A map with a trip or line of its own draws these faint, so its own stands out. */
  faint?: boolean;
  /** Lines the map already draws (lineLayerRouteKey): its own style wins over theirs. */
  except?: readonly string[];
};

/** How strongly the switched-on lines draw: on their own, and beside a map's own trip or line. */
const LINE_OPACITY = 0.9;
const FAINT_LINE_OPACITY = 0.25;

/** The lines a rider switched on (the map's own station icons and names mark their stops). */
export function MapLineLayers({ except, faint = false, lines }: MapLineLayersProps) {
  const { isDark } = useTheme();
  const shown = useMemo(() => (except?.length ? lines.filter((line) => !except.includes(line.key)) : lines), [except, lines]);
  return (
    <>
      {shown.map((line) => (
        <MapPolyline
          color={themedRouteColor(line.color, isDark)}
          coordinates={line.path}
          id={`home-line-${line.key}`}
          key={line.key}
          opacity={faint ? FAINT_LINE_OPACITY : LINE_OPACITY}
          testID={`map-line-${line.key}`}
          width={3}
          // Under the map's own street and stop names, which stay readable over it.
          zIndex={-5}
        />
      ))}
    </>
  );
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
