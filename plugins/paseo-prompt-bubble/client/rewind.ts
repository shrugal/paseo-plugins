/** What a rewind can bring back, and which of it the agent's provider supports. */

export type RewindMode = "conversation" | "files" | "both";

export interface RewindCapabilities {
  supportsRewindConversation?: boolean;
  supportsRewindFiles?: boolean;
  supportsRewindBoth?: boolean;
}

export interface RewindOption {
  mode: RewindMode;
  icon: string;
  title: string;
  detail: string;
}

export function rewindOptions(capabilities: RewindCapabilities | null | undefined): RewindOption[] {
  const options: RewindOption[] = [];
  if (capabilities?.supportsRewindConversation) {
    options.push({
      mode: "conversation",
      icon: "MessageSquare",
      title: "Rewind conversation",
      detail: "Removes this prompt and everything after it from the chat. Files stay as they are.",
    });
  }
  if (capabilities?.supportsRewindFiles) {
    options.push({
      mode: "files",
      icon: "FileText",
      title: "Rewind files",
      detail: "Puts the agent's file changes back to before this prompt. The chat stays as it is.",
    });
  }
  if (capabilities?.supportsRewindBoth) {
    options.push({
      mode: "both",
      icon: "Layers",
      title: "Rewind conversation and files",
      detail: "Goes back to before this prompt in the chat and in the files.",
    });
  }
  return options;
}
