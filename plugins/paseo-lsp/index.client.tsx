import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { NativeInstaller, disposeNative } from './client/native-installer.tsx';
import { restart } from './shared/contracts.ts';
import { ResultsPanel } from './client/results-panel.tsx';
import { OutlinePanel } from './client/outline-panel.tsx';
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
  const removeRename = client.addWorkspacePanel({ id: 'rename-diff', title: 'Rename diff', icon: 'FileDiff', context: 'workspace', locations: ['workspace'], Component: RenamePanel });
  function Installer(props: PluginSidebarItemProps) {
    return <NativeInstaller {...props} openResults={workspaceId => client.openPanel('navigation', { workspaceId, location: 'explorer' })} openDiff={workspaceId => client.openPanel('rename-diff', { workspaceId, location: 'workspace' })} />;
  }
  const removeSettings = client.addSettingsScreen({ id: 'servers', title: 'Default servers', icon: 'Server', Component: LspSettings });
  const remove = client.addSidebarFooterItem({ id: 'native-navigation', title: 'Native code navigation', Component: Installer });
  return async () => { await disposeNative(); remove(); removeSettings(); removePanel(); removeOutlineItem(); removeShowOutline(); removeOutline(); removeRename(); removeRestart(); };
}
