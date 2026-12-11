import type {
  BoardCard,
  BoardColumn,
  BoardFilters,
  Detail,
  Discussion,
  IssueLink,
  ItemFilters,
  ItemKind,
  ItemRef,
  Job,
  Label,
  ListItem,
  Lists,
  Person,
  Pipeline,
  PipelineSummary,
  Reaction,
  RelatedMergeRequest,
  Todo,
} from "../shared/contract";

const PERSON = "username name avatarUrl";
const LABELS = "labels { nodes { title color textColor } }";
const LABELS_WITH_ID = "labels { nodes { id title color textColor } }";

const PEOPLE = `author { ${PERSON} } assignees { nodes { ${PERSON} } }`;

const PIPELINE_SUMMARY = "id iid status ref createdAt project { fullPath }";

export const MR_PIPELINE_LIMIT = 10;

const MR_ROW = `
  iid title state webUrl reference(full: true) updatedAt userNotesCount draft detailedMergeStatus
  headPipeline { iid status }
  ${PEOPLE} reviewers { nodes { ${PERSON} } }
  ${LABELS}`;

const ISSUE_ROW = `iid title state webUrl reference(full: true) updatedAt userNotesCount confidential ${PEOPLE} ${LABELS}`;

const LIST_ARGS = "state: opened, first: 50, sort: UPDATED_DESC";

export const LISTS_QUERIES = {
  mergeRequests: `
query PaseoGitLabMyMergeRequests {
  currentUser {
    authoredMergeRequests(${LIST_ARGS}) { nodes { ${MR_ROW} } }
    assignedMergeRequests(${LIST_ARGS}) { nodes { ${MR_ROW} } }
  }
}`,
  review: `
query PaseoGitLabReviewAndTodos {
  currentUser {
    reviewRequestedMergeRequests(${LIST_ARGS}) { nodes { ${MR_ROW} } }
    todos(state: [pending], first: 50) {
      nodes {
        id action body createdAt targetType targetUrl
        author { ${PERSON} }
        target { webUrl ... on Issue { iid title reference(full: true) } ... on MergeRequest { iid title reference(full: true) } }
      }
    }
  }
}`,
  issues: `
query PaseoGitLabMyIssues($me: String!) {
  assignedIssues: issues(assigneeUsernames: [$me], ${LIST_ARGS}) { nodes { ${ISSUE_ROW} } }
  authoredIssues: issues(authorUsername: $me, ${LIST_ARGS}) { nodes { ${ISSUE_ROW} } }
}`,
} as const;

const MR_LIST_FIELD = {
  assignee: "assignedMergeRequests",
  author: "authoredMergeRequests",
  reviewer: "reviewRequestedMergeRequests",
} as const;

const MR_LIST_ARGUMENT = {
  author: "authorUsername",
  assignee: "assigneeUsername",
  reviewer: "reviewerUsername",
} as const;

export function itemListRequest(filters: ItemFilters): { query: string; variables: Record<string, unknown> } {
  const state = filters.kind === "issue" && filters.state === "merged" ? "closed" : filters.state;
  if (filters.kind === "issue") {
    return {
      query: `
query PaseoGitLabIssueList($author: String, $assignee: [String!], $state: IssuableState) {
  issues(authorUsername: $author, assigneeUsernames: $assignee, state: $state, first: 50, sort: UPDATED_DESC) {
    nodes { ${ISSUE_ROW} }
  }
}`,
      variables: { author: filters.author, assignee: filters.assignee ? [filters.assignee] : null, state },
    };
  }
  const root = (["assignee", "author", "reviewer"] as const).find((role) => filters[role]);
  if (!root) {
    return {
      query: `
query PaseoGitLabMergeRequestList($state: MergeRequestState) {
  mergeRequests(state: $state, first: 50, sort: UPDATED_DESC) { nodes { ${MR_ROW} } }
}`,
      variables: { state },
    };
  }
  const others = (["author", "assignee", "reviewer"] as const).filter((role) => role !== root);
  return {
    query: `
query PaseoGitLabMergeRequestList($user: String!, ${others.map((role) => `$${role}: String`).join(", ")}, $state: MergeRequestState) {
  user(username: $user) {
    mergeRequests: ${MR_LIST_FIELD[root]}(${others.map((role) => `${MR_LIST_ARGUMENT[role]}: $${role}`).join(", ")}, state: $state, first: 50, sort: UPDATED_DESC) {
      nodes { ${MR_ROW} }
    }
  }
}`,
    variables: {
      user: filters[root],
      ...Object.fromEntries(others.map((role) => [role, filters[role]])),
      state,
    },
  };
}

export interface RawItemList {
  issues?: Nodes<RawRow>;
  mergeRequests?: Nodes<RawRow>;
  user?: { mergeRequests: Nodes<RawRow> } | null;
}

export function toItemList(kind: ItemKind, raw: RawItemList): ListItem[] {
  const rows = kind === "issue" ? nodes(raw.issues) : nodes(raw.user?.mergeRequests ?? raw.mergeRequests);
  return rows.map((row) => toListItem(kind, row, []));
}

export const USERS_QUERY = `
query PaseoGitLabUsers($search: String!) {
  users(search: $search, first: 20) { nodes { ${PERSON} } }
}`;

const DISCUSSIONS = `
  discussions(first: 100) {
    nodes {
      id resolvable resolved
      notes {
        nodes {
          id body bodyHtml system createdAt
          author { ${PERSON} }
          userPermissions { adminNote }
          position { filePath newLine oldLine positionType }
          awardEmoji { nodes { name emoji user { username } } }
          suggestions { nodes { id applied } }
        }
      }
    }
  }`;

export const ISSUE_QUERY = `
query PaseoGitLabIssue($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    issue(iid: $iid) {
      id iid title state webUrl reference(full: true) createdAt description descriptionHtml confidential
      userPermissions { canEdit: updateIssue canComment: createNote }
      author { ${PERSON} }
      assignees { nodes { ${PERSON} } }
      milestone { title }
      ${LABELS_WITH_ID}
      ${DISCUSSIONS}
    }
  }
}`;

export const MERGE_REQUEST_QUERY = `
query PaseoGitLabMergeRequest($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    mergeRequest(iid: $iid) {
      id iid title state webUrl reference(full: true) createdAt description descriptionHtml draft
      sourceBranch sourceBranchExists sourceProject { fullPath } targetBranch detailedMergeStatus approved
      userPermissions {
        canEdit: updateMergeRequest canComment: createNote canApprove canMerge canPush: pushToSourceBranch
      }
      diffRefs { baseSha headSha startSha }
      approvedBy { nodes { username } }
      mergeable conflicts autoMergeEnabled availableAutoMergeStrategies shouldBeRebased rebaseInProgress
      awardEmoji { nodes { name emoji user { username } } }
      headPipeline { iid status }
      mergeCommitSha
      pipelines(first: ${MR_PIPELINE_LIMIT}) { nodes { ${PIPELINE_SUMMARY} } }
      author { ${PERSON} }
      assignees { nodes { ${PERSON} } }
      reviewers { nodes { ${PERSON} } }
      milestone { title }
      ${LABELS_WITH_ID}
      ${DISCUSSIONS}
    }
  }
}`;

export const CREATE_NOTE_MUTATION = `
mutation PaseoGitLabCreateNote($noteableId: NoteableID!, $body: String!, $discussionId: DiscussionID) {
  createNote(input: { noteableId: $noteableId, body: $body, discussionId: $discussionId }) {
    note { id }
    errors
  }
}`;

export const MERGE_PIPELINE_QUERY = `
query PaseoGitLabMergePipeline($path: ID!, $ref: String!, $sha: String!) {
  project(fullPath: $path) {
    pipelines(ref: $ref, sha: $sha, first: 1) { nodes { ${PIPELINE_SUMMARY} } }
  }
}`;

export const PIPELINE_QUERY = `
query PaseoGitLabPipeline($path: ID!, $iid: ID!) {
  project(fullPath: $path) {
    pipeline(iid: $iid) {
      id iid status ref sha duration createdAt finishedAt path retryable cancelable
      user { ${PERSON} }
      detailedStatus { label }
      stages {
        nodes {
          name status
          jobs(first: 100) {
            nodes {
              id name status duration startedAt allowFailure manualJob retryable cancelable playable webPath
              artifacts { nodes { name fileType size downloadPath } }
              downstreamPipeline { iid status project { fullPath } }
            }
          }
        }
      }
    }
  }
}`;

const MUTATION_RESULT = "errors";

export const JOB_MUTATIONS = {
  retry: `mutation PaseoGitLabJobRetry($id: CiProcessableID!) { jobRetry(input: { id: $id }) { ${MUTATION_RESULT} } }`,
  play: `mutation PaseoGitLabJobPlay($id: CiProcessableID!) { jobPlay(input: { id: $id }) { ${MUTATION_RESULT} } }`,
  cancel: `mutation PaseoGitLabJobCancel($id: CiBuildID!) { jobCancel(input: { id: $id }) { ${MUTATION_RESULT} } }`,
} as const;

export const PIPELINE_MUTATIONS = {
  retry: `mutation PaseoGitLabPipelineRetry($id: CiPipelineID!) { pipelineRetry(input: { id: $id }) { ${MUTATION_RESULT} } }`,
  cancel: `mutation PaseoGitLabPipelineCancel($id: CiPipelineID!) { pipelineCancel(input: { id: $id }) { ${MUTATION_RESULT} } }`,
} as const;

export const TODO_DONE_MUTATION = `
mutation PaseoGitLabTodoDone($id: TodoID!) { todoMarkDone(input: { id: $id }) { ${MUTATION_RESULT} } }`;

export const CREATE_DISCUSSION_MUTATION = `
mutation PaseoGitLabCreateDiscussion($noteableId: NoteableID!, $body: String!) {
  createDiscussion(input: { noteableId: $noteableId, body: $body }) { ${MUTATION_RESULT} }
}`;

export const CREATE_DIFF_NOTE_MUTATION = `
mutation PaseoGitLabCreateDiffNote($noteableId: NoteableID!, $body: String!, $position: DiffPositionInput!) {
  createDiffNote(input: { noteableId: $noteableId, body: $body, position: $position }) { ${MUTATION_RESULT} }
}`;

export const UPDATE_NOTE_MUTATION = `
mutation PaseoGitLabUpdateNote($id: NoteID!, $body: String!) { updateNote(input: { id: $id, body: $body }) { ${MUTATION_RESULT} } }`;

export const DESTROY_NOTE_MUTATION = `
mutation PaseoGitLabDestroyNote($id: NoteID!) { destroyNote(input: { id: $id }) { ${MUTATION_RESULT} } }`;

export const UPDATE_ISSUE_MUTATION = `
mutation PaseoGitLabUpdateIssue(
  $projectPath: ID!, $iid: String!, $title: String, $description: String, $stateEvent: IssueStateEvent, $labelIds: [ID!]
) {
  updateIssue(input: {
    projectPath: $projectPath, iid: $iid, title: $title, description: $description, stateEvent: $stateEvent, labelIds: $labelIds
  }) { ${MUTATION_RESULT} }
}`;

export const UPDATE_MERGE_REQUEST_MUTATION = `
mutation PaseoGitLabUpdateMergeRequest(
  $projectPath: ID!, $iid: String!, $title: String, $description: String, $state: MergeRequestNewState
) {
  mergeRequestUpdate(input: { projectPath: $projectPath, iid: $iid, title: $title, description: $description, state: $state }) {
    ${MUTATION_RESULT}
  }
}`;

export const SET_DRAFT_MUTATION = `
mutation PaseoGitLabSetDraft($projectPath: ID!, $iid: String!, $draft: Boolean!) {
  mergeRequestSetDraft(input: { projectPath: $projectPath, iid: $iid, draft: $draft }) { ${MUTATION_RESULT} }
}`;

export const SET_MERGE_REQUEST_LABELS_MUTATION = `
mutation PaseoGitLabSetMergeRequestLabels($projectPath: ID!, $iid: String!, $labelIds: [LabelID!]!) {
  mergeRequestSetLabels(input: { projectPath: $projectPath, iid: $iid, labelIds: $labelIds, operationMode: REPLACE }) {
    ${MUTATION_RESULT}
  }
}`;

export const SET_PEOPLE_MUTATIONS = {
  issueAssignees: `
mutation PaseoGitLabIssueAssignees($projectPath: ID!, $iid: String!, $usernames: [String!]!) {
  issueSetAssignees(input: { projectPath: $projectPath, iid: $iid, assigneeUsernames: $usernames, operationMode: REPLACE }) {
    ${MUTATION_RESULT}
  }
}`,
  mrAssignees: `
mutation PaseoGitLabMergeRequestAssignees($projectPath: ID!, $iid: String!, $usernames: [String!]!) {
  mergeRequestSetAssignees(input: { projectPath: $projectPath, iid: $iid, assigneeUsernames: $usernames, operationMode: REPLACE }) {
    ${MUTATION_RESULT}
  }
}`,
  mrReviewers: `
mutation PaseoGitLabMergeRequestReviewers($projectPath: ID!, $iid: String!, $usernames: [String!]!) {
  mergeRequestSetReviewers(input: { projectPath: $projectPath, iid: $iid, reviewerUsernames: $usernames, operationMode: REPLACE }) {
    ${MUTATION_RESULT}
  }
}`,
} as const;

export const SEARCH_USERS_QUERY = `
query PaseoGitLabSearchUsers($path: ID!, $search: String!) {
  project(fullPath: $path) { autocompleteUsers(search: $search) { ${PERSON} } }
}`;

export const SEARCH_LABELS_QUERY = `
query PaseoGitLabSearchLabels($path: ID!, $search: String) {
  project(fullPath: $path) {
    labels(searchTerm: $search, includeAncestorGroups: true, first: 40) { nodes { id title color textColor } }
  }
}`;

export const TOGGLE_RESOLVE_MUTATION = `
mutation PaseoGitLabToggleResolve($id: DiscussionID!, $resolve: Boolean!) {
  discussionToggleResolve(input: { id: $id, resolve: $resolve }) {
    discussion { resolved }
    errors
  }
}`;

type Nodes<T> = { nodes: T[] } | null | undefined;

interface RawLabel {
  title: string;
  color: string;
  textColor: string;
}

interface RawRow {
  iid: string;
  title: string;
  state?: string | null;
  webUrl: string;
  reference: string;
  updatedAt: string;
  userNotesCount?: number | null;
  draft?: boolean | null;
  confidential?: boolean | null;
  detailedMergeStatus?: string | null;
  headPipeline?: { iid?: string; status: string } | null;
  labels?: Nodes<RawLabel>;
  author?: Person | null;
  assignees?: Nodes<Person>;
  reviewers?: Nodes<Person>;
}

interface RawTodo {
  id: string;
  action: string;
  body: string | null;
  createdAt: string;
  targetType: string;
  targetUrl: string | null;
  author: Person | null;
  target: { webUrl?: string | null; iid?: string; title?: string; reference?: string } | null;
}

export interface RawLists {
  currentUser: {
    authoredMergeRequests: Nodes<RawRow>;
    assignedMergeRequests: Nodes<RawRow>;
    reviewRequestedMergeRequests: Nodes<RawRow>;
    todos: Nodes<RawTodo>;
  } | null;
  assignedIssues: Nodes<RawRow>;
  authoredIssues: Nodes<RawRow>;
}

interface RawJob {
  id: string;
  name: string;
  status: string;
  duration: number | null;
  startedAt: string | null;
  allowFailure: boolean;
  manualJob: boolean | null;
  retryable: boolean;
  cancelable: boolean;
  playable: boolean;
  webPath: string | null;
  artifacts?: Nodes<{
    name: string;
    fileType: string;
    size: number | string | null;
    downloadPath: string | null;
  }>;
  downstreamPipeline: { iid: string; status: string; project: { fullPath: string } | null } | null;
}

export interface RawPipeline {
  project: {
    pipeline: {
      id: string;
      iid: string;
      status: string;
      ref: string | null;
      sha: string | null;
      duration: number | null;
      createdAt: string;
      finishedAt: string | null;
      path: string | null;
      retryable: boolean;
      cancelable: boolean;
      user: Person | null;
      detailedStatus: { label: string | null } | null;
      stages: Nodes<{ name: string; status: string; jobs: Nodes<RawJob> }>;
    } | null;
  } | null;
}

interface RawAward {
  name: string;
  emoji: string;
  user: { username: string } | null;
}

export function toReactions(connection: Nodes<RawAward>): Reaction[] {
  const byName = new Map<string, Reaction>();
  for (const award of nodes(connection)) {
    const reaction = byName.get(award.name) ?? { name: award.name, emoji: award.emoji, users: [] };
    if (award.user) {
      reaction.users.push(award.user.username);
    }
    byName.set(award.name, reaction);
  }
  return [...byName.values()];
}

interface RawNote {
  id: string;
  body?: string | null;
  bodyHtml: string | null;
  system: boolean;
  createdAt: string;
  author: Person | null;
  userPermissions?: { adminNote: boolean } | null;
  awardEmoji?: Nodes<RawAward>;
  suggestions?: Nodes<{ id: string; applied: boolean }>;
  position?: {
    filePath: string;
    newLine: number | null;
    oldLine: number | null;
    positionType: string;
  } | null;
}

interface RawDiscussion {
  id: string;
  resolvable: boolean;
  resolved: boolean;
  notes: Nodes<RawNote>;
}

export interface RawDetail {
  id: string;
  iid: string;
  title: string;
  state: string;
  webUrl: string;
  reference: string;
  createdAt: string;
  description?: string | null;
  descriptionHtml: string | null;
  userPermissions?: {
    canEdit: boolean;
    canComment: boolean;
    canApprove?: boolean;
    canMerge?: boolean;
    canPush?: boolean;
  } | null;
  approvedBy?: Nodes<{ username: string }>;
  mergeable?: boolean | null;
  conflicts?: boolean | null;
  autoMergeEnabled?: boolean | null;
  availableAutoMergeStrategies?: string[] | null;
  shouldBeRebased?: boolean | null;
  rebaseInProgress?: boolean | null;
  awardEmoji?: Nodes<RawAward>;
  diffRefs?: { baseSha: string; headSha: string; startSha: string } | null;
  draft?: boolean | null;
  sourceBranch?: string | null;
  sourceBranchExists?: boolean | null;
  sourceProject?: { fullPath: string } | null;
  targetBranch?: string | null;
  detailedMergeStatus?: string | null;
  approved?: boolean | null;
  headPipeline?: { iid?: string; status: string } | null;
  mergeCommitSha?: string | null;
  pipelines?: Nodes<RawPipelineSummary>;
  author: Person | null;
  assignees?: Nodes<Person>;
  reviewers?: Nodes<Person>;
  milestone?: { title: string } | null;
  labels?: Nodes<RawLabel & { id: string }>;
  discussions?: Nodes<RawDiscussion>;
}

export interface RawIssueDetail {
  project: { issue: RawDetail | null } | null;
}

export interface RawMergeRequestDetail {
  project: { mergeRequest: RawDetail | null } | null;
}

export interface RawPipelineSummary {
  id: string;
  iid: string;
  status: string;
  ref: string | null;
  createdAt: string;
  project: { fullPath: string } | null;
}

export interface RawMergePipeline {
  project: { pipelines: Nodes<RawPipelineSummary> } | null;
}

function nodes<T>(connection: Nodes<T>): T[] {
  return connection?.nodes ?? [];
}

export function projectPathOf(reference: string): string {
  const match = reference.match(/^(.*)[#!]\d+$/);
  return match?.[1] ?? reference;
}

function labels(connection: Nodes<RawLabel>): Label[] {
  return nodes(connection).map(({ title, color, textColor }) => ({ title, color, textColor }));
}

function toListItem(kind: ItemKind, row: RawRow, roles: ListItem["roles"]): ListItem {
  return {
    kind,
    projectPath: projectPathOf(row.reference),
    iid: row.iid,
    reference: row.reference,
    title: row.title,
    webUrl: row.webUrl,
    updatedAt: row.updatedAt,
    userNotesCount: row.userNotesCount ?? 0,
    labels: labels(row.labels),
    draft: row.draft ?? false,
    confidential: row.confidential ?? false,
    pipelineStatus: row.headPipeline?.status ?? null,
    mergeStatus: row.detailedMergeStatus ?? null,
    state: row.state ?? null,
    roles,
    author: row.author ?? null,
    assignees: nodes(row.assignees),
    reviewers: nodes(row.reviewers),
  };
}

function mine(kind: ItemKind, authored: RawRow[], assigned: RawRow[]): ListItem[] {
  const byReference = new Map<string, ListItem>();
  for (const [rows, role] of [
    [authored, "author"],
    [assigned, "assignee"],
  ] as const) {
    for (const row of rows) {
      const existing = byReference.get(row.reference);
      if (existing) {
        existing.roles.push(role);
      } else {
        byReference.set(row.reference, toListItem(kind, row, [role]));
      }
    }
  }
  return [...byReference.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function targetRef(todo: RawTodo): ItemRef | null {
  const kind = todo.targetType === "ISSUE" ? "issue" : todo.targetType === "MERGEREQUEST" ? "mr" : null;
  const reference = todo.target?.reference;
  const iid = todo.target?.iid;
  return kind && reference && iid ? { kind, projectPath: projectPathOf(reference), iid } : null;
}

function toTodo(todo: RawTodo): Todo {
  return {
    id: todo.id,
    action: todo.action,
    author: todo.author,
    createdAt: todo.createdAt,
    body: todo.body ?? "",
    title: todo.target?.title ?? todo.body ?? "",
    reference: todo.target?.reference ?? null,
    webUrl: todo.target?.webUrl ?? todo.targetUrl,
    target: targetRef(todo),
  };
}

export function toLists(raw: RawLists): Lists {
  return {
    todos: nodes(raw.currentUser?.todos).map(toTodo),
    issues: mine("issue", nodes(raw.authoredIssues), nodes(raw.assignedIssues)),
    mergeRequests: mine(
      "mr",
      nodes(raw.currentUser?.authoredMergeRequests),
      nodes(raw.currentUser?.assignedMergeRequests),
    ),
    reviewMergeRequests: nodes(raw.currentUser?.reviewRequestedMergeRequests).map((row) =>
      toListItem("mr", row, []),
    ),
  };
}

function toDiscussion(raw: RawDiscussion): Discussion {
  return {
    id: raw.id,
    resolvable: raw.resolvable,
    resolved: raw.resolved,
    notes: nodes(raw.notes).map((note) => ({
      id: note.id,
      author: note.author,
      createdAt: note.createdAt,
      body: note.body ?? "",
      bodyHtml: note.bodyHtml ?? "",
      system: note.system,
      canEdit: note.userPermissions?.adminNote ?? false,
      position:
        note.position && note.position.positionType === "text"
          ? { path: note.position.filePath, newLine: note.position.newLine, oldLine: note.position.oldLine }
          : null,
      reactions: toReactions(note.awardEmoji),
      suggestions: nodes(note.suggestions).map(({ id, applied }) => ({ id, applied })),
    })),
  };
}

function toPipelineSummary(raw: RawPipelineSummary, projectPath: string, merge: boolean): PipelineSummary {
  return {
    projectPath: raw.project?.fullPath ?? projectPath,
    iid: raw.iid,
    number: numericId(raw.id) ?? raw.iid,
    status: raw.status,
    ref: raw.ref ?? "",
    createdAt: raw.createdAt,
    merge,
  };
}

function toPipelineSummaries(
  raw: RawDetail,
  projectPath: string,
  mergePipeline: RawPipelineSummary | null,
): PipelineSummary[] {
  const mergeRequestPipelines = nodes(raw.pipelines)
    .filter((pipeline) => pipeline.id !== mergePipeline?.id)
    .map((pipeline) => toPipelineSummary(pipeline, projectPath, false))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return mergePipeline
    ? [toPipelineSummary(mergePipeline, projectPath, true), ...mergeRequestPipelines]
    : mergeRequestPipelines;
}

export function toDetail(
  kind: ItemKind,
  raw: RawDetail,
  viewer: string,
  mergePipeline: RawPipelineSummary | null = null,
): Detail {
  return {
    viewer,
    approvedBy: nodes(raw.approvedBy).map((user) => user.username),
    canApprove: raw.userPermissions?.canApprove ?? false,
    canMerge: raw.userPermissions?.canMerge ?? false,
    canPush: raw.userPermissions?.canPush ?? false,
    mergeable: raw.mergeable ?? false,
    hasConflicts: raw.conflicts ?? false,
    autoMergeEnabled: raw.autoMergeEnabled ?? false,
    autoMergeStrategies: raw.availableAutoMergeStrategies ?? [],
    shouldBeRebased: raw.shouldBeRebased ?? false,
    rebaseInProgress: raw.rebaseInProgress ?? false,
    reactions: toReactions(raw.awardEmoji),
    kind,
    id: raw.id,
    canEdit: raw.userPermissions?.canEdit ?? false,
    canComment: raw.userPermissions?.canComment ?? false,
    description: raw.description ?? "",
    diffRefs: raw.diffRefs ?? null,
    projectPath: projectPathOf(raw.reference),
    iid: raw.iid,
    reference: raw.reference,
    title: raw.title,
    state: raw.state,
    webUrl: raw.webUrl,
    createdAt: raw.createdAt,
    author: raw.author,
    descriptionHtml: raw.descriptionHtml ?? "",
    labels: nodes(raw.labels).map(({ id, title, color, textColor }) => ({ id, title, color, textColor })),
    assignees: nodes(raw.assignees),
    reviewers: nodes(raw.reviewers),
    milestone: raw.milestone?.title ?? null,
    draft: raw.draft ?? false,
    sourceBranch: raw.sourceBranch ?? null,
    sourceBranchExists: raw.sourceBranchExists ?? false,
    sourceProjectPath: raw.sourceProject?.fullPath ?? null,
    targetBranch: raw.targetBranch ?? null,
    pipelineStatus: raw.headPipeline?.status ?? null,
    pipelineIid: raw.headPipeline?.iid ?? null,
    pipelines: toPipelineSummaries(raw, projectPathOf(raw.reference), mergePipeline),
    mergeStatus: raw.detailedMergeStatus ?? null,
    approved: raw.approved ?? null,
    discussions: nodes(raw.discussions).map(toDiscussion),
  };
}

function toJob(job: RawJob, host: string): Job {
  const downstreamPath = job.downstreamPipeline?.project?.fullPath;
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    duration: job.duration,
    startedAt: job.startedAt,
    allowFailure: job.allowFailure,
    manual: job.manualJob ?? false,
    retryable: job.retryable,
    playable: job.playable,
    cancelable: job.cancelable,
    webUrl: job.webPath ? `${host}${job.webPath}` : host,
    artifacts: nodes(job.artifacts)
      .filter((artifact) => artifact.fileType !== "TRACE" && artifact.downloadPath)
      .map((artifact) => ({
        name: artifact.name,
        fileType: artifact.fileType,
        size: artifact.size == null ? null : Number(artifact.size),
        url: `${host}${artifact.downloadPath}`,
      })),
    downstream:
      job.downstreamPipeline && downstreamPath
        ? {
            projectPath: downstreamPath,
            iid: job.downstreamPipeline.iid,
            status: job.downstreamPipeline.status,
          }
        : null,
  };
}

export function toPipeline(
  projectPath: string,
  raw: NonNullable<NonNullable<RawPipeline["project"]>["pipeline"]>,
  host: string,
): Pipeline {
  return {
    projectPath,
    iid: raw.iid,
    id: raw.id,
    number: numericId(raw.id) ?? raw.iid,
    status: raw.status,
    statusLabel: raw.detailedStatus?.label ?? null,
    ref: raw.ref ?? "",
    sha: raw.sha ?? "",
    duration: raw.duration,
    createdAt: raw.createdAt,
    finishedAt: raw.finishedAt,
    user: raw.user,
    webUrl: raw.path ? `${host}${raw.path}` : host,
    retryable: raw.retryable,
    cancelable: raw.cancelable,
    stages: nodes(raw.stages).map((stage) => ({
      name: stage.name,
      status: stage.status,
      jobs: nodes(stage.jobs).map((job) => toJob(job, host)),
    })),
  };
}

export function numericId(globalId: string): string | null {
  const match = globalId.match(/\/(\d+)$/);
  return match?.[1] ?? null;
}

export const WORKSPACE_QUERY = `
query PaseoGitLabWorkspace($path: ID!, $branch: String!) {
  project(fullPath: $path) {
    repository { rootRef }
    mergeRequests(sourceBranches: [$branch], state: opened, first: 1) {
      nodes { ${MR_ROW} discussions(first: 100) { nodes { resolvable resolved } } }
    }
    merged: mergeRequests(sourceBranches: [$branch], state: merged, first: 1, sort: MERGED_AT_DESC) {
      nodes { ${MR_ROW} mergedAt }
    }
  }
}`;

export interface RawWorkspace {
  project: {
    repository: { rootRef: string | null } | null;
    mergeRequests: Nodes<RawRow & { discussions: Nodes<{ resolvable: boolean; resolved: boolean }> }>;
    merged?: Nodes<RawRow & { mergedAt: string | null }>;
  } | null;
}

export function toWorkspaceMergeRequest(
  raw: RawWorkspace,
  branch: string,
): {
  mergeRequest: ListItem | null;
  mergedAt: string | null;
  unresolvedThreads: number;
} {
  const row = nodes(raw.project?.mergeRequests)[0];
  if (row) {
    const unresolvedThreads = nodes(row.discussions).filter(
      (discussion) => discussion.resolvable && !discussion.resolved,
    ).length;
    return { mergeRequest: toListItem("mr", row, []), mergedAt: null, unresolvedThreads };
  }
  const merged = nodes(raw.project?.merged)[0];
  if (merged && branch !== raw.project?.repository?.rootRef) {
    return {
      mergeRequest: toListItem("mr", merged, []),
      mergedAt: merged.mergedAt ?? "",
      unresolvedThreads: 0,
    };
  }
  return { mergeRequest: null, mergedAt: null, unresolvedThreads: 0 };
}

export const GROUP_PROJECTS_QUERY = `
query PaseoGitLabGroupProjects($group: ID!, $search: String) {
  namespace(fullPath: $group) {
    projects(search: $search, first: 50) { nodes { fullPath name archived issuesEnabled } }
  }
}`;

export interface RawGroupProjects {
  namespace: {
    projects: Nodes<{ fullPath: string; name: string; archived: boolean; issuesEnabled: boolean | null }>;
  } | null;
}

export function parentGroup(projectPath: string): string | null {
  const slash = projectPath.lastIndexOf("/");
  return slash > 0 ? projectPath.slice(0, slash) : null;
}

export function toGroupProjects(raw: RawGroupProjects): { fullPath: string; name: string }[] {
  return nodes(raw.namespace?.projects)
    .filter((project) => !project.archived && project.issuesEnabled !== false)
    .map(({ fullPath, name }) => ({ fullPath, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const SEARCH_ITEMS_QUERY = `
query PaseoGitLabSearchItems($search: String!, $path: ID!) {
  issues(search: $search, state: opened, first: 5, sort: UPDATED_DESC) { nodes { iid reference(full: true) } }
  project(fullPath: $path) {
    mergeRequests(search: $search, state: opened, first: 5, sort: UPDATED_DESC) { nodes { iid reference(full: true) } }
  }
}`;

export interface RawSearchItems {
  issues: Nodes<{ iid: string; reference: string }>;
  project: { mergeRequests: Nodes<{ iid: string; reference: string }> } | null;
}

export function searchHits(raw: RawSearchItems): ItemRef[] {
  return [
    ...nodes(raw.project?.mergeRequests).map((row) => ({
      kind: "mr" as const,
      projectPath: projectPathOf(row.reference),
      iid: row.iid,
    })),
    ...nodes(raw.issues).map((row) => ({
      kind: "issue" as const,
      projectPath: projectPathOf(row.reference),
      iid: row.iid,
    })),
  ];
}

export type ParsedReference =
  { kind: "item"; ref: ItemRef } | { kind: "job"; projectPath: string; jobId: string } | null;

export function parseReference(query: string, host: string, defaultProject: string | null): ParsedReference {
  const text = query.trim();
  try {
    const url = new URL(text);
    if (url.origin !== host) {
      return null;
    }
    const match = url.pathname.match(/^\/(.+?)\/-\/(issues|merge_requests|jobs)\/(\d+)/);
    if (!match) {
      return null;
    }
    const [, projectPath, type, id] = match as unknown as [string, string, string, string];
    if (type === "jobs") {
      return { kind: "job", projectPath, jobId: `gid://gitlab/Ci::Build/${id}` };
    }
    return { kind: "item", ref: { kind: type === "issues" ? "issue" : "mr", projectPath, iid: id } };
  } catch {}
  const reference = text.match(/^([\w./-]+)?([#!])(\d+)$/);
  if (!reference) {
    return null;
  }
  const projectPath = reference[1] || defaultProject;
  if (!projectPath) {
    return null;
  }
  return {
    kind: "item",
    ref: { kind: reference[2] === "!" ? "mr" : "issue", projectPath, iid: reference[3]! },
  };
}

export const CREATE_ISSUE_MUTATION = `
mutation PaseoGitLabCreateIssue($projectPath: ID!, $title: String!, $description: String) {
  createIssue(input: { projectPath: $projectPath, title: $title, description: $description }) {
    issue { iid }
    errors
  }
}`;

export const CREATE_MERGE_REQUEST_MUTATION = `
mutation PaseoGitLabCreateMergeRequest(
  $projectPath: ID!, $title: String!, $description: String, $sourceBranch: String!, $targetBranch: String!
) {
  mergeRequestCreate(input: {
    projectPath: $projectPath, title: $title, description: $description, sourceBranch: $sourceBranch, targetBranch: $targetBranch
  }) {
    mergeRequest { iid }
    errors
  }
}`;

export const MERGE_MUTATION = `
mutation PaseoGitLabMerge($projectPath: ID!, $iid: String!, $sha: String!, $strategy: MergeStrategyEnum) {
  mergeRequestAccept(input: { projectPath: $projectPath, iid: $iid, sha: $sha, strategy: $strategy }) { ${MUTATION_RESULT} }
}`;

export const TOGGLE_REACTION_MUTATION = `
mutation PaseoGitLabToggleReaction($awardableId: AwardableID!, $name: String!) {
  awardEmojiToggle(input: { awardableId: $awardableId, name: $name }) { ${MUTATION_RESULT} }
}`;

export const REFERENCE_SEARCH_QUERY = {
  issue: `
query PaseoGitLabIssueRefs($path: ID!, $search: String, $iids: [String!]) {
  project(fullPath: $path) { issues(search: $search, iids: $iids, first: 8, sort: UPDATED_DESC) { nodes { iid title } } }
}`,
  mr: `
query PaseoGitLabMergeRequestRefs($path: ID!, $search: String, $iids: [String!]) {
  project(fullPath: $path) { mergeRequests(search: $search, iids: $iids, first: 8, sort: UPDATED_DESC) { nodes { iid title } } }
}`,
} as const;

export function referenceVariables(projectPath: string, term: string): Record<string, unknown> {
  const trimmed = term.trim();
  return /^\d+$/.test(trimmed)
    ? { path: projectPath, search: null, iids: [trimmed] }
    : { path: projectPath, search: trimmed || null, iids: null };
}

const ISSUE_REFERENCE = /(?<![\w./#-])((?:[\w.-]+\/)*[\w.-]*)#(\d+)(?!\d)/g;
const MAX_ISSUE_REFERENCES = 5;
const MAX_REFERENCE_SEGMENTS = 6;

export interface IssueCandidate {
  projectPath: string;
  iid: string;
}

export function issueReferences(text: string, projectPath: string): IssueCandidate[][] {
  const group = parentGroup(projectPath);
  const seen = new Set<string>();
  const references: IssueCandidate[][] = [];
  for (const [, path = "", iid = ""] of text.matchAll(ISSUE_REFERENCE)) {
    const segments = path.split("/").slice(-MAX_REFERENCE_SEGMENTS);
    const project = segments.at(-1) ?? "";
    const paths = project
      ? [
          ...new Set([
            ...segments.slice(0, -1).map((_, start) => segments.slice(start).join("/")),
            ...(group ? [`${group}/${project}`] : []),
          ]),
        ]
      : [projectPath];
    const key = `${paths.join(" ")}#${iid}`;
    if (paths.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    references.push(paths.map((candidate) => ({ projectPath: candidate, iid })));
    if (references.length === MAX_ISSUE_REFERENCES) {
      break;
    }
  }
  return references;
}

export function refersToIssue(text: string, projectPath: string, issue: IssueCandidate): boolean {
  const issuePath = issue.projectPath.toLowerCase();
  return issueReferences(text, projectPath).some((candidates) =>
    candidates.some(
      (candidate) => candidate.iid === issue.iid && candidate.projectPath.toLowerCase() === issuePath,
    ),
  );
}

export const ISSUE_BRANCHES_QUERY = `
query PaseoGitLabIssueBranches($path: ID!, $search: String!) {
  project(fullPath: $path) { repository { branchNames(searchPattern: $search, offset: 0, limit: 100) } }
}`;

export function issueLinksQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index);
  return `
query PaseoGitLabIssueLinks(${indexes.map((index) => `$path${index}: ID!, $iid${index}: String!`).join(", ")}) {
  ${indexes
    .map(
      (index) =>
        `issue${index}: project(fullPath: $path${index}) { fullPath issue(iid: $iid${index}) { iid title state webUrl reference(full: true) } }`,
    )
    .join("\n  ")}
}`;
}

export function issueLinksVariables(candidates: IssueCandidate[]): Record<string, string> {
  return Object.fromEntries(
    candidates.flatMap((candidate, index) => [
      [`path${index}`, candidate.projectPath],
      [`iid${index}`, candidate.iid],
    ]),
  );
}

export type RawIssueLinks = Record<
  string,
  {
    fullPath: string;
    issue: { iid: string; title: string; state: string; webUrl: string; reference: string } | null;
  } | null
>;

export function toIssueLinks(references: IssueCandidate[][], raw: RawIssueLinks): IssueLink[] {
  let offset = 0;
  return references.flatMap((candidates) => {
    const start = offset;
    offset += candidates.length;
    const project = candidates
      .map((_, index) => raw[`issue${start + index}`])
      .find((candidate) => candidate?.issue);
    return project?.issue
      ? [
          {
            kind: "issue" as const,
            projectPath: project.fullPath,
            iid: project.issue.iid,
            reference: project.issue.reference,
            title: project.issue.title,
            state: project.issue.state,
            webUrl: project.issue.webUrl,
          },
        ]
      : [];
  });
}

export interface RawRestMergeRequest {
  iid: number;
  title: string;
  state: string;
  draft?: boolean | null;
  references: { full: string };
  head_pipeline?: { status: string } | null;
  assignees?: { username: string; name: string; avatar_url?: string | null }[] | null;
}

export function toRelatedMergeRequests(
  related: RawRestMergeRequest[],
  closing: RawRestMergeRequest[],
): RelatedMergeRequest[] {
  const closes = new Set(closing.map((mergeRequest) => mergeRequest.references.full));
  const byReference = new Map<string, RelatedMergeRequest>();
  for (const mergeRequest of [...closing, ...related]) {
    const reference = mergeRequest.references.full;
    if (byReference.has(reference)) {
      continue;
    }
    byReference.set(reference, {
      kind: "mr",
      projectPath: projectPathOf(reference),
      iid: String(mergeRequest.iid),
      reference,
      title: mergeRequest.title,
      state: mergeRequest.state,
      draft: mergeRequest.draft ?? false,
      pipelineStatus: mergeRequest.head_pipeline?.status.toUpperCase() ?? null,
      closesIssue: closes.has(reference),
      assignees: (mergeRequest.assignees ?? []).map((person) => ({
        username: person.username,
        name: person.name,
        avatarUrl: person.avatar_url ?? null,
      })),
    });
  }
  return [...byReference.values()];
}

const SEARCH_STATE = { opened: "opened", closed: "closed", merged: "merged", all: "all" } as const;

export function searchQuery(kind: ItemKind): string {
  return kind === "issue"
    ? `
query PaseoGitLabSearchIssues(
  $path: ID!, $search: String, $state: IssuableState, $label: [String], $author: String, $assignee: [String!]
) {
  project(fullPath: $path) {
    issues(search: $search, state: $state, labelName: $label, authorUsername: $author, assigneeUsernames: $assignee,
      first: 50, sort: UPDATED_DESC) { nodes { ${ISSUE_ROW} } }
  }
}`
    : `
query PaseoGitLabSearchMergeRequests(
  $path: ID!, $search: String, $state: MergeRequestState, $label: [String], $author: String, $assignee: String
) {
  project(fullPath: $path) {
    mergeRequests(search: $search, state: $state, labelName: $label, authorUsername: $author, assigneeUsername: $assignee,
      first: 50, sort: UPDATED_DESC) { nodes { ${MR_ROW} } }
  }
}`;
}

export function searchVariables(query: {
  kind: ItemKind;
  projectPath: string;
  search: string;
  state: keyof typeof SEARCH_STATE;
  label: string;
  author: string;
  assignee: string;
}): Record<string, unknown> {
  const trim = (value: string) => value.trim().replace(/^@/, "") || null;
  const assignee = trim(query.assignee);
  return {
    path: query.projectPath,
    search: query.search.trim() || null,
    state:
      query.state === "all"
        ? null
        : query.kind === "issue" && query.state === "merged"
          ? "closed"
          : query.state,
    label: query.label.trim()
      ? query.label
          .split(",")
          .map((label) => label.trim())
          .filter(Boolean)
      : null,
    author: trim(query.author),
    assignee: assignee ? (query.kind === "issue" ? [assignee] : assignee) : null,
  };
}

export interface RawSearchResult {
  project: { issues?: Nodes<RawRow>; mergeRequests?: Nodes<RawRow> } | null;
}

export function toSearchResults(kind: ItemKind, raw: RawSearchResult): ListItem[] {
  const rows = kind === "issue" ? nodes(raw.project?.issues) : nodes(raw.project?.mergeRequests);
  return rows.map((row) => toListItem(kind, row, []));
}

export const RUN_PIPELINE_MUTATION = `
mutation PaseoGitLabRunPipeline($projectPath: ID!, $ref: String!, $mergeRequestIid: String) {
  pipelineCreate(input: { projectPath: $projectPath, ref: $ref, mergeRequestIid: $mergeRequestIid }) {
    pipeline { iid }
    errors
  }
}`;

export const BOARDS_QUERY = `
query PaseoGitLabBoards($path: ID!) {
  project(fullPath: $path) { boards(first: 50) { nodes { id name webUrl } } }
}`;

export const BOARD_COLUMNS_QUERY = `
query PaseoGitLabBoardColumns($path: ID!, $id: BoardID!) {
  project(fullPath: $path) {
    board(id: $id) {
      lists(first: 50) { nodes { id title listType collapsed issuesCount label { id title color textColor } } }
    }
  }
}`;

export const BOARD_CARDS_QUERY = `
query PaseoGitLabBoardCards($id: ListID!, $first: Int!, $after: String, $filters: BoardIssueInput) {
  boardList(id: $id) {
    label { title }
    issues(first: $first, after: $after, filters: $filters) {
      count
      pageInfo { hasNextPage endCursor }
      nodes {
        id iid title reference(full: true) webUrl dueDate confidential userNotesCount
        milestone { title }
        ${LABELS}
        assignees { nodes { ${PERSON} } }
      }
    }
  }
}`;

export const MOVE_BOARD_CARD_MUTATION = `
mutation PaseoGitLabIssueMoveList(
  $projectPath: ID!, $iid: String!, $boardId: BoardID!, $fromListId: ID, $toListId: ID, $moveBeforeId: ID, $moveAfterId: ID
) {
  issueMoveList(input: {
    projectPath: $projectPath, iid: $iid, boardId: $boardId, fromListId: $fromListId, toListId: $toListId,
    moveBeforeId: $moveBeforeId, moveAfterId: $moveAfterId
  }) { ${MUTATION_RESULT} }
}`;

export const CREATE_BOARD_MUTATION = `
mutation PaseoGitLabCreateBoard($projectPath: ID!, $name: String!) {
  createBoard(input: { projectPath: $projectPath, name: $name }) { board { id name webUrl } errors }
}`;

export const UPDATE_BOARD_MUTATION = `
mutation PaseoGitLabUpdateBoard($id: BoardID!, $name: String!) {
  updateBoard(input: { id: $id, name: $name }) { ${MUTATION_RESULT} }
}`;

export const DESTROY_BOARD_MUTATION = `
mutation PaseoGitLabDestroyBoard($id: BoardID!) { destroyBoard(input: { id: $id }) { ${MUTATION_RESULT} } }`;

export const CREATE_BOARD_LIST_MUTATION = `
mutation PaseoGitLabBoardListCreate($boardId: BoardID!, $labelId: LabelID!) {
  boardListCreate(input: { boardId: $boardId, labelId: $labelId }) { ${MUTATION_RESULT} }
}`;

export const DESTROY_BOARD_LIST_MUTATION = `
mutation PaseoGitLabDestroyBoardList($listId: ListID!) { destroyBoardList(input: { listId: $listId }) { ${MUTATION_RESULT} } }`;

export const CREATE_BOARD_ISSUE_MUTATION = `
mutation PaseoGitLabCreateBoardIssue($projectPath: ID!, $title: String!, $labelIds: [LabelID!]) {
  createIssue(input: { projectPath: $projectPath, title: $title, labelIds: $labelIds }) { issue { iid } errors }
}`;

export const MILESTONES_QUERY = `
query PaseoGitLabMilestones($path: ID!) {
  project(fullPath: $path) {
    milestones(state: active, first: 100, includeAncestors: true, sort: DUE_DATE_ASC) { nodes { id title dueDate } }
  }
}`;

export interface RawBoards {
  project: { boards: Nodes<{ id: string; name: string; webUrl: string }> } | null;
}

export interface RawBoardColumns {
  project: {
    board: {
      lists: Nodes<{
        id: string;
        title: string;
        listType: string;
        collapsed: boolean | null;
        issuesCount: number | null;
        label: (RawLabel & { id: string }) | null;
      }>;
    } | null;
  } | null;
}

export interface RawBoardCards {
  boardList: {
    label: { title: string } | null;
    issues: {
      count: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: {
        id: string;
        iid: string;
        title: string;
        reference: string;
        webUrl: string;
        dueDate: string | null;
        confidential: boolean | null;
        userNotesCount: number | null;
        milestone: { title: string } | null;
        labels?: Nodes<RawLabel>;
        assignees?: Nodes<Person>;
      }[];
    } | null;
  } | null;
}

export function toBoardColumns(raw: RawBoardColumns): BoardColumn[] {
  return nodes(raw.project?.board?.lists).map((list) => ({
    id: list.id,
    title: list.title,
    listType: list.listType,
    collapsed: list.collapsed ?? false,
    issuesCount: list.issuesCount ?? 0,
    label: list.label ?? null,
  }));
}

export function toBoardCards(raw: RawBoardCards): {
  cards: BoardCard[];
  count: number;
  endCursor: string | null;
  hasNextPage: boolean;
} {
  const listLabel = raw.boardList?.label?.title ?? null;
  const issues = raw.boardList?.issues;
  return {
    cards: (issues?.nodes ?? []).map((issue) => ({
      id: issue.id,
      kind: "issue" as const,
      projectPath: projectPathOf(issue.reference),
      iid: issue.iid,
      reference: issue.reference,
      title: issue.title,
      webUrl: issue.webUrl,
      labels: nodes(issue.labels).filter((label) => label.title !== listLabel),
      assignees: nodes(issue.assignees),
      milestone: issue.milestone?.title ?? null,
      dueDate: issue.dueDate ?? null,
      confidential: issue.confidential ?? false,
      userNotesCount: issue.userNotesCount ?? 0,
    })),
    count: issues?.count ?? 0,
    endCursor: issues?.pageInfo.endCursor ?? null,
    hasNextPage: issues?.pageInfo.hasNextPage ?? false,
  };
}

export function boardFilterVariables(filters: BoardFilters): Record<string, unknown> | null {
  const input: Record<string, unknown> = {};
  if (filters.search.trim()) {
    input.search = filters.search.trim();
  }
  if (filters.labels.length > 0) {
    input.labelName = filters.labels;
  }
  if (filters.assignee === "@none") {
    input.assigneeWildcardId = "NONE";
  } else if (filters.assignee === "@any") {
    input.assigneeWildcardId = "ANY";
  } else if (filters.assignee) {
    input.assigneeUsername = [filters.assignee];
  }
  if (filters.author) {
    input.authorUsername = filters.author;
  }
  const wildcard: Record<string, string> = {
    "@none": "NONE",
    "@any": "ANY",
    "@started": "STARTED",
    "@upcoming": "UPCOMING",
  };
  if (filters.milestone && wildcard[filters.milestone]) {
    input.milestoneWildcardId = wildcard[filters.milestone];
  } else if (filters.milestone) {
    input.milestoneTitle = filters.milestone;
  }
  return Object.keys(input).length > 0 ? input : null;
}
