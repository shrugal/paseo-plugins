import { useEffect, useMemo, useRef } from 'react';
import { Platform } from 'react-native';
import { useRpc, type PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { useToast } from '@getpaseo/plugin/client/react-native';
import { lookup, release, inspect, rename, symbols, workspaceSymbols, type EditorApi } from '../shared/contracts.ts';
import { Intelligence } from './intelligence.ts';
import { NativeNavigation } from './native.ts';
import { useKindFilterSync } from './kind-filter.ts';

export type NativeAdapter = { navigation: NativeNavigation; intelligence: Intelligence };
const adapters = new Map<string, NativeAdapter>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
// The outline and the symbol dialog reach the web editor adapter of their host through these.
export function getAdapter(hostId: string) { return adapters.get(hostId); }
export function subscribeAdapters(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function NativeInstaller({ host, theme, openResults, openDiff, openFile, watchLoading }: PluginSidebarItemProps & { openResults(workspaceId: string): void; openDiff(workspaceId: string): void; openFile(workspaceId: string, path: string, line: number): void; watchLoading: EditorApi['watchLoading'] }) {
  const toast = useToast();
  useKindFilterSync(host.id);
  const notify = useMemo(() => (message: string, error = false) => { if (error) toast.error(message); else toast.show(message); }, [toast]);
  const find = useRpc(lookup), close = useRpc(release), analyze = useRpc(inspect), changeName = useRpc(rename), outline = useRpc(symbols), search = useRpc(workspaceSymbols);
  const api = useMemo(() => ({ lookup: find, release: close, inspect: analyze, rename: changeName, symbols: outline, workspaceSymbols: search, watchLoading }), [find, close, analyze, changeName, outline, search, watchLoading]);
  const current = useRef<{ navigation: NativeNavigation; intelligence: Intelligence } | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const adapter = { navigation: new NativeNavigation(api, host.id, openResults, notify, openDiff, openFile), intelligence: new Intelligence(api, host.id, `assist-${Date.now()}-${Math.random().toString(36).slice(2)}`, theme.colors, notify) }; adapter.navigation.colors = theme.colors; adapter.navigation.arrived = point => adapter.intelligence.markUses(point); adapters.set(host.id, adapter); current.current = adapter; changed();
    return () => { if (adapters.get(host.id) === adapter) { adapters.delete(host.id); changed(); } current.current = null; void Promise.all([adapter.navigation.dispose(), adapter.intelligence.dispose()]); };
  }, [host.id]);
  useEffect(() => { if (current.current) current.current.navigation.colors = theme.colors; current.current?.navigation.update(api, notify); current.current?.intelligence.update(api, theme.colors, notify); }, [api, notify, theme]);
  return null;
}
export async function disposeNative() { const all = [...adapters.values()]; adapters.clear(); changed(); await Promise.all(all.flatMap(adapter => [adapter.navigation.dispose(), adapter.intelligence.dispose()])); }
