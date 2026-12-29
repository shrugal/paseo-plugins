// `openTab` shows a tab of the pane's workspace, or brings it to the front when it is already open.
export type Pane = {
  serverId: string; workspaceId: string; target: { kind: string; path?: string };
  openTab?(target: Pane['target']): void;
  openFileInWorkspace(input: { location: { path: string; lineStart: number; lineEnd: number }; disposition: 'main' }): void;
};
type Fiber = { memoizedProps?: Record<string, unknown>; return?: Fiber | null };
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }

// shortcut: React's DOM fiber key and Paseo's pane context are private; fail closed if their shapes change.
export function nativePane(element: HTMLElement): Pane | undefined {
  const key = Object.keys(element).find(key => key.startsWith('__reactFiber$'));
  let fiber = key ? (element as unknown as Record<string, Fiber>)[key] : undefined;
  for (let depth = 0; fiber && depth < 150; depth++, fiber = fiber.return ?? undefined) {
    const props = fiber.memoizedProps, value = props?.value;
    if (!object(value)) continue;
    // Paseo 0.22 moved the host and workspace into `workspace`; 0.23 also moved the commands into `commands` and passes
    // the target beside the value. All of them are read from one provider, so nested panes cannot mix identities.
    const workspace = value.workspace ?? value, commands = value.commands ?? value, target = props?.target ?? value.target;
    if (!object(workspace) || typeof workspace.serverId !== 'string' || typeof workspace.workspaceId !== 'string') continue;
    if (!object(commands) || typeof commands.openFileInWorkspace !== 'function') continue;
    if (!object(target) || typeof target.kind !== 'string' || (target.path !== undefined && typeof target.path !== 'string')) continue;
    return {
      serverId: workspace.serverId, workspaceId: workspace.workspaceId, target: target as Pane['target'],
      openFileInWorkspace: commands.openFileInWorkspace as Pane['openFileInWorkspace'],
      openTab: typeof commands.openTab === 'function' ? commands.openTab as Pane['openTab'] : undefined,
    };
  }
}
