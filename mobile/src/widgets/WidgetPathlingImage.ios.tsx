import { useRef } from 'react';
import { View } from 'react-native';
import Svg, { parse } from 'react-native-svg';

import { publishPathlingImage } from './widgetBridge.ios';

/** Pixels on each side: the widget draws it at 44 points, on screens up to 3x. */
const PNG_SIZE = 132;

/**
 * Draws the rider's Pathling once, out of sight, and hands the widget a PNG of it: a widget can't
 * draw SVG. Drawn again only when the Pathling changes.
 */
export function WidgetPathlingImage({ svg }: { svg: string }) {
  const ref = useRef<Svg>(null);
  const sent = useRef<string | null>(null);
  const ast = parse(svg);
  if (!ast) return null;
  const capture = () => {
    if (sent.current === svg) return;
    ref.current?.toDataURL((base64) => {
      sent.current = svg;
      publishPathlingImage(base64);
    }, { width: PNG_SIZE, height: PNG_SIZE });
  };
  return (
    <View accessibilityElementsHidden={true} importantForAccessibility="no-hide-descendants" key={svg} onLayout={capture} pointerEvents="none" style={{ position: 'absolute', left: -1000, top: 0, width: PNG_SIZE, height: PNG_SIZE }}>
      <Svg ref={ref} {...ast.props} width={PNG_SIZE} height={PNG_SIZE}>
        {ast.children}
      </Svg>
    </View>
  );
}
