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

/** Whether text on `surface` wants the light or the dark syntax colors. */
export function colorScheme(surface: string): "light" | "dark" {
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
