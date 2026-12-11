import type { ItemFilters, ItemKind, Label, ListItem, Person } from "../../shared/contract";

export const ME = "@me";

export type ListFilters = Omit<ItemFilters, "kind">;

export const DEFAULT_LIST_FILTERS: ListFilters = {
  author: null,
  assignee: ME,
  reviewer: null,
  state: "opened",
};

export const PERSON_ROLES = {
  issue: ["assignee", "author"],
  mr: ["assignee", "author", "reviewer"],
} as const satisfies Record<ItemKind, readonly (keyof ListFilters)[]>;

export type PersonRole = (typeof PERSON_ROLES)["mr"][number];

export function itemFilters(kind: ItemKind, filters: ListFilters, viewer: string): ItemFilters {
  const resolve = (value: string | null) => (value === ME ? viewer : value);
  return {
    kind,
    author: resolve(filters.author),
    assignee: resolve(filters.assignee),
    reviewer: kind === "mr" ? resolve(filters.reviewer) : null,
    state: kind === "issue" && filters.state === "merged" ? "closed" : filters.state,
  };
}

export function peopleIn(items: ListItem[]): Person[] {
  const byUsername = new Map<string, { person: Person; count: number }>();
  for (const item of items) {
    for (const person of [...(item.author ? [item.author] : []), ...item.assignees, ...item.reviewers]) {
      const entry = byUsername.get(person.username) ?? { person, count: 0 };
      entry.count += 1;
      byUsername.set(person.username, entry);
    }
  }
  return [...byUsername.values()]
    .sort((a, b) => b.count - a.count || a.person.name.localeCompare(b.person.name))
    .map((entry) => entry.person);
}

export function matchingPeople(known: Person[], term: string, found: Person[] = []): Person[] {
  const needle = term.trim().replace(/^@/, "").toLowerCase();
  const matches = (person: Person) =>
    !needle || person.username.toLowerCase().includes(needle) || person.name.toLowerCase().includes(needle);
  const seen = new Set<string>();
  return [...known.filter(matches), ...found].filter((person) => {
    if (seen.has(person.username)) {
      return false;
    }
    seen.add(person.username);
    return true;
  });
}

export function labelsIn(items: ListItem[]): { label: Label; count: number }[] {
  const byTitle = new Map<string, { label: Label; count: number }>();
  for (const item of items) {
    for (const label of item.labels) {
      const entry = byTitle.get(label.title) ?? { label, count: 0 };
      entry.count += 1;
      byTitle.set(label.title, entry);
    }
  }
  return [...byTitle.values()].sort(
    (a, b) => b.count - a.count || a.label.title.localeCompare(b.label.title),
  );
}

export type RowFilters = Pick<ItemFilters, "author" | "assignee" | "reviewer"> & { labels: string[] };

function unlisted(people: Person[], username: string | null): Person[] | null {
  if (username === null) {
    return people;
  }
  const rest = people.filter((person) => person.username !== username);
  return rest.length > 0 ? rest : null;
}

export function rowDetails(item: ListItem, filters: RowFilters | null) {
  return {
    labels: item.labels.filter((label) => !filters?.labels.includes(label.title)),
    assignees: unlisted(item.assignees, filters?.assignee ?? null),
    reviewers: unlisted(item.reviewers, filters?.reviewer ?? null),
    authors: unlisted(item.author ? [item.author] : [], filters?.author ?? null),
  };
}

export function byLabels(items: ListItem[], selected: string[]): ListItem[] {
  if (selected.length === 0) {
    return items;
  }
  return items.filter((item) =>
    selected.every((title) => item.labels.some((label) => label.title === title)),
  );
}
