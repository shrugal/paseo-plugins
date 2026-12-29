import type { PromptAuthor } from "../shared/contract";

export interface HostAccount {
  id: string;
  label: string;
  /** Software rather than a person. */
  service: boolean;
}

/**
 * The name to show above a prompt, or null on a host only one person uses. Like Paseo's own bubble, it
 * takes the account's current name, and the one stored with the prompt when the account is gone.
 */
export function authorName(
  author: PromptAuthor | undefined,
  accounts: readonly HostAccount[] | undefined,
): string | null {
  if (!author || !accounts) return null;
  const current = accounts.find((account) => account.id === author.accountId);
  const people = accounts.filter((account) => !account.service).length;
  if (current && people < 2) return null;
  return current?.label ?? author.label;
}
