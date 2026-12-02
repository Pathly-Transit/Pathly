/**
 * The MTA's peak-direction express variants (`6X`, `7X`, `FX`): the same line, signed as its
 * letter in a diamond rather than a circle. Returns the line it runs as, or null.
 */
export function subwayExpressLine(shortName: string): string | null {
  return /^[0-9A-Z]X$/.test(shortName) ? shortName[0]! : null;
}

/** A line's name in words, where there's no diamond to draw: "6 express" for `6X`, else its own. */
export function lineInWords(shortName: string): string {
  const line = subwayExpressLine(shortName);
  return line ? `${line} express` : shortName;
}
