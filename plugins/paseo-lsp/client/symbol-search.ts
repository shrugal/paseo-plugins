import type { PluginWorkspaceCommandContext } from '@getpaseo/plugin/client';
import { getAdapter } from './native-installer.tsx';
import { nativeEditors } from './native.ts';
import { editorFor, focusedFile } from './outline.ts';
import { fileItems, workspaceItems } from './symbol-match.ts';
import type { PickerSetup } from './symbol-picker.ts';
import { createLocalConfig, workspaceSetup } from '../shared/contracts.ts';
import { CONFIG_FILE, LOCAL_FILE } from '../shared/settings.ts';

// The editor the action runs for: the file of the focused tab, or else the editor with keyboard focus.
function context({ workspace, workspaceLayout }: PluginWorkspaceCommandContext) {
  const adapter = getAdapter(workspace.hostId);
  const bindings = nativeEditors(workspace.hostId, workspace.id);
  const path = focusedFile(workspaceLayout.get());
  return { adapter, source: (path ? editorFor(bindings, path) : undefined) ?? bindings.find(binding => binding.view.hasFocus) };
}

// The file's symbols load once when the dialog opens; typing filters them in source order.
export async function goToFileSymbol(command: PluginWorkspaceCommandContext) {
  const { adapter, source } = context(command);
  if (!adapter) return;
  if (!source) { adapter.navigation.notify('Open a file in its editor to go to its symbols.', true); return; }
  const loaded = adapter.intelligence.symbols(source);
  void loaded.catch(() => {});
  await adapter.navigation.goToSymbol(command.workspace.id, source, {
    title: 'Go to symbol in file',
    async search(query) {
      const result = await loaded;
      return { items: fileItems(result.symbols, source.path, query), note: result.symbols.length ? undefined : result.note ?? 'This file has no symbols.' };
    },
  });
}

// Each pause in typing asks every server of the workspace; a symbol in a file that no editor shows opens in a tab.
// Search starts every server it uses, so a workspace without a config file first chooses its default servers, which
// .paseo/lsp.local.json then keeps. If the check fails, the dialog searches, and the server explains what is missing.
export async function goToWorkspaceSymbol(command: PluginWorkspaceCommandContext) {
  const { adapter, source } = context(command);
  if (!adapter) return;
  const workspaceId = command.workspace.id;
  let setup: PickerSetup | undefined;
  try {
    const status = await command.rpc(workspaceSetup, { workspaceId });
    if (!status.configured) setup = {
      intro: `This workspace has no ${CONFIG_FILE} or ${LOCAL_FILE} yet. Choose the default servers to use here. Add saves them in ${LOCAL_FILE} and turns the others off in this workspace.`,
      servers: status.servers.map(server => ({ name: server.name, detail: [server.extensions.map(extension => `.${extension}`).join(' '), server.command, server.path && `in ${server.path}`].filter(Boolean).join(' · ') })),
      note: status.note && `There are no default servers to choose from: ${status.note}`,
      async create(servers) { adapter.navigation.notify((await command.rpc(createLocalConfig, { workspaceId, servers })).note); },
    };
  } catch { setup = undefined; }
  await adapter.navigation.goToSymbol(workspaceId, source, {
    title: 'Go to symbol in workspace', debounce: 200, setup,
    watch: onChange => adapter.intelligence.watchLoading(workspaceId, onChange),
    async search(query) {
      if (!query.trim()) return { items: [], note: 'Type a name to search the symbols of every language server in this workspace.' };
      const result = await adapter.intelligence.workspaceSymbols(command.workspace.id, query.trim());
      const omitted = result.omitted ? `${result.omitted} matches outside the workspace or past the first 200 are not shown.` : '';
      return { items: workspaceItems(result.matches, query), note: [...result.notes, omitted].filter(Boolean).join('\n') || undefined };
    },
  }, target => command.workspaceLayout.open({ panelId: 'paseo/file', params: { path: target.path, lineStart: target.range.start.line + 1 } }));
}
