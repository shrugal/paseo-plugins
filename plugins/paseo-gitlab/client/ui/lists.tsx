import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { useRpc } from "../account";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React, { Fragment, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import {
  itemListRpc,
  todoDoneRpc,
  usersRpc,
  type ItemFilters,
  type ItemKind,
  type ItemRef,
  type ListItem,
  type Lists,
  type Person,
  type Label,
  type Todo,
} from "../../shared/contract";
import { Avatar, Badge, Button, errorText, IconButton, Labels, PipelineDot } from "./common";
import {
  byLabels,
  DEFAULT_LIST_FILTERS,
  itemFilters,
  labelsIn,
  matchingPeople,
  ME,
  peopleIn,
  PERSON_ROLES,
  rowDetails,
  type ListFilters,
  type PersonRole,
  type RowFilters,
} from "./filters";
import { humanize, mergeStatusLabel, shortReference, timeAgo } from "./format";
import { useDebounced } from "./picker";
import { LISTS_KEY, LISTS_REFRESH_MS } from "./queries";
import { SearchPanel } from "./search";
import type { Styles } from "./styles";
import { readLocalStore, writeLocalStore } from "../local-store";

type TabId = "todos" | "issues" | "mrs" | "search";

type Ui = { theme: PluginTheme; styles: Styles; viewer: string };

const TODO_ACTIONS: Record<string, string> = {
  assigned: "assigned you",
  mentioned: "mentioned you",
  directly_addressed: "addressed you",
  build_failed: "pipeline failed",
  marked: "to-do you added",
  approval_required: "needs your approval",
  unmergeable: "can no longer merge",
  review_requested: "requested your review",
  review_submitted: "reviewed",
  merge_train_removed: "removed from the merge train",
  member_access_requested: "requested access",
};

function todoAction(action: string): string {
  return TODO_ACTIONS[action] ?? humanize(action).toLowerCase();
}

function PeopleLine({ label, people, styles }: { label: string; people: Person[]; styles: Styles }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Text style={[styles.small, { width: 64, lineHeight: 20 }]}>{label}</Text>
      {people.length === 0 ? (
        <Text style={[styles.small, { lineHeight: 20 }]}>None</Text>
      ) : (
        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4 }}>
          {people.map((person) => (
            <View key={person.username} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Avatar person={person} styles={styles} size={20} />
              <Text style={styles.text} numberOfLines={1}>
                {person.name}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function ItemRow({
  item,
  onOpen,
  ui,
  filters = null,
}: {
  item: ListItem;
  onOpen: (ref: ItemRef) => void;
  ui: Ui;
  filters?: RowFilters | null;
}) {
  const { styles, theme } = ui;
  const details = rowDetails(item, filters);
  const people = [
    details.assignees && {
      label: item.assignees.length > 1 ? "Assignees" : "Assignee",
      people: details.assignees,
    },
    item.kind === "mr"
      ? details.reviewers && {
          label: item.reviewers.length > 1 ? "Reviewers" : "Reviewer",
          people: details.reviewers,
        }
      : details.authors && { label: "Author", people: details.authors },
  ].filter((line) => line !== null);
  const finished = item.state !== null && item.state !== "opened";
  const mergeStatus =
    item.kind === "mr" && !finished && item.mergeStatus !== "DRAFT_STATUS"
      ? mergeStatusLabel(item.mergeStatus)
      : null;
  const meta = [
    shortReference(item.reference),
    timeAgo(item.updatedAt),
    item.userNotesCount > 0 ? `💬 ${item.userNotesCount}` : null,
    mergeStatus,
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.reference} ${item.title}`}
      onPress={() => onOpen({ kind: item.kind, projectPath: item.projectPath, iid: item.iid })}
      style={({ pressed }) => [
        styles.listRow,
        { gap: 8, paddingVertical: 10 },
        pressed ? styles.listRowPressed : null,
      ]}
    >
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ width: 8, paddingTop: 6, alignItems: "center" }}>
          <PipelineDot status={item.pipelineStatus} theme={theme} styles={styles} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={[styles.listTitle, { fontWeight: "500" }]} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={styles.small} numberOfLines={1}>
            {meta.join(" · ")}
          </Text>
          {finished || item.confidential ? (
            <View style={[styles.row, { gap: 4 }]}>
              {finished ? (
                <Badge
                  label={humanize(item.state ?? "")}
                  styles={styles}
                  color={item.state === "merged" ? theme.colors.accent : undefined}
                />
              ) : null}
              {item.confidential ? (
                <Badge label="Confidential" styles={styles} color={theme.colors.statusWarning} />
              ) : null}
            </View>
          ) : null}
          <Labels labels={details.labels} styles={styles} />
        </View>
      </View>
      {people.length > 0 ? (
        <View style={{ gap: 4, paddingLeft: 18 }}>
          {people.map((line) => (
            <PeopleLine key={line.label} label={line.label} people={line.people} styles={styles} />
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

function TodoRow({
  todo,
  onOpen,
  onDone,
  busy,
  ui,
}: {
  todo: Todo;
  onOpen: (ref: ItemRef) => void;
  onDone: () => void;
  busy: boolean;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  const open = () => {
    if (todo.target) {
      onOpen(todo.target);
    } else if (todo.webUrl) {
      void openExternalUrl(todo.webUrl);
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${todo.reference ?? ""} ${todo.title}`}
      onPress={open}
      style={({ pressed }) => [styles.listRow, pressed ? styles.listRowPressed : null]}
    >
      <View style={styles.row}>
        <Text style={styles.muted} numberOfLines={1}>
          {todo.author ? `@${todo.author.username} ` : ""}
          {todoAction(todo.action)}
        </Text>
        <View style={styles.spacer} />
        <Text style={styles.small}>{timeAgo(todo.createdAt)}</Text>
        <IconButton
          icon="Check"
          label="Mark as done"
          onPress={onDone}
          disabled={busy}
          theme={theme}
          styles={styles}
        />
      </View>
      <Text style={styles.listTitle} numberOfLines={2}>
        {todo.reference ? `${shortReference(todo.reference)} · ` : ""}
        {todo.title}
      </Text>
      {todo.body && todo.body !== todo.title ? (
        <Text style={styles.small} numberOfLines={2}>
          {todo.body}
        </Text>
      ) : null}
    </Pressable>
  );
}

function Todos({ todos, onOpen, ui }: { todos: Todo[]; onOpen: (ref: ItemRef) => void; ui: Ui }) {
  const markDone = useRpc(todoDoneRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const done = useMutation({
    mutationFn: (id: string) => markDone({ id }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: LISTS_KEY }),
    onError: (error) => toast.error(errorText(error)),
  });
  return (
    <>
      {todos.map((todo, index) => (
        <Fragment key={todo.id}>
          {index > 0 ? <View style={ui.styles.divider} /> : null}
          <TodoRow
            todo={todo}
            onOpen={onOpen}
            onDone={() => done.mutate(todo.id)}
            busy={done.isPending && done.variables === todo.id}
            ui={ui}
          />
        </Fragment>
      ))}
    </>
  );
}

type ListTab = "issues" | "mrs";
type LabelFilters = Record<ListTab, string[]>;
type ListFilterState = Record<ListTab, ListFilters>;
type Picking = PersonRole | "state" | "labels" | null;

const TAB_KEY = "paseo-gitlab:list-tab";
const LIST_FILTERS_KEY = "paseo-gitlab:list-filters";
const LABEL_FILTERS_KEY = "paseo-gitlab:label-filters";

const KIND: Record<ListTab, ItemKind> = { issues: "issue", mrs: "mr" };

const ROLES: Record<PersonRole, { title: string; icon: string }> = {
  assignee: { title: "Assignee", icon: "User" },
  author: { title: "Author", icon: "UserPen" },
  reviewer: { title: "Reviewer", icon: "UserCheck" },
};

type StateOption = { id: ListFilters["state"]; label: string; icon: string };

const STATES: Record<ItemKind, StateOption[]> = {
  issue: [
    { id: "opened", label: "Open", icon: "CircleDot" },
    { id: "closed", label: "Closed", icon: "CircleCheck" },
    { id: "all", label: "All", icon: "Layers" },
  ],
  mr: [
    { id: "opened", label: "Open", icon: "GitPullRequest" },
    { id: "merged", label: "Merged", icon: "GitMerge" },
    { id: "closed", label: "Closed", icon: "GitPullRequestClosed" },
    { id: "all", label: "All", icon: "Layers" },
  ],
};

const TABS: { id: TabId; label: string }[] = [
  { id: "todos", label: "To-Do" },
  { id: "issues", label: "Issues" },
  { id: "mrs", label: "MRs" },
  { id: "search", label: "Search" },
];

function storedTab(lists: Lists): TabId {
  const stored = readLocalStore<string>(TAB_KEY);
  return (
    TABS.find((candidate) => candidate.id === stored)?.id ??
    (lists.todos.length > 0 ? "todos" : lists.mergeRequests.length > 0 ? "mrs" : "issues")
  );
}

function storedListFilters(): ListFilterState {
  const stored = readLocalStore<Partial<ListFilterState>>(LIST_FILTERS_KEY) ?? {};
  return {
    issues: { ...DEFAULT_LIST_FILTERS, ...stored.issues },
    mrs: { ...DEFAULT_LIST_FILTERS, ...stored.mrs },
  };
}

function storedLabelFilters(): LabelFilters {
  const stored = readLocalStore<Partial<LabelFilters>>(LABEL_FILTERS_KEY) ?? {};
  return { issues: stored.issues ?? [], mrs: stored.mrs ?? [] };
}

function personText(role: PersonRole, value: string | null): string {
  const title = ROLES[role].title;
  return value === null ? title : `${title}: ${value === ME ? "Me" : `@${value}`}`;
}

function emptyText(filters: ItemFilters, labelled: boolean): string {
  if (labelled) {
    return "Nothing here carries every selected label.";
  }
  const state = { opened: "open ", merged: "merged ", closed: "closed ", all: "" }[filters.state];
  return `No ${state}${filters.kind === "issue" ? "issues" : "merge requests"} match these filters.`;
}

function useItems(filters: ItemFilters) {
  const readItems = useRpc(itemListRpc);
  return useQuery({
    queryKey: [...LISTS_KEY, "items", filters],
    queryFn: () => readItems(filters),
    refetchInterval: LISTS_REFRESH_MS,
  });
}

function useWheelScrollsSideways(mounted: boolean) {
  const ref = useRef<NativeScrollView>(null);
  useEffect(() => {
    const node = Platform.OS === "web" ? (ref.current?.getScrollableNode() as HTMLElement | null) : null;
    if (!node) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      const max = node.scrollWidth - node.clientWidth;
      const next = Math.min(max, Math.max(0, node.scrollLeft + event.deltaY));
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || next === node.scrollLeft) {
        return;
      }
      node.scrollLeft = next;
      event.preventDefault();
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [mounted]);
  return ref;
}

function FilterChip({
  icon,
  text,
  active,
  label,
  onPress,
  ui,
}: {
  icon: string;
  text: string;
  active: boolean;
  label: string;
  onPress: () => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.badge,
        styles.row,
        {
          gap: 4,
          paddingVertical: 2,
          borderWidth: 1,
          borderColor: active ? theme.colors.accent : "transparent",
        },
        pressed ? { opacity: 0.7 } : null,
      ]}
    >
      <Icon name={icon} size={12} color={active ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text
        style={[styles.badgeLabel, { maxWidth: 160 }, active ? { color: theme.colors.foreground } : null]}
        numberOfLines={1}
      >
        {text}
      </Text>
    </Pressable>
  );
}

function ChoiceRow({
  leading,
  title,
  detail,
  selected,
  onPress,
  ui,
}: {
  leading: React.ReactNode;
  title: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  return (
    <Pressable
      accessibilityRole="radio"
      aria-checked={selected}
      onPress={onPress}
      style={({ pressed }) => [
        styles.listRow,
        styles.row,
        { gap: 8 },
        pressed ? styles.listRowPressed : null,
      ]}
    >
      {leading}
      <Text style={[styles.text, { flex: 1, fontWeight: selected ? "600" : "400" }]} numberOfLines={1}>
        {title}
        {detail ? <Text style={styles.muted}> {detail}</Text> : null}
      </Text>
      {selected ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
    </Pressable>
  );
}

function PersonFilterPicker({
  role,
  open,
  value,
  known,
  onChange,
  onClose,
  ui,
}: {
  role: PersonRole;
  open: boolean;
  value: string | null;
  known: Person[];
  onChange: (value: string | null) => void;
  onClose: () => void;
  ui: Ui;
}) {
  const { styles, theme, viewer } = ui;
  const findUsers = useRpc(usersRpc);
  const [search, setSearch] = useState("");
  const term = useDebounced(search.trim());
  useEffect(() => {
    if (open) {
      setSearch("");
    }
  }, [open]);
  const found = useQuery({
    queryKey: ["gitlab", "people", term],
    queryFn: () => findUsers({ search: term }),
    enabled: open && term.length > 0,
    staleTime: 5 * 60_000,
  });
  const me = known.find((person) => person.username === viewer) ?? {
    username: viewer,
    name: viewer,
    avatarUrl: null,
  };
  const people = matchingPeople([me, ...known], search, term ? (found.data?.users ?? []) : []);
  const selected = value === ME ? viewer : value;
  const pick = (next: string | null) => {
    onChange(next);
    onClose();
  };
  return (
    <Modal
      title={`Filter by ${ROLES[role].title.toLowerCase()}`}
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
    >
      <Modal.Content>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search people…"
          placeholderTextColor={theme.colors.foregroundMuted}
          autoFocus
          style={[styles.input, { minHeight: 0 }]}
        />
        {people.map((person) => (
          <ChoiceRow
            key={person.username}
            leading={<Avatar person={person} styles={styles} size={20} />}
            title={person.username === viewer ? "Me" : person.name}
            detail={`@${person.username}`}
            selected={person.username === selected}
            onPress={() => pick(person.username === viewer ? ME : person.username)}
            ui={ui}
          />
        ))}
        {term && found.isFetching ? (
          <Text style={styles.muted}>Searching…</Text>
        ) : people.length === 0 ? (
          <Text style={styles.muted}>
            {term.length < 3 ? "Type three letters or more to search everyone." : "No matches."}
          </Text>
        ) : null}
        {found.isError ? <Text style={styles.error}>{errorText(found.error)}</Text> : null}
        {value !== null ? (
          <View style={styles.row}>
            <View style={styles.spacer} />
            <Button label="Anyone" onPress={() => pick(null)} styles={styles} theme={theme} />
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

function StatePicker({
  open,
  options,
  value,
  onChange,
  onClose,
  ui,
}: {
  open: boolean;
  options: StateOption[];
  value: ListFilters["state"];
  onChange: (value: ListFilters["state"]) => void;
  onClose: () => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  return (
    <Modal title="Filter by status" open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        {options.map((state) => (
          <ChoiceRow
            key={state.id}
            leading={<Icon name={state.icon} size={14} color={theme.colors.foregroundMuted} />}
            title={state.label}
            selected={state.id === value}
            onPress={() => {
              onChange(state.id);
              onClose();
            }}
            ui={ui}
          />
        ))}
      </Modal.Content>
    </Modal>
  );
}

function LabelChip({ label, onRemove, styles }: { label: Label; onRemove?: () => void; styles: Styles }) {
  return (
    <Pressable
      accessibilityRole={onRemove ? "button" : undefined}
      accessibilityLabel={onRemove ? `Stop filtering by ${label.title}` : label.title}
      disabled={!onRemove}
      onPress={onRemove}
      style={[styles.badge, styles.row, { gap: 4, backgroundColor: label.color }]}
    >
      <Text style={[styles.badgeLabel, { color: label.textColor }]} numberOfLines={1}>
        {label.title}
      </Text>
      {onRemove ? <Icon name="X" size={11} color={label.textColor} /> : null}
    </Pressable>
  );
}

function LabelPicker({
  open,
  onClose,
  available,
  selected,
  onChange,
  ui,
}: {
  open: boolean;
  onClose: () => void;
  available: { label: Label; count: number }[];
  selected: string[];
  onChange: (next: string[]) => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  const toggle = (title: string) =>
    onChange(selected.includes(title) ? selected.filter((entry) => entry !== title) : [...selected, title]);
  return (
    <Modal title="Filter by labels" open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Modal.Content>
        <Text style={styles.small}>Shows the items that carry every label you pick.</Text>
        {available.map(({ label, count }) => {
          const checked = selected.includes(label.title);
          return (
            <Pressable
              key={label.title}
              accessibilityRole="checkbox"
              aria-checked={checked}
              onPress={() => toggle(label.title)}
              style={({ pressed }) => [
                styles.listRow,
                styles.row,
                { gap: 8 },
                pressed ? styles.listRowPressed : null,
              ]}
            >
              <View style={{ flex: 1, flexDirection: "row" }}>
                <LabelChip label={label} styles={styles} />
              </View>
              <Text style={styles.small}>{count}</Text>
              <View
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 4,
                  borderWidth: 1.5,
                  alignItems: "center",
                  justifyContent: "center",
                  borderColor: checked ? theme.colors.accent : theme.colors.foregroundMuted,
                  backgroundColor: checked ? theme.colors.accent : "transparent",
                }}
              >
                {checked ? <Icon name="Check" size={11} color={theme.colors.accentForeground} /> : null}
              </View>
            </Pressable>
          );
        })}
        <View style={styles.row}>
          <View style={styles.spacer} />
          {selected.length > 0 ? (
            <Pressable accessibilityRole="button" onPress={() => onChange([])} style={styles.button}>
              <Text style={styles.buttonLabel}>Clear</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={[styles.button, styles.buttonPrimary]}
          >
            <Text style={styles.buttonLabelPrimary}>Done</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function ItemLists({ lists, onOpen, ui }: { lists: Lists; onOpen: (ref: ItemRef) => void; ui: Ui }) {
  const { styles, theme } = ui;
  const [tab, setTabState] = useState<TabId>(() => storedTab(lists));
  const [filters, setFiltersState] = useState<ListFilterState>(storedListFilters);
  const [labelFilters, setLabelFiltersState] = useState<LabelFilters>(storedLabelFilters);
  const [picking, setPicking] = useState<Picking>(null);
  const chipRow = useWheelScrollsSideways(tab === "issues" || tab === "mrs");
  const issueFilters = itemFilters("issue", filters.issues, ui.viewer);
  const mrFilters = itemFilters("mr", filters.mrs, ui.viewer);
  const issues = useItems(issueFilters);
  const mergeRequests = useItems(mrFilters);

  const listTab: ListTab | null = tab === "issues" || tab === "mrs" ? tab : null;
  const query = tab === "issues" ? issues : mergeRequests;
  const current = tab === "issues" ? issueFilters : mrFilters;
  const unfiltered = listTab ? (query.data?.items ?? []) : [];
  const present = labelsIn(unfiltered);
  const selectedLabels = listTab
    ? labelFilters[listTab].filter((title) => present.some((entry) => entry.label.title === title))
    : [];
  const items = byLabels(unfiltered, selectedLabels);
  const rowFilters: RowFilters = {
    author: current.author,
    assignee: current.assignee,
    reviewer: current.reviewer,
    labels: selectedLabels,
  };
  const counts: Partial<Record<TabId, number>> = {
    todos: lists.todos.length,
    issues: issues.data?.items.length,
    mrs: mergeRequests.data?.items.length,
  };
  const known = picking
    ? peopleIn([
        ...lists.mergeRequests,
        ...lists.reviewMergeRequests,
        ...lists.issues,
        ...(issues.data?.items ?? []),
        ...(mergeRequests.data?.items ?? []),
      ])
    : [];
  const defaultProject =
    lists.mergeRequests[0]?.projectPath ??
    lists.issues[0]?.projectPath ??
    lists.reviewMergeRequests[0]?.projectPath ??
    "";

  const setTab = (next: TabId) => {
    setTabState(next);
    writeLocalStore(TAB_KEY, next);
  };
  const setFilter = <Key extends keyof ListFilters>(key: Key, value: ListFilters[Key]) => {
    if (!listTab) {
      return;
    }
    setFiltersState((state) => {
      const updated = { ...state, [listTab]: { ...state[listTab], [key]: value } };
      writeLocalStore(LIST_FILTERS_KEY, updated);
      return updated;
    });
  };
  const setLabelFilter = (next: string[]) => {
    if (!listTab) {
      return;
    }
    setLabelFiltersState((state) => {
      const updated = { ...state, [listTab]: next };
      writeLocalStore(LABEL_FILTERS_KEY, updated);
      return updated;
    });
  };
  const labelOf = (title: string) =>
    present.find((entry) => entry.label.title === title)?.label ?? {
      title,
      color: theme.colors.surface2,
      textColor: theme.colors.foreground,
    };
  const states = STATES[KIND[listTab ?? "mrs"]];
  const state = states.find((entry) => entry.id === current.state) ?? states[0]!;

  let listBody: React.ReactNode;
  if (tab === "todos") {
    listBody =
      lists.todos.length === 0 ? (
        <Text style={[styles.muted, { padding: 12 }]}>No pending to-dos.</Text>
      ) : (
        <Todos todos={lists.todos} onOpen={onOpen} ui={ui} />
      );
  } else if (query.isPending) {
    listBody = <Text style={[styles.muted, { padding: 12 }]}>Loading…</Text>;
  } else if (query.isError) {
    listBody = (
      <View style={styles.cardBody}>
        <Text style={styles.error}>{errorText(query.error)}</Text>
        <View style={styles.row}>
          <Button label="Retry" onPress={() => void query.refetch()} styles={styles} theme={theme} />
        </View>
      </View>
    );
  } else if (items.length === 0) {
    listBody = (
      <Text style={[styles.muted, { padding: 12 }]}>
        {emptyText(current, selectedLabels.length > 0 && unfiltered.length > 0)}
      </Text>
    );
  } else {
    listBody = items.map((item, index) => (
      <Fragment key={`${item.kind}:${item.reference}`}>
        {index > 0 ? <View style={styles.divider} /> : null}
        <ItemRow item={item} onOpen={onOpen} ui={ui} filters={rowFilters} />
      </Fragment>
    ));
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map((candidate) => {
          const active = candidate.id === tab;
          const count = counts[candidate.id];
          return (
            <Pressable
              key={candidate.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              aria-selected={active}
              onPress={() => setTab(candidate.id)}
              style={[styles.tab, active ? styles.tabActive : null]}
            >
              <Text style={[styles.tabLabel, active ? styles.tabLabelActive : null]} numberOfLines={1}>
                {candidate.label}
                {count === undefined ? "" : ` ${count}`}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {listTab ? (
        <ScrollView
          ref={chipRow}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={[styles.row, { gap: 6 }]}
        >
          <FilterChip
            icon={state.icon}
            text={state.label}
            active={state.id !== "all"}
            label="Filter by status"
            onPress={() => setPicking("state")}
            ui={ui}
          />
          {PERSON_ROLES[KIND[listTab]].map((role) => (
            <FilterChip
              key={role}
              icon={ROLES[role].icon}
              text={personText(role, filters[listTab][role])}
              active={filters[listTab][role] !== null}
              label={`Filter by ${ROLES[role].title.toLowerCase()}`}
              onPress={() => setPicking(role)}
              ui={ui}
            />
          ))}
          {present.length > 0 ? (
            <FilterChip
              icon="Tag"
              text={selectedLabels.length > 0 ? `Labels ${selectedLabels.length}` : "Labels"}
              active={selectedLabels.length > 0}
              label="Filter by labels"
              onPress={() => setPicking("labels")}
              ui={ui}
            />
          ) : null}
          {selectedLabels.map((title) => (
            <LabelChip
              key={title}
              label={labelOf(title)}
              onRemove={() => setLabelFilter(selectedLabels.filter((entry) => entry !== title))}
              styles={styles}
            />
          ))}
        </ScrollView>
      ) : null}
      {tab === "search" ? (
        <SearchPanel defaultProject={defaultProject} onOpen={onOpen} ui={ui} />
      ) : (
        <View style={styles.card}>{listBody}</View>
      )}
      {listTab
        ? PERSON_ROLES[KIND[listTab]].map((role) => (
            <PersonFilterPicker
              key={role}
              role={role}
              open={picking === role}
              value={filters[listTab][role]}
              known={known}
              onChange={(value) => setFilter(role, value)}
              onClose={() => setPicking(null)}
              ui={ui}
            />
          ))
        : null}
      <StatePicker
        open={picking === "state"}
        options={states}
        value={state.id}
        onChange={(value) => setFilter("state", value)}
        onClose={() => setPicking(null)}
        ui={ui}
      />
      <LabelPicker
        open={picking === "labels"}
        onClose={() => setPicking(null)}
        available={labelsIn(unfiltered)}
        selected={selectedLabels}
        onChange={setLabelFilter}
        ui={ui}
      />
    </View>
  );
}
