/** Paseo's default syntax theme, used where the chosen one cannot be read. */
export const DEFAULT_SYNTAX_THEME = "one";

/**
 * The syntax theme chosen in Settings → Appearance. Paseo has no plugin API for it, so this reads the
 * app settings Paseo stores in the web and desktop clients; phones get the default.
 */
export function syntaxTheme(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): string {
  try {
    const stored = storage?.getItem("@paseo:app-settings");
    const theme = stored ? (JSON.parse(stored) as { syntaxTheme?: unknown }).syntaxTheme : undefined;
    return typeof theme === "string" && theme ? theme : DEFAULT_SYNTAX_THEME;
  } catch {
    return DEFAULT_SYNTAX_THEME;
  }
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()` as red, green and blue from 0 to 255. */
export function parseColor(color: string): [number, number, number] | null {
  const value = color.trim();
  const hex = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex.slice(0, 6);
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/**
 * Whether the theme wants the light or the dark syntax colors. Paseo before 0.23 does not say which it
 * is, so there the brightness of its background tells.
 */
export function colorScheme(theme: {
  appearance?: "light" | "dark";
  colors: { surface0: string };
}): "light" | "dark" {
  return theme.appearance ?? surfaceScheme(theme.colors.surface0);
}

function surfaceScheme(surface: string): "light" | "dark" {
  const rgb = parseColor(surface);
  if (!rgb) return "dark";
  const [red, green, blue] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.4 ? "light" : "dark";
}

/** `color` at `alpha` opacity, or `fallback` when the color cannot be read. */
export function withAlpha(color: string, alpha: number, fallback: string): string {
  const rgb = parseColor(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : fallback;
}

/** `from` moved `amount` (0 to 1) of the way to `to`, or `fallback` when either cannot be read. */
export function mix(from: string, to: string, amount: number, fallback: string): string {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return fallback;
  return `rgb(${a.map((channel, index) => Math.round(channel + (b[index]! - channel) * amount)).join(", ")})`;
}

const toLinear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (value: number) => {
  const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
};

/**
 * A `#rrggbb` color with its chroma scaled by `keep` in the OKLab space, which leaves its lightness
 * and hue alone. Paseo's Files tab tones its file icons down this way.
 */
export function desaturate(hex: string, keep: number): string {
  const rgb = parseColor(hex);
  if (!rgb) return hex;
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * keep;
  const bb = (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * keep;
  const l3 = (lightness + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m3 = (lightness - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s3 = (lightness - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  const out = [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
  return `#${out.map((value) => fromLinear(value).toString(16).padStart(2, "0")).join("")}`;
}
