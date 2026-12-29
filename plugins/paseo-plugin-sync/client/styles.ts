import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";

export type Styles = ReturnType<typeof makeStyles>;

export function makeStyles(theme: PluginTheme) {
  const { colors } = theme;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.surface0 },
    scroll: { padding: 12, gap: 12 },
    stack: { gap: 12 },
    text: { color: colors.foreground, fontSize: 13, lineHeight: 18, flexShrink: 1 },
    muted: { color: colors.foregroundMuted, fontSize: 13 },
    good: { color: colors.statusSuccess, fontSize: 13 },
    warn: { color: colors.statusWarning, fontSize: 13 },
    error: { color: colors.statusDanger, fontSize: 13 },
    iconButton: {
      width: 32,
      height: 32,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
    },
    pressed: { opacity: 0.6 },
    activity: { padding: 12, gap: 6 },
    activityRow: { flexDirection: "row", gap: 10 },
    time: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] },
  });
}

export function toggle(list: readonly string[], value: string, include: boolean): string[] {
  const rest = list.filter((item) => item !== value);
  return include ? [...rest, value] : rest;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function clock(time: number, seconds = false): string {
  return new Date(time).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
  });
}

export { cleanMessage as errorText } from "../shared/errors";
