import type { PluginServerContext } from '@getpaseo/plugin/server';
import { createLocalConfig, lookup, release, inspect, rename, restart, symbols, workspaceLoading, workspaceSetup, workspaceSymbols } from './shared/contracts.ts';
import { createLocalConfig as writeLocalConfig, workspaceSetup as readSetup } from './server/config.ts';
import { Languages } from './server/languages.ts';
import { defaultServers } from './shared/settings.ts';

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(defaultServers);
  // Subscribe notifies after each successful save or reset, so lookups read the cached document.
  let current = settings.read();
  const stopSettings = settings.subscribe(state => { current = Promise.resolve(state); });
  const defaults = async () => {
    const state = await current;
    if (state.status !== 'ready') throw new Error(`Invalid default servers in the plugin settings: ${state.error}. Fix or reset them in Settings > Plugins > LSP.`);
    return state.values.servers;
  };
  const languages = new Languages(defaults);
  server.handle(lookup, async ({ workspaceId, editorId, path, kind, position, buffers, disk, shown }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return languages.lookup(workspace.workspaceDirectory, editorId, path, buffers, position, kind, undefined, { disk, shown });
  });
  server.handle(inspect, async ({ workspaceId, editorId, path, buffers, position, kind, disk, shown }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return languages.inspect(workspace.workspaceDirectory, editorId, path, buffers, position, kind, { disk, shown });
  });
  server.handle(rename, async ({ workspaceId, editorId, path, buffers, position, newName }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return languages.rename(workspace.workspaceDirectory, editorId, path, buffers, position, newName);
  });
  server.handle(symbols, async ({ workspaceId, editorId, path, buffers, disk }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return languages.symbols(workspace.workspaceDirectory, editorId, path, buffers, disk);
  });
  server.handle(workspaceSymbols, async ({ workspaceId, editorId, query, buffers, disk }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return languages.workspaceSymbols(workspace.workspaceDirectory, editorId, query, buffers, undefined, disk);
  });
  // Open until the client releases it; resolving the handler would close the subscription.
  server.handle(workspaceLoading, async ({ workspaceId, editorId }, { paseo, push, signal }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    await languages.watchLoading(workspace.workspaceDirectory, editorId, loading => { push({ loading }).catch(() => {}); }, signal);
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  });
  server.handle(workspaceSetup, async ({ workspaceId }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return readSetup(workspace.workspaceDirectory, defaults);
  });
  server.handle(createLocalConfig, async ({ workspaceId, servers }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    return writeLocalConfig(workspace.workspaceDirectory, servers);
  });
  server.handle(restart, async ({ workspaceId }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error('Workspace is unavailable.');
    await languages.restart(workspace.workspaceDirectory);
    return {};
  });
  server.handle(release, async ({ workspaceId, editorId }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (workspace) await languages.release(workspace.workspaceDirectory, editorId);
    return {};
  });
  return async () => { stopSettings(); await languages.dispose(); };
}
