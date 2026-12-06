import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { PromptBubbleData } from "../shared/contract";
import { type AnnotationSegment, isLongQuote, parsePrompt } from "./blocks";
import { PromptImages } from "./images";

type Props = PluginTimelineItemProps<PromptBubbleData>;
export type Theme = Props["theme"];

const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

/** A prompt, right-aligned like Paseo's own bubble, with Markdown, images and annotation cards. */
export function PromptBubble({ item, theme, layout, timestamp }: Props) {
  const { text, images } = item.data;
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
          style={{
            backgroundColor: theme.colors.surface2,
            borderRadius: 18,
            borderTopRightRadius: 4,
            paddingHorizontal: 16,
            paddingVertical: 12,
            gap: 10,
            minWidth: 0,
            flexShrink: 1,
          }}
        >
          {images.length > 0 ? <PromptImages images={images} theme={theme} /> : null}
          {segments.map((segment, index) =>
            segment.type === "markdown" ? (
              <Markdown key={index}>{segment.text}</Markdown>
            ) : (
              <AnnotationCard key={index} segment={segment} theme={theme} />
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

function AnnotationCard({ segment, theme }: { segment: AnnotationSegment; theme: Theme }) {
  const [expanded, setExpanded] = useState(false);
  const long = isLongQuote(segment.quote);
  const muted = theme.colors.foregroundMuted;

  return (
    <View
      style={{
        borderLeftWidth: 3,
        borderLeftColor: theme.colors.accent,
        backgroundColor: theme.colors.surface1,
        borderRadius: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon
          name={segment.kind === "browser-element" ? "MousePointerClick" : "TextQuote"}
          size={13}
          color={muted}
        />
        <Text style={{ color: muted, fontSize: 12, fontWeight: "600" }}>{segment.label}</Text>
      </View>
      {segment.quote ? (
        <Text
          selectable
          numberOfLines={long && !expanded ? 4 : undefined}
          style={{
            color: muted,
            fontSize: 13,
            lineHeight: 18,
            fontStyle: segment.code ? "normal" : "italic",
            fontFamily: segment.code ? MONOSPACE : undefined,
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
      {segment.feedback ? <Markdown>{segment.feedback}</Markdown> : null}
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
