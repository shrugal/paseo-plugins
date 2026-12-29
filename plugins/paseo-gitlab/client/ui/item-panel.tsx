import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { authStatusRpc, detailRpc, type ItemRef, type Job, type PipelineRef } from "../../shared/contract";
import { AccountScope, useRpc } from "../account";
import { itemFromKey } from "../item-key";
import { closeTab, openDiff, type ITEM_PANEL_PARAMS } from "../plugin-client";
import { Centered, HostContext } from "./common";
import { ItemDetail, type Ui } from "./detail";
import { shortReference } from "./format";
import { JobLogView, PipelineView } from "./pipeline";
import { detailKey, STATUS_KEY } from "./queries";
import { useStyles } from "./styles";
import type { z } from "zod";

type ItemPanelProps = PluginWorkspacePanelProps<z.output<typeof ITEM_PANEL_PARAMS>>;

type Screen =
  | { kind: "pipeline"; ref: PipelineRef }
  | { kind: "job"; projectPath: string; job: Job; pipelineIid: string | null };

const NO_ITEM: ItemRef = { kind: "issue", projectPath: "", iid: "" };
const TAB_WIDTH = { maxWidth: 1100, width: "100%", alignSelf: "center" } as const;

export function tabTitle(ref: ItemRef, detail: { reference: string; title: string } | undefined): string {
  return detail
    ? `${shortReference(detail.reference)} ${detail.title}`
    : `${ref.kind === "mr" ? "!" : "#"}${ref.iid}`;
}

function TabBody({ itemRef, onClose, ui }: { itemRef: ItemRef; onClose: () => void; ui: Ui }) {
  const [stack, setStack] = useState<Screen[]>([]);
  const top = stack[stack.length - 1];
  const push = (screen: Screen) => setStack((current) => [...current, screen]);
  const back = () => setStack((current) => current.slice(0, -1));
  const { styles } = ui;
  if (top?.kind === "job") {
    return (
      <View style={[styles.screen, styles.scroll, TAB_WIDTH]}>
        <JobLogView
          key={top.job.id}
          projectPath={top.projectPath}
          job={top.job}
          pipelineIid={top.pipelineIid}
          onBack={back}
          ui={ui}
        />
      </View>
    );
  }
  return (
    <ScrollView style={styles.screen} contentContainerStyle={[styles.scroll, TAB_WIDTH]}>
      {top?.kind === "pipeline" ? (
        <PipelineView
          key={`${top.ref.projectPath}:${top.ref.iid}`}
          pipelineRef={top.ref}
          onBack={back}
          onOpenLog={(projectPath, job, pipelineIid) => push({ kind: "job", projectPath, job, pipelineIid })}
          onOpenPipeline={(ref) => push({ kind: "pipeline", ref })}
          ui={ui}
        />
      ) : (
        <ItemDetail
          itemRef={itemRef}
          onBack={onClose}
          onOpenPipeline={(ref) => push({ kind: "pipeline", ref })}
          onOpenChanges={() => openDiff(ui.workspaceId, itemRef)}
          ui={ui}
        />
      )}
    </ScrollView>
  );
}

function ItemPanelContent({ theme, workspaceId, params, tab }: ItemPanelProps) {
  const styles = useStyles(theme);
  const readStatus = useRpc(authStatusRpc);
  const readDetail = useRpc(detailRpc);
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: () => readStatus({}), staleTime: 5 * 60_000 });
  const connected = status.data?.connected === true;
  const itemRef = itemFromKey(params.item);
  const detail = useQuery({
    queryKey: detailKey(itemRef ?? NO_ITEM),
    queryFn: () => readDetail(itemRef ?? NO_ITEM),
    enabled: connected && itemRef !== null,
    staleTime: 60_000,
  });
  const { setTitle } = tab;
  const title = itemRef ? tabTitle(itemRef, detail.data) : null;
  useEffect(() => setTitle(title), [setTitle, title]);
  const host = status.data?.connected ? status.data.host : "";
  const ui: Ui = { theme, styles, host, workspaceId };

  let body: React.ReactNode;
  if (status.isPending) {
    body = (
      <Centered styles={styles}>
        <Text style={styles.muted}>Connecting to GitLab…</Text>
      </Centered>
    );
  } else if (!connected) {
    body = (
      <Centered styles={styles}>
        <Text style={styles.muted}>Connect GitLab in Settings → GitLab first.</Text>
      </Centered>
    );
  } else if (!itemRef) {
    body = (
      <Centered styles={styles}>
        <Text style={styles.muted}>This tab does not name an issue or a merge request.</Text>
      </Centered>
    );
  } else {
    body = <TabBody itemRef={itemRef} onClose={() => closeTab(workspaceId, tab.id)} ui={ui} />;
  }
  return (
    <HostContext.Provider value={host}>
      <View style={styles.screen}>{body}</View>
    </HostContext.Provider>
  );
}

export function ItemPanel(props: ItemPanelProps) {
  return (
    <AccountScope workspaceId={props.workspaceId}>
      <ItemPanelContent {...props} />
    </AccountScope>
  );
}
