import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useFade } from '../hooks/useFade';
import { MapMarker } from '../map/MapCanvas';
import type { MapPoint } from '../map/mapTypes';

/**
 * A station's way in or out on a map: a rounded square in the line's color with a bold white arrow,
 * bigger for the one the rider's walk goes by (`chosen`). It fades in as it's shown and out as it's
 * hidden, like the map's other markers, and is gone once faded out.
 */
export function EntranceMarker({ accessibilityLabel, chosen = false, color, coordinate, onPress, shown = true, testID, zIndex = 2 }: {
  accessibilityLabel?: string;
  chosen?: boolean;
  color: string;
  coordinate: MapPoint;
  onPress?: () => void;
  shown?: boolean;
  testID?: string;
  zIndex?: number;
}) {
  const opacity = useFade(shown);
  if (!shown && opacity === 0) return null;
  return (
    <MapMarker accessibilityLabel={accessibilityLabel} coordinate={coordinate} onPress={shown ? onPress : undefined} testID={testID} zIndex={chosen ? zIndex + 1 : zIndex}>
      <View pointerEvents="none" style={[styles.dot, chosen && styles.chosen, { backgroundColor: color, opacity }]} testID={testID ? `${testID}-marker` : undefined}>
        <Svg fill="none" height={chosen ? 16 : 12} viewBox="0 0 12 12" width={chosen ? 16 : 12}>
          <Path d="M2 6h7.2M6.4 2.8 9.6 6l-3.2 3.2" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} />
        </Svg>
      </View>
    </MapMarker>
  );
}

const styles = StyleSheet.create({
  dot: { width: 19, height: 19, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#FFFFFF', borderRadius: 7 },
  chosen: { width: 27, height: 27, borderWidth: 2, borderRadius: 10 },
});
