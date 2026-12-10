import { type PluginWorkspacePanelProps, useTabState, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { FlatList, Icon, Shortcut, TextInput } from "@getpaseo/plugin/client/ui";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import { colorScheme, mix, withAlpha } from "./colors";
import { fileIconSvg } from "./file-icon";
import { takeFocusRequest } from "./focus";
import { openTarget } from "./jump";
import {
  countMatches,
  EXPANDED,
  nextLevel,
  plural,
  resultRows,
  splitPath,
  toggleRow,
  type Expansion,
  type Level,
  type Row,
  type View as ResultsView,
} from "./results";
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
  view: z.enum(["list", "tree"]).catch("list"),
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
  view: "list",
};

// A new Search tab starts in the view picked last on this device.
const VIEW_KEY = "paseo-file-search:view";

function lastView(): ResultsView {
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY) === "tree" ? "tree" : "list";
  } catch {
    return "list";
  }
}

function rememberView(view: ResultsView) {
  try {
    globalThis.localStorage?.setItem(VIEW_KEY, view);
  } catch {
    // Storage may be full or off; the tab keeps its view anyway.
  }
}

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
  const defaults = useMemo(() => ({ ...initialState, view: lastView() }), []);
  const [state, setState] = useTabState(tab, panelStateSchema, defaults);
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
  const [expansion, setExpansion] = useState<Expansion>(EXPANDED);
  useEffect(() => setExpansion(EXPANDED), [search.id]);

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
  const toggle = useCallback((key: string) => setExpansion((current) => toggleRow(current, key)), []);

  const files = useMemo(() => results?.files ?? [], [results]);
  const store = results ? session.tokens() : null;
  const currentTarget = search.current === null ? undefined : session.targets()[search.current];
  const currentRow = currentTarget ? `${currentTarget.path}:${currentTarget.line}` : null;
  const view = state.view;
  const rows = useMemo(() => resultRows(files, view, expansion), [files, view, expansion]);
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
  const next = nextLevel(expansion.level, view, files);
  const matchBackground = withAlpha(colors.statusWarning, 0.32, "rgba(234, 179, 8, 0.32)");
  const currentBackground = withAlpha(colors.accent, 0.18, colors.surface2);
  // The Files tab draws its chevrons in a fainter gray than muted text, and faint indent guides.
  const chevronColor = mix(colors.foregroundMuted, colors.surface0, 0.35, colors.foregroundMuted);
  const guideColor = withAlpha(colors.foreground, 0.11, colors.border);
  const rowContext = useMemo(
    () => ({
      colors,
      compact,
      store,
      matchBackground,
      currentBackground,
      chevronColor,
      guideColor,
      currentRow,
      openMatch,
      toggle,
    }),
    [
      colors,
      compact,
      store,
      matchBackground,
      currentBackground,
      chevronColor,
      guideColor,
      currentRow,
      openMatch,
      toggle,
    ],
  );
  const renderRow = useCallback(
    ({ item }: { item: Row }) => <ResultRow row={item} context={rowContext} />,
    [rowContext],
  );
  const padding = compact ? 12 : 8;
  const control = compact ? 36 : 26;

  const list = useRef<NativeFlatList<Row>>(null);
  const currentIndex = currentRow ? rows.findIndex((row) => row.key === `m:${currentRow}`) : -1;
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
          view={view}
          next={next}
          onToggleView={() => {
            const other = view === "list" ? "tree" : "list";
            rememberView(other);
            update({ view: other });
          }}
          onExpand={() => setExpansion({ level: next, toggled: new Set() })}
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

const EXPAND_LABELS: Record<Level, string> = {
  all: "Expand all",
  first: "Collapse to the top level",
  none: "Collapse all",
};

function Summary({
  results,
  searching,
  total,
  fileCount,
  linkError,
  colors,
  size,
  view,
  next,
  onToggleView,
  onExpand,
  onRefresh,
}: {
  results: Results | null;
  searching: boolean;
  total: number;
  fileCount: number;
  linkError: string | null;
  colors: Colors;
  size: number;
  view: ResultsView;
  /** Where the expand button goes. */
  next: Level;
  onToggleView(): void;
  onExpand(): void;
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
          <>
            <IconButton
              icon={view === "list" ? "ListTree" : "List"}
              label={view === "list" ? "View as tree" : "View as list"}
              onPress={onToggleView}
              colors={colors}
              size={size}
            />
            <IconButton
              icon={next === "all" ? "ChevronsUpDown" : "ChevronsDownUp"}
              label={EXPAND_LABELS[next]}
              onPress={onExpand}
              colors={colors}
              size={size}
            />
          </>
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
  chevronColor: string;
  guideColor: string;
  /** `path:line` of the row the word search keys are on. */
  currentRow: string | null;
  openMatch(file: FileMatches, match: Match): void;
  toggle(key: string): void;
}

// The Files tab's tree: rows start 12 px in, each level 16 px further, with a 16 px icon and 8 px gaps.
const TREE_PADDING = 12;
const TREE_INDENT = 16;
const TREE_ICON = 16;
const TREE_GAP = 8;
const indentOf = (depth: number) => TREE_PADDING + depth * TREE_INDENT;

/** Each row's fixed height, which the list's layout relies on. */
const rowHeight = (row: Row, compact: boolean) =>
  row.kind === "match" ? (compact ? 36 : 22) : compact ? 40 : 29;

const rowKey = (row: Row) => row.key;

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
  if (row.kind === "folder") return <FolderRow row={row} context={context} />;
  if (row.kind === "file") return <FileRow row={row} context={context} />;
  return <MatchRow row={row} context={context} />;
});

/** The lines that show which folder or file a row belongs to. */
function Guides({ depth, color }: { depth: number; color: string }) {
  return (
    <>
      {Array.from({ length: depth }, (_, level) => (
        <View
          key={level}
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: indentOf(level) + TREE_ICON / 2 - 0.5,
            width: 1,
            backgroundColor: color,
          }}
        />
      ))}
    </>
  );
}

// Lucide's chevron at the Files tab's thinner stroke, which the Icon component has no prop for.
const chevronIcon = (color: string) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`,
});

function Chevron({ open, color }: { open: boolean; color: string }) {
  const icon = useMemo(() => chevronIcon(color), [color]);
  return (
    <View
      style={{
        width: TREE_ICON,
        height: TREE_ICON,
        alignItems: "center",
        justifyContent: "center",
        transform: open ? [{ rotate: "90deg" }] : undefined,
      }}
    >
      <Icon icon={icon} size={TREE_ICON} />
    </View>
  );
}

function FileIcon({ name }: { name: string }) {
  const icon = useMemo(() => ({ svg: fileIconSvg(name) }), [name]);
  return <Icon icon={icon} size={TREE_ICON} />;
}

function Count({ count, colors }: { count: number; colors: Colors }) {
  return (
    <View style={{ minWidth: 18, paddingHorizontal: 5, borderRadius: 9, backgroundColor: colors.surface2 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 11, textAlign: "center" }}>{count}</Text>
    </View>
  );
}

/** A folder or file row, laid out like the Files tab's. */
function TreeRow({
  row,
  label,
  context,
  children,
}: {
  row: Extract<Row, { kind: "folder" | "file" }>;
  label: string;
  context: RowContext;
  children(hovered: boolean): ReactNode;
}) {
  const { colors, compact } = context;
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      onPress={() => context.toggle(row.key)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole="button"
      aria-expanded={!row.collapsed}
      aria-label={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: TREE_GAP,
        height: rowHeight(row, compact),
        paddingLeft: indentOf(row.depth),
        paddingRight: TREE_GAP,
        backgroundColor: hovered ? colors.surface1 : "transparent",
      }}
    >
      <Guides depth={row.depth} color={context.guideColor} />
      <Chevron open={!row.collapsed} color={context.chevronColor} />
      {children(hovered)}
    </Pressable>
  );
}

/** The Files tab dims names until the row is hovered. */
const nameStyle = (colors: Colors, hovered: boolean): TextStyle => ({
  color: colors.foreground,
  opacity: hovered ? 1 : 0.76,
  fontSize: 14,
});

function FolderRow({ row, context }: { row: Extract<Row, { kind: "folder" }>; context: RowContext }) {
  const { colors } = context;
  return (
    <TreeRow row={row} label={`${row.path}, ${plural(row.count, "result")}`} context={context}>
      {(hovered) => (
        <>
          <Text numberOfLines={1} style={[nameStyle(colors, hovered), { flex: 1, minWidth: 0 }]}>
            {row.label}
          </Text>
          <Count count={row.count} colors={colors} />
        </>
      )}
    </TreeRow>
  );
}

function FileRow({ row, context }: { row: Extract<Row, { kind: "file" }>; context: RowContext }) {
  const { colors } = context;
  const { file } = row;
  const [name] = splitPath(file.path);
  return (
    <TreeRow row={row} label={`${file.path}, ${plural(file.matches.length, "result")}`} context={context}>
      {(hovered) => (
        <>
          <FileIcon name={name} />
          <Text numberOfLines={1} style={[nameStyle(colors, hovered), { flexShrink: 1 }]}>
            {name}
          </Text>
          <Text
            numberOfLines={1}
            style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 12 }}
          >
            {row.folder}
          </Text>
          <Count count={file.matches.length} colors={colors} />
        </>
      )}
    </TreeRow>
  );
}

function MatchRow({ row, context }: { row: Extract<Row, { kind: "match" }>; context: RowContext }) {
  const { colors, compact } = context;
  const { file, match } = row;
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
        gap: TREE_GAP,
        height: rowHeight(row, compact),
        // The line numbers end where the file's icon does, so the code lines up with its name.
        paddingLeft: indentOf(row.depth - 1) + TREE_PADDING,
        paddingRight: TREE_GAP,
        backgroundColor: current ? context.currentBackground : hovered ? colors.surface1 : "transparent",
      }}
    >
      <Guides depth={row.depth} color={context.guideColor} />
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
