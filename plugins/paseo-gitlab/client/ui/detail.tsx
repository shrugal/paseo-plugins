import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useWorkspace } from "@getpaseo/plugin/client";
import { useRpc } from "../account";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";
import { openDiff, openItem } from "../plugin-client";
import { ProjectContext, useProjectPath, usePasteUpload, useSuggestions } from "./composer-tools";
import { Pressable, Text, View } from "react-native";
import {
  addDraftRpc,
  addNoteRpc,
  applySuggestionRpc,
  checkoutBranchRpc,
  deleteNoteRpc,
  detailRpc,
  issueBranchesRpc,
  issueLinksRpc,
  issueMergeRequestsRpc,
  markdownPreviewRpc,
  resolveRpc,
  runPipelineRpc,
  setLabelsRpc,
  setPeopleRpc,
  toggleReactionRpc,
  updateItemRpc,
  updateNoteRpc,
  workspaceRpc,
  type Detail,
  type Discussion,
  type ItemRef,
  type Note,
  type Person,
  type PipelineRef,
  type PipelineSummary,
} from "../../shared/contract";
import { HtmlBody } from "../html/html-body";
import { htmlToText } from "../html/sanitize";
import {
  Avatar,
  Badge,
  Button,
  Centered,
  ConfirmButton,
  errorText,
  IconButton,
  Labels,
  PersonChip,
  PipelineDot,
} from "./common";
import {
  fittingCount,
  humanize,
  mergeStatusLabel,
  relativeReference,
  shortReference,
  timeAgo,
} from "./format";
import { SendToAgentButton } from "./agent";
import { LabelPicker, PeoplePicker } from "./picker";
import { draftsKey, MergePanel, Reactions, ReviewBar } from "./review";
import { CreateBranchDialog } from "./branch-dialog";
import {
  DETAIL_REFRESH_MS,
  detailKey,
  issueBranchesKey,
  issueLinksKey,
  issueMergeRequestsKey,
  LISTS_KEY,
} from "./queries";
import { workspaceKey } from "./workspace-card";
import { FONT, type Styles } from "./styles";

export type Ui = {
  theme: PluginTheme;
  styles: Styles;
  host: string;
  workspaceId: string;
  paseoHostId?: string;
};

export interface NoteActions {
  reply: (discussionId: string, body: string) => Promise<unknown>;
  resolve: (discussionId: string, resolve: boolean) => Promise<unknown>;
  edit: (noteId: string, body: string) => Promise<unknown>;
  remove: (noteId: string) => Promise<unknown>;
  react: (awardableId: string, name: string) => Promise<unknown>;
  viewer: string;
  applySuggestion?: (suggestionId: string) => Promise<unknown>;
  draftReply?: (discussionId: string, body: string) => Promise<unknown>;
}

export interface ComposerAction {
  label: string;
  onSend: (body: string) => Promise<unknown>;
}

function PeopleChips({ people, ui }: { people: Person[]; ui: Ui }) {
  if (people.length === 0) {
    return <Text style={ui.styles.metaValue}>None</Text>;
  }
  return (
    <View style={ui.styles.chips}>
      {people.map((person) => (
        <PersonChip key={person.username} person={person} styles={ui.styles} />
      ))}
    </View>
  );
}

function Link({
  label,
  onPress,
  ui,
  danger,
}: {
  label: string;
  onPress: () => void;
  ui: Ui;
  danger?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6}>
      <Text
        style={[ui.styles.small, { color: danger ? ui.theme.colors.statusDanger : ui.theme.colors.accent }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Composer({
  placeholder,
  sendLabel,
  onSend,
  others = [],
  templates = [],
  onCancel,
  initialValue = "",
  autoFocus,
  ui,
}: {
  placeholder: string;
  sendLabel: string;
  onSend: (body: string) => Promise<unknown>;
  others?: ComposerAction[];
  templates?: { label: string; text: string }[];
  onCancel?: () => void;
  initialValue?: string;
  autoFocus?: boolean;
  ui: Ui;
}) {
  const [body, setBody] = useState(initialValue);
  const [sending, setSending] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const projectPath = useProjectPath();
  const toast = useToast();
  const { suggestions, start } = useSuggestions(body, projectPath);
  const uploading = usePasteUpload(
    element,
    projectPath,
    (markdown) => setBody((current) => (current ? `${current}\n${markdown}\n` : `${markdown}\n`)),
    (message) => toast.error(message),
  );
  const renderPreview = useRpc(markdownPreviewRpc);
  const preview = useQuery({
    queryKey: ["gitlab", "preview", projectPath, body],
    queryFn: () => renderPreview({ projectPath: projectPath ?? "", text: body }),
    enabled: previewing && Boolean(projectPath) && Boolean(body.trim()),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const send = async (which: string) => {
    const text = body.trim();
    const action = which === "primary" ? onSend : others.find((other) => other.label === which)?.onSend;
    if (!text || sending || !action) {
      return;
    }
    setSending(which);
    try {
      await action(text);
      setBody("");
    } catch {
      // useWrite has already shown the error as a toast; the text stays so it can be sent again.
    } finally {
      setSending(null);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      {previewing ? (
        <View style={[ui.styles.input, { minHeight: 64 }]}>
          {preview.isPending && body.trim() ? (
            <Text style={ui.styles.muted}>Rendering…</Text>
          ) : preview.data?.html ? (
            <HtmlBody html={preview.data.html} host={ui.host} theme={ui.theme} />
          ) : (
            <Text style={ui.styles.muted}>Nothing to preview.</Text>
          )}
        </View>
      ) : null}
      <TextInput
        ref={(node) => setElement(node as unknown as HTMLElement | null)}
        value={body}
        onChangeText={setBody}
        placeholder={placeholder}
        placeholderTextColor={ui.theme.colors.foregroundMuted}
        multiline
        autoFocus={autoFocus}
        editable={sending === null}
        style={[ui.styles.input, previewing ? { display: "none" } : null]}
        onKeyPress={(event) => {
          const native = event.nativeEvent as { key: string; metaKey?: boolean; ctrlKey?: boolean };
          if (native.key === "Enter" && (native.metaKey || native.ctrlKey)) {
            void send("primary");
          }
        }}
      />
      {!previewing && suggestions.length > 0 && start !== null ? (
        <View style={ui.styles.card}>
          {suggestions.map((suggestion) => (
            <Pressable
              key={suggestion.key}
              accessibilityRole="button"
              onPress={() => setBody((current) => `${current.slice(0, start)}${suggestion.insert}`)}
              style={({ pressed }) => [
                ui.styles.listRow,
                ui.styles.row,
                pressed ? ui.styles.listRowPressed : null,
              ]}
            >
              <Text style={ui.styles.text}>{suggestion.label}</Text>
              <Text style={[ui.styles.small, { flex: 1 }]} numberOfLines={1}>
                {suggestion.detail}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {uploading ? <Text style={ui.styles.small}>Uploading the pasted image…</Text> : null}
      <View style={[ui.styles.row, { flexWrap: "wrap" }]}>
        {projectPath ? (
          <Button
            label={previewing ? "Write" : "Preview"}
            onPress={() => setPreviewing((value) => !value)}
            styles={ui.styles}
            theme={ui.theme}
          />
        ) : null}
        <View style={ui.styles.spacer} />
        {onCancel ? <Button label="Cancel" onPress={onCancel} styles={ui.styles} theme={ui.theme} /> : null}
        {templates.map((template) => (
          <Button
            key={template.label}
            label={template.label}
            disabled={sending !== null}
            onPress={() => setBody((current) => (current ? `${current}\n${template.text}` : template.text))}
            styles={ui.styles}
            theme={ui.theme}
          />
        ))}
        {others.map((other) => (
          <Button
            key={other.label}
            label={other.label}
            busy={sending === other.label}
            disabled={!body.trim() || (sending !== null && sending !== other.label)}
            onPress={() => void send(other.label)}
            styles={ui.styles}
            theme={ui.theme}
          />
        ))}
        <Button
          label={sendLabel}
          primary
          busy={sending === "primary"}
          disabled={!body.trim() || (sending !== null && sending !== "primary")}
          onPress={() => void send("primary")}
          styles={ui.styles}
          theme={ui.theme}
        />
      </View>
    </View>
  );
}

export function NoteView({ note, actions, ui }: { note: Note; actions: NoteActions; ui: Ui }) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return (
    <View style={ui.styles.note}>
      <View style={ui.styles.noteHeader}>
        <Avatar person={note.author} styles={ui.styles} />
        <Text style={ui.styles.noteAuthor} numberOfLines={1}>
          {note.author?.name ?? "Ghost user"}
        </Text>
        <Text style={[ui.styles.small, { flexShrink: 1 }]} numberOfLines={1}>
          @{note.author?.username ?? "ghost"} · {timeAgo(note.createdAt)}
        </Text>
        <View style={ui.styles.spacer} />
        {note.canEdit && !editing && !confirmingDelete ? (
          <>
            <Link label="Edit" onPress={() => setEditing(true)} ui={ui} />
            <Link label="Delete" onPress={() => setConfirmingDelete(true)} ui={ui} danger />
          </>
        ) : null}
        {confirmingDelete ? (
          <>
            <Text style={ui.styles.small}>Delete this comment?</Text>
            <Link label="No" onPress={() => setConfirmingDelete(false)} ui={ui} />
            <Link
              label={deleting ? "Deleting…" : "Yes, delete"}
              danger
              onPress={() => {
                setDeleting(true);
                void actions
                  .remove(note.id)
                  .catch(() => {})
                  .finally(() => {
                    setDeleting(false);
                    setConfirmingDelete(false);
                  });
              }}
              ui={ui}
            />
          </>
        ) : null}
      </View>
      {editing ? (
        <Composer
          placeholder="Edit the comment…"
          sendLabel="Save"
          initialValue={note.body}
          autoFocus
          onSend={async (body) => {
            await actions.edit(note.id, body);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
          ui={ui}
        />
      ) : (
        <HtmlBody html={note.bodyHtml} host={ui.host} theme={ui.theme} />
      )}
      {!editing && note.suggestions.length > 0 ? (
        <View style={[ui.styles.row, { flexWrap: "wrap" }]}>
          {note.suggestions.map((suggestion, index) =>
            suggestion.applied ? (
              <Badge
                key={suggestion.id}
                label="Suggestion applied"
                styles={ui.styles}
                color={ui.theme.colors.statusSuccess}
              />
            ) : actions.applySuggestion ? (
              <ApplySuggestion
                key={suggestion.id}
                label={note.suggestions.length > 1 ? `Apply suggestion ${index + 1}` : "Apply suggestion"}
                onApply={() => actions.applySuggestion!(suggestion.id)}
                ui={ui}
              />
            ) : null,
          )}
        </View>
      ) : null}
      {!editing && !note.system ? (
        <Reactions
          reactions={note.reactions}
          viewer={actions.viewer}
          onToggle={(name) => actions.react(note.id, name)}
          ui={ui}
        />
      ) : null}
    </View>
  );
}

function ApplySuggestion({ label, onApply, ui }: { label: string; onApply: () => Promise<unknown>; ui: Ui }) {
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmButton
      label={label}
      title="Apply this suggestion?"
      message="GitLab commits the suggested change to the source branch in your name."
      confirmLabel="Apply and commit"
      busy={busy}
      onConfirm={() => {
        setBusy(true);
        void onApply()
          .catch(() => {})
          .finally(() => setBusy(false));
      }}
      styles={ui.styles}
      theme={ui.theme}
    />
  );
}

function positionLabel(discussion: Discussion): { path: string; label: string } | null {
  const position = discussion.notes[0]?.position;
  if (!position) {
    return null;
  }
  const line = position.newLine ?? position.oldLine;
  return { path: position.path, label: `${position.path}${line != null ? `:${line}` : ""}` };
}

export function Thread({
  discussion,
  actions,
  onOpenCode,
  ui,
}: {
  discussion: Discussion;
  actions: NoteActions;
  onOpenCode?: (path: string) => void;
  ui: Ui;
}) {
  const [replying, setReplying] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [first, ...replies] = discussion.notes;
  const [expanded, setExpanded] = useState(!discussion.resolved);
  if (!first) {
    return null;
  }
  const code = positionLabel(discussion);
  return (
    <View style={ui.styles.card}>
      <View style={ui.styles.cardBody}>
        {code || discussion.resolvable ? (
          <View style={ui.styles.row}>
            {code ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Open ${code.label} in the changes`}
                onPress={() => onOpenCode?.(code.path)}
                disabled={!onOpenCode}
                style={{ flexShrink: 1 }}
              >
                <Text style={[ui.styles.small, { color: ui.theme.colors.accent }]} numberOfLines={1}>
                  📄 {code.label}
                </Text>
              </Pressable>
            ) : null}
            <View style={ui.styles.spacer} />
            {discussion.resolvable ? (
              <>
                {discussion.resolved ? (
                  <Badge label="Resolved" styles={ui.styles} color={ui.theme.colors.statusSuccess} />
                ) : (
                  <Badge label="Unresolved" styles={ui.styles} color={ui.theme.colors.statusWarning} />
                )}
                <Button
                  label={discussion.resolved ? "Unresolve" : "Resolve"}
                  busy={resolving}
                  onPress={() => {
                    setResolving(true);
                    void actions
                      .resolve(discussion.id, !discussion.resolved)
                      .catch(() => {})
                      .finally(() => setResolving(false));
                  }}
                  styles={ui.styles}
                  theme={ui.theme}
                />
              </>
            ) : null}
          </View>
        ) : null}
        <NoteView note={first} actions={actions} ui={ui} />
        {replies.length > 0 && !expanded ? (
          <Link
            label={`Show ${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
            onPress={() => setExpanded(true)}
            ui={ui}
          />
        ) : null}
        {replies.length > 0 && expanded ? (
          <View style={ui.styles.replies}>
            {replies.map((note) => (
              <NoteView key={note.id} note={note} actions={actions} ui={ui} />
            ))}
          </View>
        ) : null}
        {replying ? (
          <Composer
            placeholder="Reply…"
            sendLabel="Reply"
            autoFocus
            onSend={async (body) => {
              await actions.reply(discussion.id, body);
              setReplying(false);
              setExpanded(true);
            }}
            others={
              actions.draftReply
                ? [
                    {
                      label: "Add to review",
                      onSend: async (body) => {
                        await actions.draftReply!(discussion.id, body);
                        setReplying(false);
                      },
                    },
                  ]
                : []
            }
            onCancel={() => setReplying(false)}
            ui={ui}
          />
        ) : (
          <Link label="Reply" onPress={() => setReplying(true)} ui={ui} />
        )}
      </View>
    </View>
  );
}

const PIPELINE_GAP = 12;

function PipelineChip({ pipeline, ui }: { pipeline: PipelineSummary; ui: Ui }) {
  return (
    <View style={[ui.styles.row, { gap: 6 }]}>
      <PipelineDot status={pipeline.status} theme={ui.theme} styles={ui.styles} />
      <Text style={{ color: ui.theme.colors.accent, fontSize: FONT.sm }}>
        #{pipeline.number} {humanize(pipeline.status).toLowerCase()}
      </Text>
      {pipeline.merge ? <Badge label={pipeline.ref} styles={ui.styles} /> : null}
    </View>
  );
}

function PipelinesRow({
  pipelines,
  onOpen,
  ui,
}: {
  pipelines: PipelineSummary[];
  onOpen: (ref: PipelineRef) => void;
  ui: Ui;
}) {
  const [available, setAvailable] = useState(0);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const shown = Math.max(
    1,
    fittingCount(
      pipelines.map((pipeline) => widths[pipeline.number]),
      available,
      PIPELINE_GAP,
    ),
  );
  return (
    <View style={[ui.styles.metaRow, { alignItems: "center" }]}>
      <Text style={ui.styles.metaLabel}>{pipelines.length > 1 ? "Pipelines" : "Pipeline"}</Text>
      <View
        style={{ flex: 1, overflow: "hidden" }}
        onLayout={(event) => setAvailable(event.nativeEvent.layout.width)}
      >
        <View style={{ flexDirection: "row", gap: PIPELINE_GAP }}>
          {pipelines.slice(0, shown).map((pipeline) => (
            <Pressable
              key={pipeline.number}
              accessibilityRole="button"
              accessibilityLabel={`Open pipeline ${pipeline.number}`}
              onPress={() => onOpen({ projectPath: pipeline.projectPath, iid: pipeline.iid })}
              style={({ pressed }) => [{ flexShrink: 0 }, pressed ? ui.styles.listRowPressed : null]}
            >
              <PipelineChip pipeline={pipeline} ui={ui} />
            </Pressable>
          ))}
        </View>
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ position: "absolute", top: 0, left: 0, flexDirection: "row", opacity: 0 }}
        >
          {pipelines.map((pipeline) => (
            <View
              key={pipeline.number}
              style={{ flexShrink: 0 }}
              onLayout={(event) => {
                const width = event.nativeEvent.layout.width;
                setWidths((current) =>
                  current[pipeline.number] === width ? current : { ...current, [pipeline.number]: width },
                );
              }}
            >
              <PipelineChip pipeline={pipeline} ui={ui} />
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const ISSUE_REFERENCE_HINT = /#\d/;
const ISSUE_LINKS_STALE_MS = 5 * 60_000;

function IssueLinksRow({ detail, onOpen, ui }: { detail: Detail; onOpen: (ref: ItemRef) => void; ui: Ui }) {
  const readIssueLinks = useRpc(issueLinksRpc);
  const query = useQuery({
    queryKey: issueLinksKey(detail.projectPath, detail.title),
    queryFn: () => readIssueLinks({ projectPath: detail.projectPath, text: detail.title }),
    enabled: ISSUE_REFERENCE_HINT.test(detail.title),
    staleTime: ISSUE_LINKS_STALE_MS,
  });
  const links = query.data ?? [];
  if (links.length === 0) {
    return null;
  }
  return (
    <View style={[ui.styles.metaRow, { alignItems: "center" }]}>
      <Text style={ui.styles.metaLabel}>{links.length > 1 ? "Issues" : "Issue"}</Text>
      <View style={{ flex: 1, gap: 4 }}>
        {links.map((link) => (
          <Pressable
            key={link.reference}
            accessibilityRole="button"
            accessibilityLabel={`Open ${link.reference}`}
            onPress={() => onOpen({ kind: "issue", projectPath: link.projectPath, iid: link.iid })}
            style={({ pressed }) => [ui.styles.row, pressed ? ui.styles.listRowPressed : null]}
          >
            <Text
              style={[ui.styles.metaValue, { color: ui.theme.colors.accent, flexShrink: 1 }]}
              numberOfLines={1}
            >
              {`${shortReference(link.reference)} ${link.title}`}
            </Text>
            {link.state === "closed" ? <Badge label="closed" styles={ui.styles} /> : null}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function useCheckout(ui: Ui) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const readWorkspace = useRpc(workspaceRpc);
  const checkoutBranch = useRpc(checkoutBranchRpc);
  const directory = useWorkspace(ui.workspaceId, (workspace) => workspace.directory);
  const [switching, setSwitching] = useState<string | null>(null);
  const workspace = useQuery({
    queryKey: workspaceKey(directory ?? ""),
    queryFn: () => readWorkspace({ directory: directory ?? "" }),
    enabled: Boolean(directory),
  });
  const checkOut = (name: string) => {
    if (!directory) {
      return;
    }
    setSwitching(name);
    checkoutBranch({ directory, branch: name })
      .then(async () => {
        toast.show(`Checked out ${name}`, { variant: "success" });
        await queryClient.invalidateQueries({ queryKey: workspaceKey(directory) });
      })
      .catch((error: unknown) => toast.error(errorText(error)))
      .finally(() => setSwitching(null));
  };
  return {
    pending: Boolean(directory) && workspace.isPending,
    current: workspace.data?.checkout ?? null,
    switching,
    checkOut,
  };
}

function CheckoutButton({
  name,
  checkout,
  ui,
}: {
  name: string;
  checkout: ReturnType<typeof useCheckout>;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  return checkout.current?.branch === name ? (
    <View style={styles.iconButton} role="img" aria-label={`${name} is checked out`}>
      <Icon name="Check" size={15} color={theme.colors.accent} />
    </View>
  ) : (
    <IconButton
      icon="ArrowRightLeft"
      label={`Check out ${name}`}
      onPress={() => checkout.checkOut(name)}
      disabled={checkout.switching !== null}
      theme={theme}
      styles={styles}
    />
  );
}

function MergeRequestBranchRow({ detail, ui }: { detail: Detail; ui: Ui }) {
  const checkout = useCheckout(ui);
  const { sourceBranch, targetBranch } = detail;
  if (!sourceBranch || !targetBranch) {
    return null;
  }
  const current = checkout.current?.projectPath === detail.sourceProjectPath ? checkout.current : null;
  return (
    <EditableRow label="Branches" ui={ui}>
      <View style={ui.styles.row}>
        <Text style={ui.styles.metaValue}>{`${sourceBranch} → ${targetBranch}`}</Text>
        {current && (current.branch === sourceBranch || detail.sourceBranchExists) ? (
          <CheckoutButton name={sourceBranch} checkout={checkout} ui={ui} />
        ) : null}
      </View>
    </EditableRow>
  );
}

function IssueBranchRow({ detail, ui }: { detail: Detail; ui: Ui }) {
  const { styles, theme } = ui;
  const toast = useToast();
  const queryClient = useQueryClient();
  const readIssueBranches = useRpc(issueBranchesRpc);
  const [creating, setCreating] = useState(false);
  const checkout = useCheckout(ui);
  const projectPath = checkout.current?.projectPath ?? detail.projectPath;
  const key = issueBranchesKey(projectPath, detail.projectPath, detail.iid);
  const branches = useQuery({
    queryKey: key,
    queryFn: () => readIssueBranches({ projectPath, issueProjectPath: detail.projectPath, iid: detail.iid }),
    enabled: !checkout.pending,
    refetchInterval: DETAIL_REFRESH_MS,
  });
  if (branches.isPending) {
    return null;
  }
  return (
    <EditableRow label={branches.data && branches.data.length > 1 ? "Branches" : "Branch"} ui={ui}>
      {branches.isError ? (
        <Text style={styles.error}>{errorText(branches.error)}</Text>
      ) : branches.data.length > 0 ? (
        <View style={{ gap: 6 }}>
          {branches.data.map((name) => (
            <View key={name} style={styles.row}>
              <View style={[styles.badge, { flexShrink: 1 }]}>
                <Text style={styles.badgeLabel} selectable numberOfLines={1}>
                  {name}
                </Text>
              </View>
              <View style={styles.spacer} />
              {checkout.current ? <CheckoutButton name={name} checkout={checkout} ui={ui} /> : null}
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.row}>
          <Button label="Create branch" onPress={() => setCreating(true)} styles={styles} theme={theme} />
        </View>
      )}
      <CreateBranchDialog
        open={creating}
        onClose={() => setCreating(false)}
        projectPath={projectPath}
        currentBranch={checkout.current?.branch ?? null}
        initialName={relativeReference(detail, projectPath)}
        onCreated={(name) => {
          toast.show(`Created ${name}`, { variant: "success" });
          void queryClient.invalidateQueries({ queryKey: key });
        }}
        ui={ui}
      />
    </EditableRow>
  );
}

function RelatedMergeRequests({
  detail,
  onOpen,
  ui,
}: {
  detail: Detail;
  onOpen: (ref: ItemRef) => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  const readMergeRequests = useRpc(issueMergeRequestsRpc);
  const query = useQuery({
    queryKey: issueMergeRequestsKey(detail.projectPath, detail.iid),
    queryFn: () => readMergeRequests({ projectPath: detail.projectPath, iid: detail.iid }),
    refetchInterval: DETAIL_REFRESH_MS,
  });
  if (query.isError) {
    return <Text style={styles.error}>{errorText(query.error)}</Text>;
  }
  const mergeRequests = query.data ?? [];
  if (mergeRequests.length === 0) {
    return null;
  }
  return (
    <View style={styles.card}>
      <View style={styles.cardBody}>
        <View style={styles.row}>
          <Text style={styles.sectionTitle}>Related merge requests</Text>
          <Text style={styles.small}>{mergeRequests.length}</Text>
        </View>
        {mergeRequests.map((mergeRequest) => (
          <Pressable
            key={mergeRequest.reference}
            accessibilityRole="button"
            accessibilityLabel={`Open ${mergeRequest.reference}`}
            onPress={() =>
              onOpen({ kind: "mr", projectPath: mergeRequest.projectPath, iid: mergeRequest.iid })
            }
            style={({ pressed }) => [{ gap: 4 }, pressed ? styles.listRowPressed : null]}
          >
            <View style={[styles.row, { flexWrap: "wrap" }]}>
              {mergeRequest.state === "merged" ? (
                <Badge label="merged" styles={styles} color={theme.colors.statusSuccess} />
              ) : mergeRequest.state === "closed" ? (
                <Badge label="closed" styles={styles} color={theme.colors.statusDanger} />
              ) : (
                <PipelineDot status={mergeRequest.pipelineStatus} theme={theme} styles={styles} />
              )}
              {mergeRequest.draft && mergeRequest.state === "opened" ? (
                <Badge label="draft" styles={styles} />
              ) : null}
              <Text style={styles.muted}>{shortReference(mergeRequest.reference)}</Text>
              {mergeRequest.closesIssue ? (
                <Badge
                  label={mergeRequest.state === "merged" ? "closed this issue" : "closes this issue"}
                  styles={styles}
                />
              ) : null}
              <View style={styles.spacer} />
              {mergeRequest.assignees.map((person) => (
                <Avatar key={person.username} person={person} styles={styles} size={18} />
              ))}
            </View>
            <Text style={styles.listTitle} numberOfLines={2}>
              {mergeRequest.title}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function EditableRow({
  label,
  value,
  onEdit,
  ui,
  children,
}: {
  label: string;
  value?: string | null;
  onEdit?: () => void;
  ui: Ui;
  children?: React.ReactNode;
}) {
  if (!value && !children && !onEdit) {
    return null;
  }
  return (
    <View style={[ui.styles.metaRow, { alignItems: "center" }]}>
      <Text style={ui.styles.metaLabel}>{label}</Text>
      <View style={{ flex: 1 }}>
        {children ?? <Text style={ui.styles.metaValue}>{value || "None"}</Text>}
      </View>
      {onEdit ? (
        <IconButton
          icon="Pencil"
          label={`Edit ${label.toLowerCase()}`}
          onPress={onEdit}
          theme={ui.theme}
          styles={ui.styles}
        />
      ) : null}
    </View>
  );
}

function EditForm({
  detail,
  onSave,
  onCancel,
  ui,
}: {
  detail: Detail;
  onSave: (changes: { title: string; description: string }) => Promise<unknown>;
  onCancel: () => void;
  ui: Ui;
}) {
  const [title, setTitle] = useState(detail.title);
  const [description, setDescription] = useState(detail.description);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await onSave({ title: title.trim(), description });
    } catch {
      // useWrite has already shown the error as a toast; the form stays open so it can be saved again.
    } finally {
      setSaving(false);
    }
  };
  return (
    <View style={ui.styles.card}>
      <View style={ui.styles.cardBody}>
        <Text style={ui.styles.sectionTitle}>Title</Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          editable={!saving}
          style={[ui.styles.input, { minHeight: 0 }]}
          placeholderTextColor={ui.theme.colors.foregroundMuted}
        />
        <Text style={ui.styles.sectionTitle}>Description (Markdown)</Text>
        <TextInput
          value={description}
          onChangeText={setDescription}
          multiline
          editable={!saving}
          style={[
            ui.styles.input,
            { minHeight: 220, maxHeight: 520, fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 },
          ]}
          placeholderTextColor={ui.theme.colors.foregroundMuted}
        />
        <View style={ui.styles.row}>
          <View style={ui.styles.spacer} />
          <Button label="Cancel" onPress={onCancel} styles={ui.styles} theme={ui.theme} />
          <Button
            label="Save"
            primary
            busy={saving}
            disabled={!title.trim()}
            onPress={() => void save()}
            styles={ui.styles}
            theme={ui.theme}
          />
        </View>
      </View>
    </View>
  );
}

function Header({
  detail,
  onBack,
  onRefresh,
  onEdit,
  onOpenInTab,
  refreshing,
  ui,
}: {
  detail: Detail;
  onBack: () => void;
  onRefresh: () => void;
  onEdit?: () => void;
  onOpenInTab?: () => void;
  refreshing: boolean;
  ui: Ui;
}) {
  const stateColor =
    detail.state === "opened"
      ? ui.theme.colors.statusSuccess
      : detail.state === "merged"
        ? ui.theme.colors.accent
        : ui.theme.colors.foregroundMuted;
  return (
    <View style={{ gap: 8 }}>
      <View style={ui.styles.row}>
        <IconButton icon="ChevronLeft" label="Back" onPress={onBack} theme={ui.theme} styles={ui.styles} />
        <Text style={ui.styles.muted} numberOfLines={1}>
          {detail.reference}
        </Text>
        <View style={ui.styles.spacer} />
        <SendToAgentButton
          workspaceId={ui.workspaceId}
          subject={{ item: { kind: detail.kind, projectPath: detail.projectPath, iid: detail.iid } }}
          ui={ui}
        />
        {onEdit ? (
          <IconButton
            icon="Pencil"
            label="Edit title and description"
            onPress={onEdit}
            theme={ui.theme}
            styles={ui.styles}
          />
        ) : null}
        <IconButton
          icon="RefreshCw"
          label="Refresh"
          onPress={onRefresh}
          disabled={refreshing}
          theme={ui.theme}
          styles={ui.styles}
        />
        {onOpenInTab ? (
          <IconButton
            icon="SquareArrowOutUpRight"
            label="Open in a tab"
            onPress={onOpenInTab}
            theme={ui.theme}
            styles={ui.styles}
          />
        ) : null}
        <IconButton
          icon="ExternalLink"
          label="Open in GitLab"
          onPress={() => void openExternalUrl(detail.webUrl)}
          theme={ui.theme}
          styles={ui.styles}
        />
      </View>
      <Text style={ui.styles.title}>{detail.title}</Text>
      <View style={[ui.styles.row, { flexWrap: "wrap" }]}>
        <Badge label={humanize(detail.state)} styles={ui.styles} color={stateColor} />
        {detail.draft ? <Badge label="Draft" styles={ui.styles} /> : null}
        {detail.kind === "mr" && detail.approved ? (
          <Badge label="Approved" styles={ui.styles} color={ui.theme.colors.statusSuccess} />
        ) : null}
        <Text style={ui.styles.small} numberOfLines={1}>
          by @{detail.author?.username ?? "ghost"} · {timeAgo(detail.createdAt)}
        </Text>
      </View>
    </View>
  );
}

export function useWrite(itemRef: ItemRef): (work: () => Promise<unknown>) => Promise<void> {
  const queryClient = useQueryClient();
  const toast = useToast();
  return async (work) => {
    try {
      await work();
      await queryClient.invalidateQueries({ queryKey: detailKey(itemRef) });
      void queryClient.invalidateQueries({ queryKey: LISTS_KEY });
    } catch (error) {
      toast.error(errorText(error));
      throw error;
    }
  };
}

export function useNoteActions(itemRef: ItemRef, detail: Detail | undefined): NoteActions {
  const addNote = useRpc(addNoteRpc);
  const updateNote = useRpc(updateNoteRpc);
  const deleteNote = useRpc(deleteNoteRpc);
  const resolve = useRpc(resolveRpc);
  const toggleReaction = useRpc(toggleReactionRpc);
  const applySuggestion = useRpc(applySuggestionRpc);
  const addDraft = useRpc(addDraftRpc);
  const queryClient = useQueryClient();
  const write = useWrite(itemRef);
  const isMr = itemRef.kind === "mr";
  return {
    viewer: detail?.viewer ?? "",
    reply: (discussionId, body) =>
      write(() => addNote({ noteableId: detail?.id ?? "", body, discussionId, mode: "comment" })),
    resolve: (discussionId, value) => write(() => resolve({ discussionId, resolve: value })),
    edit: (id, body) => write(() => updateNote({ id, body })),
    remove: (id) => write(() => deleteNote({ id })),
    react: (awardableId, name) => write(() => toggleReaction({ awardableId, name })),
    applySuggestion: detail?.canPush ? (id) => write(() => applySuggestion({ id })) : undefined,
    draftReply: isMr
      ? (discussionId, body) =>
          write(async () => {
            await addDraft({ projectPath: itemRef.projectPath, iid: itemRef.iid, body, discussionId });
            await queryClient.invalidateQueries({ queryKey: draftsKey(itemRef.projectPath, itemRef.iid) });
          })
      : undefined,
  };
}

export function ItemDetail({
  itemRef,
  onBack,
  onOpenPipeline,
  onOpenChanges,
  onOpenInTab,
  onOpenItem = (ref) => openItem(ui.workspaceId, ref),
  ui,
}: {
  itemRef: ItemRef;
  onBack: () => void;
  onOpenPipeline: (ref: PipelineRef) => void;
  onOpenChanges: (focusPath?: string) => void;
  onOpenInTab?: () => void;
  onOpenItem?: (ref: ItemRef) => void;
  ui: Ui;
}) {
  const readDetail = useRpc(detailRpc);
  const addNote = useRpc(addNoteRpc);
  const updateItem = useRpc(updateItemRpc);
  const setPeople = useRpc(setPeopleRpc);
  const setLabels = useRpc(setLabelsRpc);
  const runPipeline = useRpc(runPipelineRpc);
  const [startingPipeline, setStartingPipeline] = useState(false);
  const write = useWrite(itemRef);
  const toast = useToast();
  const [showSystem, setShowSystem] = useState(false);
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState<"assignees" | "reviewers" | "labels" | null>(null);
  const [changingState, setChangingState] = useState<"draft" | "state" | null>(null);

  const query = useQuery({
    queryKey: detailKey(itemRef),
    queryFn: () => readDetail(itemRef),
    refetchInterval: DETAIL_REFRESH_MS,
  });
  const actions = useNoteActions(itemRef, query.data);
  const addDraft = useRpc(addDraftRpc);
  const queryClient = useQueryClient();

  if (query.isPending) {
    return (
      <Centered styles={ui.styles}>
        <Text style={ui.styles.muted}>Loading…</Text>
      </Centered>
    );
  }
  if (query.isError) {
    return (
      <Centered styles={ui.styles}>
        <Text style={ui.styles.error}>{errorText(query.error)}</Text>
        <View style={ui.styles.row}>
          <Button label="Back" onPress={onBack} styles={ui.styles} theme={ui.theme} />
          <Button label="Retry" onPress={() => void query.refetch()} styles={ui.styles} theme={ui.theme} />
        </View>
      </Centered>
    );
  }

  const detail = query.data;
  const isMr = detail.kind === "mr";
  const edit = detail.canEdit;
  const systemCount = detail.discussions.filter((discussion) => discussion.notes[0]?.system).length;
  const visible = detail.discussions.filter((discussion) => showSystem || !discussion.notes[0]?.system);
  const stateAction = detail.state === "opened" ? "close" : detail.state === "closed" ? "reopen" : null;

  const changeState = (
    which: "draft" | "state",
    changes: { state?: "close" | "reopen"; draft?: boolean },
  ) => {
    setChangingState(which);
    void write(() => updateItem({ ...itemRef, ...changes }))
      .catch(() => {})
      .finally(() => setChangingState(null));
  };

  return (
    <ProjectContext.Provider value={detail.projectPath}>
      <View style={{ gap: 12 }}>
        <Header
          detail={detail}
          onBack={onBack}
          onRefresh={() => void query.refetch()}
          onOpenInTab={onOpenInTab}
          onEdit={edit && !editing ? () => setEditing(true) : undefined}
          refreshing={query.isFetching}
          ui={ui}
        />

        <ReviewBar detail={detail} write={write} ui={ui} />
        <MergePanel detail={detail} write={write} ui={ui} />

        {editing ? (
          <EditForm
            detail={detail}
            onSave={async (changes) => {
              await write(() =>
                updateItem({ ...itemRef, title: changes.title, description: changes.description }),
              );
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
            ui={ui}
          />
        ) : null}

        <View style={ui.styles.card}>
          <View style={ui.styles.cardBody}>
            {detail.author ? (
              <EditableRow label="Author" ui={ui}>
                <View style={ui.styles.chips}>
                  <PersonChip person={detail.author} styles={ui.styles} />
                </View>
              </EditableRow>
            ) : null}
            <EditableRow label="Assignees" onEdit={edit ? () => setPicker("assignees") : undefined} ui={ui}>
              <PeopleChips people={detail.assignees} ui={ui} />
            </EditableRow>
            {isMr ? (
              <EditableRow label="Reviewers" onEdit={edit ? () => setPicker("reviewers") : undefined} ui={ui}>
                <PeopleChips people={detail.reviewers} ui={ui} />
              </EditableRow>
            ) : null}
            <EditableRow label="Labels" onEdit={edit ? () => setPicker("labels") : undefined} ui={ui}>
              {detail.labels.length > 0 ? (
                <Labels labels={detail.labels} styles={ui.styles} />
              ) : (
                <Text style={ui.styles.metaValue}>None</Text>
              )}
            </EditableRow>
            <EditableRow label="Milestone" value={detail.milestone} ui={ui} />
            {isMr ? (
              <MergeRequestBranchRow detail={detail} ui={ui} />
            ) : (
              <IssueBranchRow detail={detail} ui={ui} />
            )}
            {isMr ? <IssueLinksRow detail={detail} onOpen={onOpenItem} ui={ui} /> : null}
            {isMr ? (
              <EditableRow label="Status" value={mergeStatusLabel(detail.mergeStatus) ?? "—"} ui={ui} />
            ) : null}
            {detail.pipelines.length > 0 ? (
              <PipelinesRow pipelines={detail.pipelines} onOpen={onOpenPipeline} ui={ui} />
            ) : null}
            {isMr && detail.state === "opened" && detail.sourceBranch && detail.canComment ? (
              <View style={ui.styles.row}>
                <View style={ui.styles.spacer} />
                <ConfirmButton
                  label="Run pipeline"
                  title="Run a new pipeline?"
                  message={`GitLab starts a new merge request pipeline for ${detail.sourceBranch}. It uses runner time like any other run.`}
                  confirmLabel="Run pipeline"
                  busy={startingPipeline}
                  onConfirm={() => {
                    setStartingPipeline(true);
                    void runPipeline({
                      projectPath: detail.projectPath,
                      ref: detail.sourceBranch!,
                      mergeRequestIid: detail.iid,
                    })
                      .then((pipeline) => onOpenPipeline(pipeline))
                      .catch((error: unknown) => toast.error(errorText(error)))
                      .finally(() => setStartingPipeline(false));
                  }}
                  styles={ui.styles}
                  theme={ui.theme}
                />
              </View>
            ) : null}
            {isMr ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open the changes"
                onPress={() => onOpenChanges()}
                style={({ pressed }) => [ui.styles.metaRow, pressed ? ui.styles.listRowPressed : null]}
              >
                <Text style={ui.styles.metaLabel}>Changes</Text>
                <Text style={[ui.styles.metaValue, { color: ui.theme.colors.accent }]}>
                  Files and code comments ›
                </Text>
                <Button
                  label="Open diff"
                  onPress={() => openDiff(ui.workspaceId, itemRef)}
                  styles={ui.styles}
                  theme={ui.theme}
                />
              </Pressable>
            ) : null}
            {edit && (stateAction || isMr) ? (
              <View style={[ui.styles.row, { flexWrap: "wrap", marginTop: 4 }]}>
                {isMr && detail.state === "opened" ? (
                  <Button
                    label={detail.draft ? "Mark as ready" : "Mark as draft"}
                    busy={changingState === "draft"}
                    onPress={() => changeState("draft", { draft: !detail.draft })}
                    styles={ui.styles}
                    theme={ui.theme}
                  />
                ) : null}
                {stateAction ? (
                  <ConfirmButton
                    label={
                      stateAction === "close" ? (isMr ? "Close merge request" : "Close issue") : "Reopen"
                    }
                    title={
                      stateAction === "close" ? `Close ${detail.reference}?` : `Reopen ${detail.reference}?`
                    }
                    message={
                      stateAction === "close"
                        ? `"${detail.title}" is closed. It can be reopened later.`
                        : `"${detail.title}" is opened again.`
                    }
                    confirmLabel={stateAction === "close" ? "Close" : "Reopen"}
                    busy={changingState === "state"}
                    onConfirm={() => changeState("state", { state: stateAction })}
                    styles={ui.styles}
                    theme={ui.theme}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        {!editing ? (
          <View style={ui.styles.card}>
            <View style={ui.styles.cardBody}>
              {detail.descriptionHtml.trim() ? (
                <HtmlBody html={detail.descriptionHtml} host={ui.host} theme={ui.theme} />
              ) : (
                <Text style={ui.styles.muted}>No description.</Text>
              )}
              {isMr ? (
                <Reactions
                  reactions={detail.reactions}
                  viewer={detail.viewer}
                  onToggle={(name) => actions.react(detail.id, name)}
                  ui={ui}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        {isMr ? null : <RelatedMergeRequests detail={detail} onOpen={onOpenItem} ui={ui} />}

        <View style={ui.styles.row}>
          <Text style={ui.styles.sectionTitle}>Activity</Text>
          <View style={ui.styles.spacer} />
          {systemCount > 0 ? (
            <Link
              label={`${showSystem ? "Hide" : "Show"} ${systemCount} system ${systemCount === 1 ? "note" : "notes"}`}
              onPress={() => setShowSystem((value) => !value)}
              ui={ui}
            />
          ) : null}
        </View>

        {visible.map((discussion) =>
          discussion.notes[0]?.system ? (
            <Text key={discussion.id} style={ui.styles.systemNote}>
              @{discussion.notes[0].author?.username ?? "ghost"} {htmlToText(discussion.notes[0].bodyHtml)} ·{" "}
              {timeAgo(discussion.notes[0].createdAt)}
            </Text>
          ) : (
            <Thread
              key={discussion.id}
              discussion={discussion}
              actions={actions}
              onOpenCode={isMr ? (path) => onOpenChanges(path) : undefined}
              ui={ui}
            />
          ),
        )}

        {detail.canComment ? (
          <View style={ui.styles.card}>
            <View style={ui.styles.cardBody}>
              <Composer
                placeholder="Write a comment…"
                sendLabel="Comment"
                onSend={(body) => write(() => addNote({ noteableId: detail.id, body, mode: "comment" }))}
                others={[
                  {
                    label: "Start thread",
                    onSend: (body) => write(() => addNote({ noteableId: detail.id, body, mode: "thread" })),
                  },
                  ...(isMr
                    ? [
                        {
                          label: "Add to review",
                          onSend: (body: string) =>
                            write(async () => {
                              await addDraft({ projectPath: detail.projectPath, iid: detail.iid, body });
                              await queryClient.invalidateQueries({
                                queryKey: draftsKey(detail.projectPath, detail.iid),
                              });
                            }),
                        },
                      ]
                    : []),
                ]}
                ui={ui}
              />
            </View>
          </View>
        ) : null}

        <PeoplePicker
          title={picker === "reviewers" ? "Reviewers" : "Assignees"}
          open={picker === "assignees" || picker === "reviewers"}
          onClose={() => setPicker(null)}
          projectPath={detail.projectPath}
          initial={picker === "reviewers" ? detail.reviewers : detail.assignees}
          onSave={(usernames) =>
            write(() =>
              setPeople({ ...itemRef, field: picker === "reviewers" ? "reviewers" : "assignees", usernames }),
            )
          }
          ui={ui}
        />
        <LabelPicker
          open={picker === "labels"}
          onClose={() => setPicker(null)}
          projectPath={detail.projectPath}
          initial={detail.labels}
          onSave={(labelIds) => write(() => setLabels({ ...itemRef, labelIds }))}
          ui={ui}
        />
      </View>
    </ProjectContext.Provider>
  );
}
