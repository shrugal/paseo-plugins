import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Platform, Pressable, Text, View } from 'react-native';
import { useTabState, useWorkspaceLayout, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import type { PluginTheme } from '@getpaseo/plugin';
import { Icon } from '@getpaseo/plugin/client/ui';
import { z } from 'zod';
import type { OutlineSymbol } from '../shared/contracts.ts';
import { getAdapter, subscribeAdapters } from './native-installer.tsx';
import { nativeEditors } from './native.ts';
import { getHiddenKinds, setHiddenKinds, subscribeHiddenKinds } from './kind-filter.ts';
import { editorFor, focusedFile, nextFold, onlyKind, outlineKinds, outlineRows, rowOf, symbolAt, symbolKind, toggleKind, type OutlineRow } from './outline.ts';
import { symbolTarget } from './symbol-match.ts';

type Outline = { path: string; symbols: OutlineSymbol[]; omitted: number; note?: string; error?: string; loading: boolean };
const ROW = 26;
// The sort applies to every file and persists with the tab; the kind filter is the one the symbol dialogs share.
const viewState = z.object({ sort: z.enum(['position', 'name']) });
const defaultView: z.output<typeof viewState> = { sort: 'position' };

// Follows the file tab of the focused pane; the Explorer never takes focus, so clicking here keeps that file.
// While an agent or terminal has focus, it keeps the last file.
export function OutlinePanel({ host, workspaceId, theme, layout, tab }: PluginWorkspacePanelProps) {
  const focused = useWorkspaceLayout(workspaceId, focusedFile);
  const [path, setPath] = useState(focused);
  useEffect(() => { if (focused) setPath(focused); }, [focused]);
  const adapter = useSyncExternalStore(subscribeAdapters, () => getAdapter(host.id));
  const [outline, setOutline] = useState<Outline>();
  const [cursor, setCursor] = useState<OutlineSymbol['range']['start']>();
  const folds = useRef(new Map<string, ReadonlySet<string>>());
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { setFolded(path ? folds.current.get(path) ?? new Set() : new Set()); }, [path]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !adapter || !path) return;
    let stopped = false, doc: unknown, fetched: unknown, changed = 0, pending = false;
    const tick = () => {
      const binding = editorFor(nativeEditors(host.id, workspaceId), path);
      if (!binding) {
        doc = fetched = undefined;
        setOutline(current => current?.path === path && current.error ? current : { path, symbols: [], omitted: 0, loading: false, error: 'Open this file in its editor to see its outline.' });
        return;
      }
      const state = binding.view.state, head = state.selection.main.head, line = state.doc.lineAt(head);
      setCursor(current => current?.line === line.number - 1 && current.character === head - line.from ? current : { line: line.number - 1, character: head - line.from });
      // A new file loads at once; edits reload once typing has paused for half a second.
      if (state.doc !== doc) { changed = doc === undefined ? 0 : Date.now(); doc = state.doc; }
      if (pending || fetched === doc || Date.now() - changed < 500) return;
      pending = true;
      const requested = doc;
      setOutline(current => ({ ...(current?.path === path ? current : { path, symbols: [], omitted: 0 }), error: undefined, loading: true }));
      adapter.intelligence.symbols(binding).then(
        result => { if (!stopped) setOutline({ path, symbols: result.symbols, omitted: result.omitted, note: result.note, loading: false }); },
        error => { if (!stopped) setOutline({ path, symbols: [], omitted: 0, loading: false, error: error instanceof Error ? error.message : String(error) }); },
      ).finally(() => { fetched = requested; pending = false; });
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => { stopped = true; clearInterval(timer); };
  }, [adapter, host.id, workspaceId, path]);

  const [view, setView] = useTabState(tab, viewState, defaultView);
  const hiddenKinds = useSyncExternalStore(subscribeHiddenKinds, () => getHiddenKinds(host.id));
  const hidden = useMemo(() => new Set(hiddenKinds), [hiddenKinds]);
  const [filtering, setFiltering] = useState(false);
  const symbols = outline?.path === path ? outline.symbols : [];
  const kinds = useMemo(() => outlineKinds(symbols), [symbols]);
  const filtered = kinds.some(({ kind }) => hidden.has(kind));
  const rows = useMemo(() => outline?.error ? [] : outlineRows(symbols, folded, { sort: view.sort, hidden }), [outline?.error, symbols, folded, view.sort, hidden]);
  const fold = useMemo(() => nextFold(symbols, folded, { hidden }), [symbols, folded, hidden]);
  const marked = useMemo(() => cursor ? rowOf(rows, symbols, symbolAt(symbols, cursor)) : -1, [rows, symbols, cursor]);
  const list = useRef<FlatList<OutlineRow>>(null);
  useEffect(() => { if (marked >= 0) list.current?.scrollToIndex({ index: marked, viewPosition: 0.5, animated: false }); }, [marked]);
  const setFolds = (next: ReadonlySet<string>) => { if (path) { folds.current.set(path, next); setFolded(next); } };
  const toggle = (key: string) => {
    const next = new Set(folded);
    if (!next.delete(key)) next.add(key);
    setFolds(next);
  };
  const setHidden = (next: readonly number[]) => setHiddenKinds(host.id, next);
  const open = (symbol: OutlineSymbol) => {
    const binding = path && editorFor(nativeEditors(host.id, workspaceId), path);
    if (binding && adapter) void adapter.navigation.reveal(binding, symbolTarget(binding.path, symbol));
  };

  const colors = theme.colors;
  const status = Platform.OS !== 'web' ? 'The outline works in the desktop and web app.'
    : !path ? 'Open a file to see its outline.'
    : outline?.path !== path || (outline.loading && !symbols.length) ? 'Loading symbols…'
    : outline.error ?? (!symbols.length ? outline.note ?? 'This file has no symbols.' : !rows.length ? 'No symbols of the shown kinds.' : outline.omitted ? `${outline.omitted} more symbols are not shown.` : undefined);
  return <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
    <View style={{ paddingHorizontal: layout.compact ? 8 : 12, paddingTop: layout.compact ? 8 : 12, paddingBottom: 6 }}>
      {path ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
        <Text selectable numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontWeight: '600' }}>{path.split('/').at(-1)}</Text>
        {Platform.OS === 'web' ? <>
          <ToolButton theme={theme} icon="ArrowDownAZ" label="Sort by name" checked={view.sort === 'name'} active={view.sort === 'name'}
            onPress={() => setView({ ...view, sort: view.sort === 'name' ? 'position' : 'name' })} />
          <ToolButton theme={theme} icon="ListFilter" label={filtered ? 'Filter by kind, some kinds hidden' : 'Filter by kind'} expanded={filtering} active={filtering} marked={filtered}
            onPress={() => setFiltering(!filtering)} />
          <ToolButton theme={theme} icon={fold?.icon ?? 'ChevronsDownUp'} label={fold?.label ?? 'Collapse all'} disabled={!fold}
            onPress={() => fold && setFolds(fold.folded)} />
        </> : null}
      </View> : null}
      {path && filtering && kinds.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginTop: 6 }}>
        {kinds.map(({ kind, count }) => {
          const { icon, label, callable } = symbolKind(kind), shown = !hidden.has(kind);
          return <Pressable key={kind} accessibilityRole="checkbox" aria-checked={shown} accessibilityLabel={`${label}, ${count}`}
            accessibilityHint="Press to show or hide this kind, long press to show only this kind" ref={tooltip(`${shown ? 'Hide' : 'Show'} ${label} symbols; hold to show only these`)}
            onPress={() => setHidden(toggleKind(hiddenKinds, kind))} onLongPress={() => setHidden(onlyKind(kind))}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, height: 22, paddingHorizontal: 7, borderRadius: 11, borderWidth: 1,
              borderColor: shown ? colors.border : 'transparent', backgroundColor: shown ? colors.surface2 : 'transparent', opacity: pressed ? 0.6 : shown ? 1 : 0.55 })}>
            <Icon name={icon} size={12} color={callable && shown ? colors.accent : colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: shown ? colors.foreground : colors.foregroundMuted, fontSize: 12, textDecorationLine: shown ? 'none' : 'line-through' }}>{label}</Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{count}</Text>
          </Pressable>;
        })}
        {filtered ? <Pressable accessibilityRole="button" onPress={() => setHidden([])} hitSlop={4}
          style={({ pressed }) => ({ paddingHorizontal: 4, opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ color: colors.accent, fontSize: 12 }}>Show all</Text>
        </Pressable> : null}
      </View> : null}
      {status ? <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, marginTop: path ? 4 : 0 }}>{status}</Text> : null}
    </View>
    <FlatList ref={list} data={rows} keyExtractor={row => row.key} style={{ flex: 1 }}
      getItemLayout={(_, index) => ({ length: ROW, offset: ROW * index, index })}
      renderItem={({ item, index }) => {
        const { symbol } = item, kind = symbolKind(symbol.kind), closed = folded.has(item.key), muted = item.context;
        return <View style={{ flexDirection: 'row', alignItems: 'center', height: ROW, paddingLeft: 4 + symbol.depth * 14, paddingRight: 8, backgroundColor: index === marked ? colors.surface2 : 'transparent' }}>
          {item.parent
            ? <Pressable accessibilityRole="button" accessibilityLabel={`${closed ? 'Expand' : 'Collapse'} ${symbol.name}`} accessibilityState={{ expanded: !closed }} onPress={() => toggle(item.key)} hitSlop={4} style={{ width: 18, alignItems: 'center' }}>
              <Icon name={closed ? 'ChevronRight' : 'ChevronDown'} size={14} color={colors.foregroundMuted} />
            </Pressable>
            : <View style={{ width: 18 }} />}
          <Pressable accessibilityRole="button" accessibilityLabel={`${kind.label} ${symbol.name}, line ${symbol.selection.start.line + 1}`} accessibilityState={{ selected: index === marked }}
            onPress={() => open(symbol)} style={({ pressed }) => ({ flex: 1, minWidth: 0, height: ROW, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.6 : 1 })}>
            <Icon name={kind.icon} size={14} color={kind.callable && !muted ? colors.accent : colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: muted ? colors.foregroundMuted : colors.foreground, flexShrink: 1 }}>{symbol.name}</Text>
            {symbol.detail ? <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 2 }}>{symbol.detail}</Text> : null}
          </Pressable>
        </View>;
      }} />
  </View>;
}

// React Native Web drops `title` and `accessibilityState`, so a hover tooltip is set on the element and states use `aria-*`.
const tooltip = (label: string) => (element: unknown) => { if (Platform.OS === 'web' && element instanceof HTMLElement) element.title = label; };

// A button with `checked` is an on/off switch.
type ToolButtonProps = { theme: PluginTheme; icon: string; label: string; onPress(): void; checked?: boolean; expanded?: boolean; disabled?: boolean; active?: boolean; marked?: boolean };
function ToolButton({ theme: { colors }, icon, label, onPress, checked, expanded, disabled, active, marked }: ToolButtonProps) {
  return <Pressable accessibilityRole={checked === undefined ? 'button' : 'switch'} accessibilityLabel={label} aria-checked={checked} aria-expanded={expanded} aria-disabled={disabled}
    disabled={disabled} onPress={onPress} hitSlop={4} ref={tooltip(label)}
    style={({ pressed }) => ({ width: 24, height: 24, alignItems: 'center', justifyContent: 'center', borderRadius: 4, backgroundColor: active || pressed ? colors.surface2 : 'transparent', opacity: disabled ? 0.4 : 1 })}>
    <Icon name={icon} size={15} color={marked || active ? colors.accent : colors.foregroundMuted} />
  </Pressable>;
}
