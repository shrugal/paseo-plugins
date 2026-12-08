import { useWorkspace } from "@getpaseo/plugin/client";
import { useRpc } from "../account";
import { useQuery } from "@tanstack/react-query";
import React from "react";
import { Pressable, Text, View } from "react-native";
import { workspaceRpc, type ItemRef } from "../../shared/contract";
import { SendToAgentButton } from "./agent";
import { openDiff } from "../plugin-client";
import { Badge, Button, IconButton, PipelineDot } from "./common";
import type { Ui } from "./detail";
import { humanize, mergeStatusLabel, shortReference, timeAgo } from "./format";

export function workspaceKey(directory: string) {
  return ["gitlab", "workspace", directory] as const;
}

export function WorkspaceCard({
  onOpen,
  onCreateMergeRequest,
  ui,
}: {
  onOpen: (ref: ItemRef) => void;
  onCreateMergeRequest: (input: { projectPath: string; sourceBranch: string; targetBranch: string }) => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  const directory = useWorkspace(ui.workspaceId, (workspace) => workspace.directory);
  const readWorkspace = useRpc(workspaceRpc);
  const query = useQuery({
    queryKey: workspaceKey(directory ?? ""),
    queryFn: () => readWorkspace({ directory: directory ?? "" }),
    enabled: Boolean(directory),
    refetchInterval: 60_000,
  });
  const state = query.data;
  if (!state?.checkout) {
    return null;
  }
  const { checkout, mergeRequest, issue } = state;
  const merged = state.mergedAt !== null;
  const onDefaultBranch = checkout.branch === state.defaultBranch;
  return (
    <View style={styles.card}>
      <View style={styles.cardBody}>
        <View style={styles.row}>
          <Text style={styles.sectionTitle}>This workspace</Text>
          <Text style={[styles.small, { flex: 1 }]} numberOfLines={1}>
            {checkout.branch}
          </Text>
          {mergeRequest ? (
            <IconButton
              icon="FileDiff"
              label="Open the diff in the main area"
              onPress={() =>
                openDiff(ui.workspaceId, {
                  kind: "mr",
                  projectPath: mergeRequest.projectPath,
                  iid: mergeRequest.iid,
                })
              }
              theme={theme}
              styles={styles}
            />
          ) : null}
          {mergeRequest ? (
            <SendToAgentButton
              workspaceId={ui.workspaceId}
              subject={{ item: { kind: "mr", projectPath: mergeRequest.projectPath, iid: mergeRequest.iid } }}
              ui={ui}
            />
          ) : null}
        </View>
        {issue ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open ${issue.reference}`}
            onPress={() => onOpen({ kind: "issue", projectPath: issue.projectPath, iid: issue.iid })}
            style={({ pressed }) => [{ gap: 4 }, pressed ? styles.listRowPressed : null]}
          >
            <View style={[styles.row, { flexWrap: "wrap" }]}>
              <Text style={styles.muted}>{shortReference(issue.reference)}</Text>
              {issue.state === "closed" ? <Badge label="closed" styles={styles} /> : null}
            </View>
            <Text style={styles.listTitle} numberOfLines={2}>
              {issue.title}
            </Text>
          </Pressable>
        ) : null}
        {mergeRequest ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open ${mergeRequest.reference}`}
            onPress={() =>
              onOpen({ kind: "mr", projectPath: mergeRequest.projectPath, iid: mergeRequest.iid })
            }
            style={({ pressed }) => [{ gap: 4 }, pressed ? styles.listRowPressed : null]}
          >
            <View style={[styles.row, { flexWrap: "wrap" }]}>
              {merged ? (
                <Badge label="merged" styles={styles} color={theme.colors.statusSuccess} />
              ) : (
                <PipelineDot status={mergeRequest.pipelineStatus} theme={theme} styles={styles} />
              )}
              <Text style={styles.muted}>{shortReference(mergeRequest.reference)}</Text>
              {merged && state.mergedAt ? <Text style={styles.small}>{timeAgo(state.mergedAt)}</Text> : null}
              {!merged && mergeRequest.pipelineStatus ? (
                <Text style={styles.small}>
                  pipeline {humanize(mergeRequest.pipelineStatus).toLowerCase()}
                </Text>
              ) : null}
              {state.unresolvedThreads > 0 ? (
                <Badge
                  label={`${state.unresolvedThreads} unresolved`}
                  styles={styles}
                  color={theme.colors.statusWarning}
                />
              ) : null}
            </View>
            <Text style={styles.listTitle} numberOfLines={2}>
              {mergeRequest.title}
            </Text>
            {!merged && mergeStatusLabel(mergeRequest.mergeStatus) ? (
              <Text style={styles.small}>{mergeStatusLabel(mergeRequest.mergeStatus)}</Text>
            ) : null}
          </Pressable>
        ) : null}
        {mergeRequest && !merged ? null : !onDefaultBranch ? (
          <View style={[styles.row, { flexWrap: "wrap" }]}>
            <Text style={[styles.muted, { flex: 1 }]}>No open merge request for this branch.</Text>
            <Button
              label="Create merge request"
              onPress={() =>
                onCreateMergeRequest({
                  projectPath: checkout.projectPath,
                  sourceBranch: checkout.branch,
                  targetBranch: state.defaultBranch ?? "main",
                })
              }
              styles={styles}
              theme={theme}
            />
          </View>
        ) : (
          <Text style={styles.muted}>On the default branch.</Text>
        )}
      </View>
    </View>
  );
}
