import { useAgent, useComposers, usePaseo } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Theme } from "./bubble";
import { type RewindMode, rewindOptions } from "./rewind";

interface Props {
  agentId: string;
  hostId: string;
  messageId: string;
  text: string;
  theme: Theme;
}

/** Takes the agent back to before a prompt, for providers that can. */
export function RewindButton({ agentId, hostId, messageId, text, theme }: Props) {
  const paseo = usePaseo();
  const toast = useToast();
  const [composer] = useComposers({ agentId });
  const provider = useAgent(agentId, (agent) => agent.provider);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<RewindMode | null>(null);
  const { data: capabilities } = useQuery({
    // A chat can move to another provider, which may rewind differently.
    queryKey: ["prompt-bubble", "capabilities", hostId, agentId, provider],
    queryFn: async () => (await paseo.agents.ref(agentId).refresh())?.agent.capabilities ?? null,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: 1,
  });
  const options = rewindOptions(capabilities);
  if (options.length === 0) return null;

  const rewind = async (mode: RewindMode) => {
    if (pending) return;
    setPending(mode);
    try {
      await paseo.agents.ref(agentId).rewind({ messageId, mode });
      // Like Paseo, hand the prompt back for editing, unless something is typed already.
      if (mode !== "files" && composer && !composer.prompt.trim()) composer.setPrompt(text);
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not rewind to this prompt");
    } finally {
      setPending(null);
    }
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Rewind to this prompt"
        hitSlop={8}
        onPress={() => setOpen(true)}
      >
        <Icon name="Undo2" size={13} color={theme.colors.foregroundMuted} />
      </Pressable>
      {open ? (
        <Modal title="Rewind to this prompt" open onOpenChange={setOpen}>
          <Modal.Content>
            {options.map(({ mode, icon, title, detail }) => (
              <Pressable
                key={mode}
                accessibilityRole="button"
                disabled={pending !== null}
                onPress={() => void rewind(mode)}
                style={{
                  flexDirection: "row",
                  gap: 12,
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  opacity: pending && pending !== mode ? 0.5 : 1,
                }}
              >
                <Icon name={icon} size={16} color={theme.colors.foreground} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                    {pending === mode ? "Rewinding…" : title}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{detail}</Text>
                </View>
              </Pressable>
            ))}
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}
