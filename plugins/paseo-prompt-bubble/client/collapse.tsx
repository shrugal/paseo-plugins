import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text, View } from "react-native";
import type { Theme } from "./bubble";

/** The height a long prompt is cut to, as in Paseo's own bubble. */
const PREVIEW_HEIGHT = 240;
/** Cutting off less than this would only trade a line or two for a click. */
const MIN_HIDDEN_HEIGHT = 72;
const LINE_HEIGHT = 21;
const CHARS_PER_LINE = 80;

/** Prompts the user opened, kept while the timeline unmounts rows that are off screen. */
const expandedPrompts = new Set<string>();

export function forgetExpandedPrompts(): void {
  expandedPrompts.clear();
}

/** A guess for the first frame, so a long prompt does not mount at full height and then shrink. */
function looksLong(text: string): boolean {
  let lines = 0;
  for (const line of text.split("\n")) lines += Math.max(1, Math.ceil(line.length / CHARS_PER_LINE));
  return lines * LINE_HEIGHT > PREVIEW_HEIGHT + MIN_HIDDEN_HEIGHT;
}

/** Cuts a long prompt to a preview, with a control to show the rest. */
export function Collapsible({
  id,
  text,
  theme,
  children,
}: {
  id: string;
  text: string;
  theme: Theme;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(() => expandedPrompts.has(id));
  const [long, setLong] = useState(() => looksLong(text));

  const measure = (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    // A hidden panel lays out at zero height, which says nothing about the prompt.
    if (height > 0) setLong(height > PREVIEW_HEIGHT + MIN_HIDDEN_HEIGHT);
  };
  const toggle = () => {
    if (expanded) expandedPrompts.delete(id);
    else expandedPrompts.add(id);
    setExpanded(!expanded);
  };

  return (
    <View style={{ gap: 6, minWidth: 0, maxWidth: "100%" }}>
      <View
        style={
          long && !expanded
            ? // On native, "hidden" would cap the measured content too; "scroll" clips just the same.
              { maxHeight: PREVIEW_HEIGHT, overflow: Platform.OS === "web" ? "hidden" : "scroll" }
            : null
        }
      >
        <View onLayout={measure} style={{ flexShrink: 0, gap: 10 }}>
          {children}
        </View>
      </View>
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          hitSlop={6}
          onPress={toggle}
          style={{ alignSelf: "flex-start" }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {expanded ? "Show less" : "Show more"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
