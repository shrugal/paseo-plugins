import { type PluginWorkspacePanelProps, useTabState, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { FlatList, Icon, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  View,
  type FlatList as NativeFlatList,
  type TextInput as NativeTextInput,
  type TextStyle,
} from "react-native";
import { z } from "zod";
import { MAX_MATCHES, type FileMatches, type Match, type SearchOptions } from "../shared/contract";
import { colorScheme, withAlpha } from "./colors";
import { takeFocusRequest } from "./focus";
import { openTarget } from "./jump";
import { countMatches, plural, resultRows, splitPath, type Row } from "./results";
import { sameOptions, type Results, type Sessions } from "./session";
import { buildSpans } from "./spans";
import type { FileTokens, TokenStore } from "./tokens";

const DEBOUNCE_MS = 250;
/** The word search marks in an editor are fainter than the matches in result rows. */
export const MARK_ALPHA = 0.16;

const panelStateSchema = z.object({
  query: z.string(),
  caseSensitive: z.boolean(),
  wholeWord: z.boolean(),
  regex: z.boolean(),
  include: z.string(),
  exclude: z.string(),
  filters: z.boolean(),
});

type PanelState = z.infer<typeof panelStateSchema>;

const initialState: PanelState = {
  query: "",
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: "",
  exclude: "",
  filters: false,
};

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

const codeFont = Platform.select({
  web: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  ios: "Menlo",
  default: "monospace",
});
// Keeps runs of spaces in code; React Native has no such style, React Native Web passes it on.
const preserveSpaces = (Platform.OS === "web" ? { whiteSpace: "pre" } : {}) as TextStyle;
const noOutline = (Platform.OS === "web" ? { outlineStyle: "none" } : {}) as TextStyle;

function optionsOf(state: PanelState): SearchOptions {
  const { query, caseSensitive, wholeWord, regex, include, exclude } = state;
  return { query, caseSensitive, wholeWord, regex, include, exclude };
}

/** Selects the field's text, so typing replaces the last query. */
function selectAll(input: NativeTextInput | null, length: number) {
  const element = input as unknown as { select?: () => void } | null;
  if (typeof element?.select === "function") element.select();
  else input?.setSelection?.(0, length);
}

export function SearchPanel({
  workspaceId,
  revision,
  tab,
  theme,
  layout,
  host,
  sessions,
}: PluginWorkspacePanelProps & { sessions: Sessions }) {
  const colors = theme.colors;
  const compact = layout.compact;
  const [state, setState] = useTabState(tab, panelStateSchema, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const setStateRef = useRef(setState);
  setStateRef.current = setState;
  const update = useCallback((patch: Partial<PanelState>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    setStateRef.current(stateRef.current);
  }, []);

  // The search lives in the workspace's session, which the word search keys share.
  const session = sessions.get(workspaceId);
  const search = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const scheme = colorScheme(colors.surface0);
  const markColor = withAlpha(colors.statusWarning, MARK_ALPHA, `rgba(234, 179, 8, ${MARK_ALPHA})`);
  useEffect(() => {
    sessions.scheme = scheme;
    sessions.markColor = markColor;
  }, [sessions, scheme, markColor]);

  // A search that started elsewhere, such as a word search, shows its query and options here.
  useEffect(() => {
    const options = search.options;
    if (options && !sameOptions(options, optionsOf(stateRef.current))) update(options);
  }, [search.id, search.options, update]);

  // What the tab runs: its options a moment after the last edit, or at once on Enter. On mount, a
  // search already in the session wins over the options saved with the tab.
  const mounted = useRef(false);
  const { query, caseSensitive, wholeWord, regex, include, exclude } = state;
  useEffect(() => {
    const running = session.getState().options;
    if (!mounted.current) {
      mounted.current = true;
      if (running) return;
    }
    const options = { query, caseSensitive, wholeWord, regex, include, exclude };
    if (running && sameOptions(running, options)) return;
    if (!query) {
      if (running) session.clear();
      return;
    }
    const timer = setTimeout(() => session.search(options, "panel"), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [session, query, caseSensitive, wholeWord, regex, include, exclude]);
  const searchNow = useCallback(() => {
    const next = optionsOf(stateRef.current);
    if (next.query) session.search(next, "panel", { force: true });
  }, [session]);

  // A keybinding or Command Center run asks the tab to take focus, maybe with the selected text.
  const inputRef = useRef<NativeTextInput>(null);
  useEffect(() => {
    const request = takeFocusRequest(workspaceId);
    if (!request) return;
    if (request.query !== undefined) update({ query: request.query });
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      selectAll(inputRef.current, (request.query ?? stateRef.current.query).length);
    }, 80);
    return () => clearTimeout(timer);
  }, [revision, workspaceId, update]); // `update` is stable.

  const results = search.results;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setCollapsed(new Set()), [search.id]);

  const workspaceLayout = useWorkspaceLayout(workspaceId);
  // The row a click made current is on screen already; the list scrolls only for the word search keys.
  const clicked = useRef<number | null>(null);
  const openMatch = useCallback(
    (file: FileMatches, match: Match) => {
      const targets = session.targets();
      const index = targets.findIndex((target) => target.path === file.path && target.line === match.line);
      clicked.current = index === -1 ? null : index;
      session.setCurrent(clicked.current);
      const target = targets[index] ?? {
        path: file.path,
        line: match.line,
        from: match.offset,
        to: match.offset,
      };
      void openTarget(workspaceLayout, host.id, workspaceId, target);
    },
    [session, workspaceLayout, host.id, workspaceId],
  );
  const toggleFile = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);

  const files = useMemo(() => results?.files ?? [], [results]);
  const store = results ? session.tokens() : null;
  const currentTarget = search.current === null ? undefined : session.targets()[search.current];
  const currentRow = currentTarget ? `${currentTarget.path}:${currentTarget.line}` : null;
  const rows = useMemo(() => resultRows(files, collapsed), [files, collapsed]);
  // Rows have fixed heights, so the list computes its layout instead of measuring every row, which
  // it would do again on each frame of resizing the Explorer.
  const getItemLayout = useMemo(() => {
    const offsets: number[] = [];
    let offset = 0;
    for (const row of rows) {
      offsets.push(offset);
      offset += rowHeight(row, compact);
    }
    return (_data: ArrayLike<Row> | null | undefined, index: number) => ({
      index,
      offset: offsets[index] ?? offset,
      length: rows[index] ? rowHeight(rows[index], compact) : 0,
    });
  }, [rows, compact]);
  const total = useMemo(() => countMatches(files), [files]);
  const allCollapsed = files.length > 0 && files.every((file) => collapsed.has(file.path));
  const matchBackground = withAlpha(colors.statusWarning, 0.32, "rgba(234, 179, 8, 0.32)");
  const currentBackground = withAlpha(colors.accent, 0.18, colors.surface2);
  const rowContext = useMemo(
    () => ({ colors, compact, store, matchBackground, currentBackground, currentRow, openMatch, toggleFile }),
    [colors, compact, store, matchBackground, currentBackground, currentRow, openMatch, toggleFile],
  );
  const renderRow = useCallback(
    ({ item }: { item: Row }) => <ResultRow row={item} context={rowContext} />,
    [rowContext],
  );
  const padding = compact ? 12 : 8;
  const control = compact ? 36 : 26;

  const list = useRef<NativeFlatList<Row>>(null);
  const currentIndex = currentRow
    ? rows.findIndex((row) => row.kind === "match" && rowKey(row) === `m:${currentRow}`)
    : -1;
  useEffect(() => {
    if (currentIndex === -1 || search.current === clicked.current) return;
    list.current?.scrollToIndex({ index: currentIndex, viewPosition: 0.5, animated: true });
  }, [currentIndex, search.current]);

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding, gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: 6,
              backgroundColor: colors.surface1,
              paddingLeft: 8,
              paddingRight: 2,
            }}
          >
            <TextInput
              ref={inputRef}
              value={state.query}
              onChangeText={(query) => update({ query })}
              onSubmitEditing={searchNow}
              placeholder="Search"
              placeholderTextColor={colors.foregroundMuted}
              aria-label="Search the workspace"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="search"
              style={[
                {
                  flex: 1,
                  minWidth: 0,
                  color: colors.foreground,
                  fontSize: 13,
                  paddingVertical: compact ? 8 : 5,
                },
                noOutline,
              ]}
            />
            <OptionToggle
              icon="CaseSensitive"
              label="Match case"
              on={state.caseSensitive}
              onPress={() => update({ caseSensitive: !state.caseSensitive })}
              colors={colors}
              size={control}
            />
            <OptionToggle
              icon="WholeWord"
              label="Match whole word"
              on={state.wholeWord}
              onPress={() => update({ wholeWord: !state.wholeWord })}
              colors={colors}
              size={control}
            />
            <OptionToggle
              icon="Regex"
              label="Use regular expression"
              on={state.regex}
              onPress={() => update({ regex: !state.regex })}
              colors={colors}
              size={control}
            />
          </View>
          <OptionToggle
            icon="ListFilter"
            label="File filters"
            on={state.filters || Boolean(state.include || state.exclude)}
            expanded={state.filters}
            onPress={() => update({ filters: !state.filters })}
            colors={colors}
            size={control}
          />
        </View>
        {state.filters && (
          <View style={{ gap: 6 }}>
            <FilterField
              label="Files to include"
              placeholder="e.g. src, *.{ts,tsx}"
              value={state.include}
              onChange={(include) => update({ include })}
              onSubmit={searchNow}
              colors={colors}
              compact={compact}
            />
            <FilterField
              label="Files to exclude"
              placeholder="e.g. *.min.js, vendor"
              value={state.exclude}
              onChange={(exclude) => update({ exclude })}
              onSubmit={searchNow}
              colors={colors}
              compact={compact}
            />
          </View>
        )}
        <Summary
          results={results}
          searching={results?.status === "searching"}
          total={total}
          fileCount={files.length}
          linkError={search.linkError}
          colors={colors}
          size={control}
          allCollapsed={allCollapsed}
          onToggleAll={() => setCollapsed(allCollapsed ? new Set() : new Set(files.map((file) => file.path)))}
          onRefresh={searchNow}
        />
      </View>
      {!state.query ? (
        <View style={{ paddingHorizontal: padding, gap: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            Searches the text of the workspace's files, as Git sees them: ignored files are left out.
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Open from anywhere with</Text>
            <Shortcut action="find" />
          </View>
        </View>
      ) : (
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={rowKey}
          renderItem={renderRow}
          getItemLayout={getItemLayout}
          initialNumToRender={30}
          maxToRenderPerBatch={40}
          windowSize={5}
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingBottom: padding }}
        />
      )}
    </View>
  );
}

function Summary({
  results,
  searching,
  total,
  fileCount,
  linkError,
  colors,
  size,
  allCollapsed,
  onToggleAll,
  onRefresh,
}: {
  results: Results | null;
  searching: boolean;
  total: number;
  fileCount: number;
  linkError: string | null;
  colors: Colors;
  size: number;
  allCollapsed: boolean;
  onToggleAll(): void;
  onRefresh(): void;
}) {
  if (!results && !searching && !linkError) return null;
  const error = linkError ?? (results?.status === "error" ? results.message : null);
  let text: string;
  if (searching) text = total ? `Searching… ${plural(total, "result")} so far` : "Searching…";
  else if (total === 0) text = error ? "" : "No results";
  else text = `${plural(total, "result")} in ${plural(fileCount, "file")}`;
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: size }}>
        {searching && <ActivityIndicator size="small" color={colors.foregroundMuted} />}
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12 }}>
          {text}
        </Text>
        {fileCount > 0 && (
          <IconButton
            icon={allCollapsed ? "ChevronsUpDown" : "ChevronsDownUp"}
            label={allCollapsed ? "Expand all" : "Collapse all"}
            onPress={onToggleAll}
            colors={colors}
            size={size}
          />
        )}
        <IconButton icon="RotateCw" label="Search again" onPress={onRefresh} colors={colors} size={size} />
      </View>
      {results?.status === "done" && results.truncated && (
        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
          {`Showing the first ${plural(MAX_MATCHES, "result")}. Narrow the search to see the rest.`}
        </Text>
      )}
      {error && (
        <Text selectable style={{ color: colors.statusDanger, fontSize: 12 }}>
          {error}
        </Text>
      )}
    </View>
  );
}

function FilterField({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  colors,
  compact,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange(value: string): void;
  onSubmit(): void;
  colors: Colors;
  compact: boolean;
}) {
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        aria-label={label}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[
          {
            color: colors.foreground,
            fontSize: 12,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 6,
            backgroundColor: colors.surface1,
            paddingHorizontal: 8,
            paddingVertical: compact ? 8 : 4,
          },
          noOutline,
        ]}
      />
    </View>
  );
}

function OptionToggle({
  icon,
  label,
  on,
  expanded,
  onPress,
  colors,
  size,
}: {
  icon: string;
  label: string;
  on: boolean;
  expanded?: boolean;
  onPress(): void;
  colors: Colors;
  size: number;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole="button"
      aria-label={label}
      aria-pressed={expanded === undefined ? on : undefined}
      aria-expanded={expanded}
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        backgroundColor: on
          ? withAlpha(colors.accent, 0.28, colors.surface2)
          : hovered
            ? colors.surface2
            : "transparent",
      }}
    >
      <Icon name={icon} size={15} color={on ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}

function IconButton({
  icon,
  label,
  onPress,
  colors,
  size,
}: {
  icon: string;
  label: string;
  onPress(): void;
  colors: Colors;
  size: number;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole="button"
      aria-label={label}
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        backgroundColor: hovered ? colors.surface2 : "transparent",
      }}
    >
      <Icon name={icon} size={14} color={colors.foregroundMuted} />
    </Pressable>
  );
}

interface RowContext {
  colors: Colors;
  compact: boolean;
  store: TokenStore | null;
  matchBackground: string;
  currentBackground: string;
  /** `path:line` of the row the word search keys are on. */
  currentRow: string | null;
  openMatch(file: FileMatches, match: Match): void;
  toggleFile(path: string): void;
}

/** Each row's fixed height, which the list's layout relies on. */
const rowHeight = (row: Row, compact: boolean) =>
  row.kind === "file" ? (compact ? 40 : 24) : compact ? 36 : 22;

const rowKey = (row: Row) =>
  row.kind === "file" ? `f:${row.file.path}` : `m:${row.file.path}:${row.match.line}`;

const noStore = () => () => undefined;

function useFileTokens(store: TokenStore | null, file: FileMatches): FileTokens | undefined {
  useEffect(() => store?.ensure(file), [store, file]);
  return useSyncExternalStore(
    store ? store.subscribe : noStore,
    () => store?.get(file.path),
    () => undefined,
  );
}

const ResultRow = memo(function ResultRow({ row, context }: { row: Row; context: RowContext }) {
  return row.kind === "file" ? (
    <FileRow file={row.file} collapsed={row.collapsed} context={context} />
  ) : (
    <MatchRow file={row.file} match={row.match} context={context} />
  );
});

function FileRow({
  file,
  collapsed,
  context,
}: {
  file: FileMatches;
  collapsed: boolean;
  context: RowContext;
}) {
  const { colors, compact } = context;
  const [hovered, setHovered] = useState(false);
  const [name, folder] = splitPath(file.path);
  return (
    <Pressable
      onPress={() => context.toggleFile(file.path)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole="button"
      aria-expanded={!collapsed}
      aria-label={`${file.path}, ${plural(file.matches.length, "result")}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: rowHeight({ kind: "file", file, collapsed }, compact),
        paddingLeft: compact ? 10 : 6,
        paddingRight: compact ? 12 : 8,
        backgroundColor: hovered ? colors.surface1 : "transparent",
      }}
    >
      <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: 13 }}>
        {name}
      </Text>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 11 }}>
        {folder}
      </Text>
      <View style={{ minWidth: 18, paddingHorizontal: 5, borderRadius: 9, backgroundColor: colors.surface2 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, textAlign: "center" }}>
          {file.matches.length}
        </Text>
      </View>
    </Pressable>
  );
}

function MatchRow({ file, match, context }: { file: FileMatches; match: Match; context: RowContext }) {
  const { colors, compact } = context;
  const [hovered, setHovered] = useState(false);
  const tokens = useFileTokens(context.store, file);
  const runs = tokens?.lines.get(match.line) ?? null;
  const spans = useMemo(() => buildSpans(match.text, match.ranges, runs), [match, runs]);
  const palette = tokens?.palette ?? [];
  const current = context.currentRow === `${file.path}:${match.line}`;
  return (
    <Pressable
      onPress={() => context.openMatch(file, match)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole="button"
      aria-label={`Open ${file.path} at line ${match.line}`}
      aria-current={current ? "true" : undefined}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        height: rowHeight({ kind: "match", file, match }, compact),
        paddingLeft: compact ? 30 : 24,
        paddingRight: compact ? 12 : 8,
        backgroundColor: current ? context.currentBackground : hovered ? colors.surface1 : "transparent",
      }}
    >
      <Text
        style={{
          minWidth: 28,
          textAlign: "right",
          color: colors.foregroundMuted,
          fontSize: 11,
          fontFamily: codeFont,
        }}
      >
        {match.line}
      </Text>
      <Text
        numberOfLines={1}
        style={[
          { flex: 1, minWidth: 0, color: colors.foreground, fontSize: 12, fontFamily: codeFont },
          preserveSpaces,
        ]}
      >
        {spans.map((span, index) => (
          <Text
            key={index}
            style={{
              fontFamily: codeFont,
              color: span.color === -1 ? colors.foreground : (palette[span.color] ?? colors.foreground),
              backgroundColor: span.match ? context.matchBackground : undefined,
              borderRadius: span.match ? 2 : undefined,
            }}
          >
            {span.text.replace(/\t/g, "  ")}
          </Text>
        ))}
      </Text>
    </Pressable>
  );
}
