import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, Pressable, Text, useWindowDimensions, View } from "react-native";
import {
  type PromptBubbleData,
  type PromptImage,
  promptImagesRpc,
  readPromptImageRpc,
} from "../shared/contract";
import type { Theme } from "./bubble";

const THUMB_WIDTH = 160;
const THUMB_HEIGHT = 120;

/** How often and how long to ask again while the daemon has not stored a prompt yet. */
const LOOKUP_INTERVAL_MS = 1000;
const LOOKUP_ATTEMPTS = 10;

const NO_IMAGES: readonly PromptImage[] = [];

/**
 * The images of a prompt. Paseo 0.19.2 leaves them out of what it passes to the plugin, so a prompt
 * that arrives without images is looked up in the agent's timeline on the daemon.
 */
export function usePromptImages(agentId: string, data: PromptBubbleData): readonly PromptImage[] {
  const lookupImages = useRpc(promptImagesRpc);
  const messageId = data.messageId ?? "";
  const query = useQuery({
    queryKey: ["prompt-bubble", "prompt-images", agentId, messageId],
    queryFn: () => lookupImages({ agentId, messageId }),
    enabled: data.images.length === 0 && messageId !== "",
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: 1,
    refetchInterval: ({ state }) =>
      state.data?.found === false && state.dataUpdateCount < LOOKUP_ATTEMPTS ? LOOKUP_INTERVAL_MS : false,
  });
  if (data.images.length > 0) return data.images;
  return query.data?.images ?? NO_IMAGES;
}

/** The images pasted into a prompt, as thumbnails that open full size. */
export function PromptImages({ images, theme }: { images: readonly PromptImage[]; theme: Theme }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
      {images.map((image) => (
        <PromptImageThumb key={image.id} image={image} theme={theme} />
      ))}
    </View>
  );
}

function PromptImageThumb({ image, theme }: { image: PromptImage; theme: Theme }) {
  const readImage = useRpc(readPromptImageRpc);
  const dimensions = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["prompt-bubble", "image", image.path],
    queryFn: () => readImage({ path: image.path }),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });

  const frame = {
    width: THUMB_WIDTH,
    height: THUMB_HEIGHT,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden" as const,
  };

  if (!query.data) {
    return (
      <View
        accessibilityLabel={image.fileName}
        style={[frame, { alignItems: "center", justifyContent: "center", gap: 4, padding: 8 }]}
      >
        <Icon name={query.isError ? "ImageOff" : "Image"} size={18} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {query.isError ? "Image unavailable" : image.fileName}
        </Text>
      </View>
    );
  }

  const uri = query.data.dataUri;
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`Open ${image.fileName}`}
        onPress={() => setOpen(true)}
        style={frame}
      >
        <Image source={{ uri }} resizeMode="cover" style={{ width: "100%", height: "100%" }} />
      </Pressable>
      {open ? (
        <Modal title={image.fileName} open onOpenChange={setOpen}>
          <Modal.Content>
            <Image
              source={{ uri }}
              resizeMode="contain"
              accessibilityLabel={image.fileName}
              style={{ width: "100%", height: Math.round(dimensions.height * 0.7) }}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}
