/** Color helpers for the bubble. Pure functions, no React Native, so tests run them directly. */

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function channels(color: string): [number, number, number] | undefined {
  const match = HEX.exec(color.trim());
  if (!match) return undefined;
  const digits = match[1].length === 3 ? [...match[1]].map((digit) => digit + digit).join("") : match[1];
  return [0, 2, 4].map((start) => parseInt(digits.slice(start, start + 2), 16)) as [number, number, number];
}

/**
 * Blends `tint` into `base`: an `amount` of 0 gives `base`, 1 gives `tint`. Paseo's themes use
 * `#rgb` and `#rrggbb`; for any other color it returns `base` unchanged.
 */
export function mixColors(base: string, tint: string, amount: number): string {
  const from = channels(base);
  const to = channels(tint);
  if (!from || !to) return base;
  const mixed = from.map((value, index) => Math.round(value + (to[index] - value) * amount));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}
