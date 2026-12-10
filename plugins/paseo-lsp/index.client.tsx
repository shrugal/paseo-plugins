import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { NativeInstaller, disposeNative } from './client/native-installer.tsx';
import { restart, workspaceLoading, type EditorApi } from './shared/contracts.ts';
import { ResultsPanel } from './client/results-panel.tsx';
import { OutlinePanel } from './client/outline-panel.tsx';
import { goToFileSymbol, goToWorkspaceSymbol } from './client/symbol-search.ts';
import { RenamePanel } from './client/rename-panel.tsx';
import { LspSettings } from './client/settings.tsx';

export default function contribute(client: PluginClientContext) {
  const removeRestart = client.addCommandCenterItem({
    id: 'restart-lsp', title: 'Restart LSP servers', icon: 'RotateCw', context: 'workspace',
    async onSelect({ workspace, rpc }) { await rpc(restart, { workspaceId: workspace.id }); },
  });
  const removePanel = client.addWorkspacePanel({ id: 'navigation', title: 'Refs', icon: 'Search', context: 'workspace', locations: ['explorer'], Component: ResultsPanel });
  const removeOutline = client.addWorkspacePanel({ id: 'outline', title: 'Outline', icon: 'ListTree', locations: ['explorer'], Component: OutlinePanel });
  const removeShowOutline = client.addAction({ id: 'outline.show', title: 'Show outline', icon: 'ListTree', context: 'workspace', run({ workspaceLayout }) { workspaceLayout.open({ panelId: 'outline' }); workspaceLayout.explorer.show(); } });
  const removeOutlineItem = client.addCommandCenterItem({ id: 'show-outline', action: 'outline.show', keywords: ['symbols', 'structure'] });
  // Users can change these keys in Settings > Shortcuts. Mod is Cmd on macOS and Ctrl elsewhere; Mod+T is Paseo's New tab.
  const symbolActions = [
    client.addAction({ id: 'symbols.file', title: 'Go to symbol in file', icon: 'ListTree', context: 'workspace', run: goToFileSymbol }),
    client.addKeybinding({ action: 'symbols.file', combo: 'Mod+Shift+O' }),
    client.addCommandCenterItem({ id: 'file-symbol', action: 'symbols.file', keywords: ['outline', 'function', 'class'] }),
    client.addAction({ id: 'symbols.workspace', title: 'Go to symbol in workspace', icon: 'Search', context: 'workspace', run: goToWorkspaceSymbol }),
    client.addKeybinding({ action: 'symbols.workspace', combo: 'Mod+Alt+O' }),
    client.addCommandCenterItem({ id: 'workspace-symbol', action: 'symbols.workspace', keywords: ['function', 'class', 'definition'] }),
  ];
  const removeRename = client.addWorkspacePanel({ id: 'rename-diff', title: 'Rename diff', icon: 'FileDiff', context: 'workspace', locations: ['workspace'], Component: RenamePanel });
  const watchLoading: NonNullable<EditorApi['watchLoading']> = (input, onChange) => {
    const subscription = client.subscribe(workspaceLoading, input, event => onChange(event.loading));
    return () => subscription();
  };
  function Installer(props: PluginSidebarItemProps) {
    return <NativeInstaller {...props} watchLoading={watchLoading} openResults={workspaceId => client.openPanel('navigation', { workspaceId, location: 'explorer' })} openDiff={workspaceId => client.openPanel('rename-diff', { workspaceId, location: 'workspace' })} openFile={(workspaceId, path, line) => client.workspaceLayout(workspaceId).open({ panelId: 'paseo/file', params: { path, lineStart: line } })} />;
  }
  const removeSettings = client.addSettingsScreen({ id: 'servers', title: 'Default servers', icon: 'Server', Component: LspSettings });
  const remove = client.addSidebarFooterItem({ id: 'native-navigation', title: 'Native code navigation', Component: Installer });
  return async () => { await disposeNative(); remove(); removeSettings(); removePanel(); for (const removeSymbol of symbolActions.reverse()) removeSymbol(); removeOutlineItem(); removeShowOutline(); removeOutline(); removeRename(); removeRestart(); };
}
