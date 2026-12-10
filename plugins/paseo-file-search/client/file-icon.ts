import { desaturate } from "./colors";
import { ICON_BY_EXTENSION, ICONS } from "./file-icons";

/** How much of its colors' chroma an icon keeps, as in Paseo's Files tab. */
const KEEP_CHROMA = 0.65;
const HEX_COLOR = /#(?:[\da-f]{6}|[\da-f]{3})(?![\w-])/gi;

const toned = new Map<string, string>();

/** The icon of a file name, picked by its extension alone, as the Files tab picks it. */
export function fileIconName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1 || dot === fileName.length - 1) return "file";
  return ICON_BY_EXTENSION[fileName.slice(dot + 1).toLowerCase()] ?? "file";
}

/** The icon of a file name as an SVG document, its colors toned down like the Files tab's. */
export function fileIconSvg(fileName: string): string {
  const name = fileIconName(fileName);
  let svg = toned.get(name);
  if (svg === undefined) {
    svg = (ICONS[name] ?? ICONS.file!).replace(HEX_COLOR, (color) => desaturate(color, KEEP_CHROMA));
    toned.set(name, svg);
  }
  return svg;
}
