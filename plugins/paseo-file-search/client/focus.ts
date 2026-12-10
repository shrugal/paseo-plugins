/** The longest selection that becomes the query. */
const MAX_SELECTION = 200;

/** What the next reveal of a workspace's Search tab should do: focus the field, maybe with a query. */
const requests = new Map<string, { query?: string }>();

export function requestFocus(workspaceId: string, query?: string): void {
  requests.set(workspaceId, query ? { query } : {});
}

export function takeFocusRequest(workspaceId: string): { query?: string } | undefined {
  const request = requests.get(workspaceId);
  requests.delete(workspaceId);
  return request;
}

/** The page's selected text when it is one short line, as in the editor; otherwise undefined. */
export function selectedText(selection: { toString(): string } | null | undefined): string | undefined {
  const text = selection?.toString() ?? "";
  return text.trim() && text.length <= MAX_SELECTION && !/[\r\n]/.test(text) ? text : undefined;
}
