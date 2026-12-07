import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import type { PromptBubbleData } from "../shared/contract";
import { type AnnotationSegment, isLongQuote, parsePrompt, splitCodeBlocks } from "./blocks";
import { mixColors } from "./colors";
import { PromptImages, usePromptImages } from "./images";

type Props = PluginTimelineItemProps<PromptBubbleData>;
export type Theme = Props["theme"];

const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

/**
 * How far the bubble is lifted from `surface2` toward the text color. Paseo paints inline code in
 * `surface2`, so a bubble in that color hides it. The lift is about one step of Paseo's surface scale,
 * the same contrast inline code has against the page in a reply.
 */
const BUBBLE_LIFT = 0.08;

/**
 * Lets a run with no break in it, such as a long list of IDs, wrap at any character. Paseo's Markdown
 * sets no word breaking on the web, and the rule is inherited. Native text already breaks such runs.
 */
const WRAP_ANYWHERE = Platform.OS === "web" ? ({ overflowWrap: "anywhere" } as object) : null;

const CODE_LINE_HEIGHT = 18;
const CODE_PADDING = 12;
/** A code block taller than this many lines scrolls inside the bubble. */
const CODE_MAX_LINES = 20;

/** A prompt, right-aligned like Paseo's own bubble, with Markdown, images and annotation quotes. */
export function PromptBubble({ agentId, item, theme, layout, timestamp }: Props) {
  const { text } = item.data;
  const images = usePromptImages(agentId, item.data);
  const segments = useMemo(() => parsePrompt(text), [text]);
  const toast = useToast();

  const copy = () => {
    copyText(text).then(
      () => toast.show("Prompt copied"),
      () => toast.error("Could not copy the prompt"),
    );
  };

  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", marginVertical: 8 }}>
      <View style={{ alignItems: "flex-end", maxWidth: layout.compact ? "92%" : "80%", gap: 4 }}>
        <View
          style={[
            {
              backgroundColor: mixColors(theme.colors.surface2, theme.colors.foreground, BUBBLE_LIFT),
              borderRadius: 18,
              borderTopRightRadius: 4,
              paddingHorizontal: 16,
              paddingVertical: 12,
              gap: 10,
              minWidth: 0,
              // A line with no break in it would otherwise widen the bubble past its column.
              maxWidth: "100%",
              flexShrink: 1,
            },
            WRAP_ANYWHERE,
          ]}
        >
          {images.length > 0 ? <PromptImages images={images} theme={theme} /> : null}
          {segments.map((segment, index) =>
            segment.type === "markdown" ? (
              <RichText key={index} text={segment.text} theme={theme} />
            ) : (
              <AnnotationQuote key={index} segment={segment} theme={theme} compact={layout.compact} />
            ),
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{formatTime(timestamp)}</Text>
          {text.trim() ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Copy prompt" hitSlop={8} onPress={copy}>
              <Icon name="Copy" size={13} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Markdown with its fenced code blocks drawn here, on the same background as code in annotation quotes. */
function RichText({ text, theme }: { text: string; theme: Theme }) {
  const parts = useMemo(() => splitCodeBlocks(text), [text]);
  return (
    <>
      {parts.map((part, index) =>
        part.type === "markdown" ? (
          <Markdown key={index}>{part.text}</Markdown>
        ) : (
          <CodeBlock key={index} code={part.code} theme={theme} />
        ),
      )}
    </>
  );
}

/** Code without wrapping: long lines scroll sideways, and more than `CODE_MAX_LINES` lines scroll down. */
function CodeBlock({ code, theme, numberOfLines }: { code: string; theme: Theme; numberOfLines?: number }) {
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface0,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        overflow: "hidden",
      }}
    >
      <ScrollView
        nestedScrollEnabled
        style={{ maxHeight: CODE_MAX_LINES * CODE_LINE_HEIGHT + 2 * CODE_PADDING }}
      >
        <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ padding: CODE_PADDING }}>
          <Text
            selectable
            numberOfLines={numberOfLines}
            style={{
              color: theme.colors.foreground,
              fontFamily: MONOSPACE,
              fontSize: 12,
              lineHeight: CODE_LINE_HEIGHT,
            }}
          >
            {code}
          </Text>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

function AnnotationQuote({
  segment,
  theme,
  compact,
}: {
  segment: AnnotationSegment;
  theme: Theme;
  compact: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = isLongQuote(segment.quote);
  const folded = long && !expanded ? 4 : undefined;
  const muted = theme.colors.foregroundMuted;
  const fontSize = compact ? 14 : 15;

  return (
    <View style={{ gap: 10 }}>
      <View style={{ borderLeftWidth: 3, borderLeftColor: `${muted}66`, paddingLeft: 12, gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon
            name={segment.kind === "browser-element" ? "MousePointerClick" : "TextQuote"}
            size={13}
            color={muted}
          />
          <Text style={{ color: muted, fontSize: 12, fontWeight: "600" }}>{segment.label}</Text>
        </View>
        {segment.quote && segment.code ? (
          <CodeBlock code={segment.quote} theme={theme} numberOfLines={folded} />
        ) : segment.quote ? (
          <Text
            selectable
            numberOfLines={folded}
            style={{
              color: `${theme.colors.foreground}cc`,
              fontSize,
              lineHeight: Math.round(fontSize * 1.4),
            }}
          >
            {segment.quote}
          </Text>
        ) : null}
        {long ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? "Show less of the quote" : "Show all of the quote"}
            onPress={() => setExpanded((value) => !value)}
          >
            <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
              {expanded ? "Show less" : "Show all"}
            </Text>
          </Pressable>
        ) : null}
        {segment.detail ? (
          <Text selectable numberOfLines={1} style={{ color: muted, fontSize: 11, fontFamily: MONOSPACE }}>
            {segment.detail}
          </Text>
        ) : null}
      </View>
      {segment.feedback ? <RichText text={segment.feedback} theme={theme} /> : null}
    </View>
  );
}

function formatTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return time;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}
