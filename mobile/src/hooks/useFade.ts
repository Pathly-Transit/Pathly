import { useEffect, useRef, useState } from 'react';
import { Easing } from 'react-native';

import { useAppSettings } from '../theme/AppSettings';
import { SHEET_CLOSE_MS } from '../theme/sheetMotion';

const FADE_MS = 400;
const easing = Easing.inOut(Easing.quad);

/**
 * The opacity of something on a map that comes and goes: 0 to 1 as `shown` turns true (also when it
 * first appears), back to 0 as it turns false. Jumps with reduced motion.
 */
export function useFade(shown: boolean, ms = FADE_MS): number {
  const { reducedMotionActive } = useAppSettings();
  const moves = !reducedMotionActive && SHEET_CLOSE_MS > 0 && typeof requestAnimationFrame === 'function';
  const target = shown ? 1 : 0;
  const [opacity, setOpacity] = useState(moves ? 0 : target);
  const current = useRef(opacity);
  if (!moves && opacity !== target) setOpacity(target);

  useEffect(() => {
    if (!moves) {
      current.current = target;
      return undefined;
    }
    const from = current.current;
    if (from === target) return undefined;
    const startedAt = Date.now();
    let frame = 0;
    const step = () => {
      const t = Math.min(1, (Date.now() - startedAt) / ms);
      const next = t >= 1 ? target : from + (target - from) * easing(t);
      current.current = next;
      setOpacity(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [moves, ms, target]);
  return opacity;
}
