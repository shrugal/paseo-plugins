import type { PluginTheme } from "@getpaseo/plugin";
import {
  useRpc,
  useWorkspace,
  useWorkspaces,
  type PluginScreenProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  containerSizesRpc,
  dockerActionRpc,
  signalProcessRpc,
  snapshotRpc,
  type Container,
  type DockerProject,
  type DockerQuery,
  type ProcessInfo,
  type PruneTarget,
  type Snapshot,
} from "../shared/contracts";
import { startedInside } from "../shared/paths";
import { bytes, count, duration, memory, pct, ratio, seconds, span } from "./format";
import {
  Button,
  Card,
  IconButton,
  Meter,
  Section,
  Sparkline,
  StackedBar,
  StopButton,
  queryKey,
  useConfirm,
  useRunAction,
  useVisible,
  type Confirmation,
} from "./ui";

type Docker = Extract<Snapshot["docker"], { available: true }>;
// null for someone who may only look: whatever would ask for or run an action isn't offered then
type Ask = ((confirmation: Confirmation) => void) | null;
type OpenWorkspace = ((ref: WorkspaceRef) => void) | null;

export function ResourcesScreen({ theme, layout, host, navigation }: PluginScreenProps) {
  const snapshot = useRpc(snapshotRpc);
  const visible = useVisible();
  const query = useQuery({
    queryKey: queryKey(host.id, "snapshot"),
    queryFn: () => snapshot({}),
    // only while someone can be looking: each poll can have the host ask Docker
    refetchInterval: visible ? 5_000 : false,
  });
  const { refetch, dataUpdatedAt } = query;
  // back in front: catch up at once rather than on the next tick
  useEffect(() => {
    if (visible && Date.now() - dataUpdatedAt > 5_000) void refetch({ cancelRefetch: false });
  }, [visible, dataUpdatedAt, refetch]);
  const confirm = useConfirm(theme, host.id);
  const c = theme.colors;
  const s = query.data;

  if (!s) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          backgroundColor: c.surface0,
        }}
      >
        {query.error ? (
          <Text style={{ color: c.statusDanger }}>{String(query.error)}</Text>
        ) : (
          <ActivityIndicator color={c.foregroundMuted} />
        )}
      </View>
    );
  }

  const ask = s.canChange ? confirm.ask : null;
  const openWorkspace: OpenWorkspace = navigation
    ? (ref) => navigation.openWorkspace({ workspaceId: ref.id, serverId: ref.hostId })
    : null;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 16 : 24,
        gap: 28,
        maxWidth: 1100,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: c.foregroundMuted, flex: 1 }}>
          {s.host.hostname} · {s.host.platform} {s.host.arch} · up {duration(s.host.uptimeSec)} · updated{" "}
          {new Date(s.takenAt).toLocaleTimeString()}
          {query.isFetching ? " …" : ""}
          {visible ? "" : " · paused in the background"}
        </Text>
        {query.error ? <Text style={{ color: c.statusDanger }}>Refresh failed</Text> : null}
      </View>
      {s.canChange ? null : (
        <Text style={{ color: c.foregroundMuted }}>
          You can look at this host. Stopping processes and changing Docker is up to its owners.
        </Text>
      )}
      <SystemCards theme={theme} s={s} />
      <MemoryByApp theme={theme} compact={layout.compact} s={s} />
      <Processes theme={theme} compact={layout.compact} s={s} ask={ask} />
      {s.docker.available ? (
        <DockerSection theme={theme} hostId={host.id} d={s.docker} ask={ask} openWorkspace={openWorkspace} />
      ) : (
        <Section theme={theme} title="Docker">
          <Text style={{ color: c.foregroundMuted }}>{s.docker.reason}</Text>
        </Section>
      )}
      {confirm.dialog}
    </ScrollView>
  );
}

/** A metric card with either the last 10 minutes as a chart (`history`) or a fill meter (`fill`). */
function Metric({
  theme,
  label,
  value,
  detail,
  chart,
}: {
  theme: PluginTheme;
  label: string;
  value: string;
  detail: string;
  chart: { history: number[] } | { fill: number };
}) {
  const c = theme.colors;
  return (
    <Card theme={theme}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: c.foreground, fontSize: 22, fontWeight: "600" }}>{value}</Text>
      {"history" in chart ? (
        <Sparkline theme={theme} values={chart.history} label={`${label}, last 10 minutes`} />
      ) : (
        <Meter theme={theme} value={chart.fill} />
      )}
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
        {detail}
      </Text>
    </Card>
  );
}

function SystemCards({ theme, s }: { theme: PluginTheme; s: Snapshot }) {
  const load = s.load.map((l) => l.toFixed(1)).join(" · ");
  // steal is Linux-only and worth a mention only when a neighbour actually takes some
  const steal = s.stealPct !== null && s.stealPct >= 0.5 ? ` · steal ${pct(s.stealPct)}` : "";
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      <Metric
        theme={theme}
        label={`CPU · ${s.host.cpuCount} cores`}
        value={s.cpuPct === null ? "—" : pct(s.cpuPct)}
        detail={`load ${load}${steal}`}
        chart={{ history: s.history.map((h) => h.cpu) }}
      />
      <Metric
        theme={theme}
        label="Memory"
        value={pct(ratio(s.memory.usedBytes, s.memory.totalBytes) * 100)}
        detail={`${memory(s.memory.usedBytes)} of ${memory(s.memory.totalBytes)}`}
        chart={{ history: s.history.map((h) => h.mem) }}
      />
      {s.swap ? (
        <Metric
          theme={theme}
          label="Swap"
          value={memory(s.swap.usedBytes)}
          detail={`of ${memory(s.swap.totalBytes)}`}
          chart={{ history: s.history.map((h) => h.swap) }}
        />
      ) : null}
      {s.disks.map((disk) => (
        <Metric
          key={disk.mount}
          theme={theme}
          label={`Disk ${disk.mount}`}
          value={`${bytes(disk.freeBytes)} free`}
          detail={`${bytes(disk.usedBytes)} of ${bytes(disk.totalBytes)} used`}
          // as df's Capacity: blocks reserved for root count as unavailable, not free
          chart={{ fill: ratio(disk.usedBytes, disk.usedBytes + disk.freeBytes) }}
        />
      ))}
    </View>
  );
}

function Row({
  theme,
  onPress,
  accessibilityLabel,
  expanded,
  children,
}: {
  theme: PluginTheme;
  onPress?(): void;
  accessibilityLabel?: string;
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        backgroundColor: pressed && onPress ? theme.colors.surface2 : "transparent",
      })}
    >
      {children}
    </Pressable>
  );
}

function List({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  const c = theme.colors;
  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        overflow: "hidden",
        marginTop: -1,
      }}
    >
      {children}
    </View>
  );
}

/** Where the memory goes, per app: "tsserver ×24" says more than 24 rows of "node". */
function MemoryByApp({ theme, compact, s }: { theme: PluginTheme; compact: boolean; s: Snapshot }) {
  const c = theme.colors;
  const max = Math.max(1, ...s.apps.map((a) => a.memBytes));
  return (
    <Section theme={theme} title="Memory by app">
      <List theme={theme}>
        {s.apps.map((a) => (
          <Row key={a.name} theme={theme}>
            <Text style={{ color: c.foreground, width: compact ? 130 : 190 }} numberOfLines={1}>
              {a.name}
              {a.count > 1 ? <Text style={{ color: c.foregroundMuted }}> ×{a.count}</Text> : null}
            </Text>
            <View
              style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.surface2, overflow: "hidden" }}
            >
              <View style={{ height: 6, width: `${(a.memBytes / max) * 100}%`, backgroundColor: c.accent }} />
            </View>
            <Text style={{ color: c.foreground, width: 72, textAlign: "right" }}>{memory(a.memBytes)}</Text>
          </Row>
        ))}
      </List>
      {s.host.platform === "darwin" ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          Includes compressed memory, like Activity Monitor. Swap fills up when these add up to more than RAM.
        </Text>
      ) : null}
    </Section>
  );
}

function Processes({
  theme,
  compact,
  s,
  ask,
}: {
  theme: PluginTheme;
  compact: boolean;
  s: Snapshot;
  ask: Ask;
}) {
  const [by, setBy] = useState<"cpu" | "memory">("cpu");
  const signal = useRpc(signalProcessRpc);
  const c = theme.colors;
  const list = by === "cpu" ? s.topCpu : s.topMemory;
  const open = (p: ProcessInfo) =>
    ask?.({
      title: `${p.name} (${p.pid})`,
      message: `Owned by ${p.user}. Terminate asks it to exit; Force quit kills it immediately and can lose unsaved work.`,
      actions: [
        { label: "Terminate", danger: true, run: () => signal({ pid: p.pid, signal: "SIGTERM" }) },
        { label: "Force quit", danger: true, run: () => signal({ pid: p.pid, signal: "SIGKILL" }) },
      ],
    });
  return (
    <Section
      theme={theme}
      title="Top processes"
      trailing={
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Button theme={theme} label="CPU" selected={by === "cpu"} onPress={() => setBy("cpu")} />
          <Button theme={theme} label="Memory" selected={by === "memory"} onPress={() => setBy("memory")} />
        </View>
      }
    >
      <List theme={theme}>
        {list.map((p) => (
          <Row key={p.pid} theme={theme} onPress={ask ? () => open(p) : undefined}>
            <Text style={{ color: c.foreground, flex: 1 }} numberOfLines={1}>
              {p.name}
            </Text>
            {compact ? null : (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, width: 64, textAlign: "right" }}>
                {p.pid}
              </Text>
            )}
            <Text style={{ color: c.foreground, width: 56, textAlign: "right" }}>{pct(p.cpuPct)}</Text>
            <Text style={{ color: c.foreground, width: 72, textAlign: "right" }}>{memory(p.memBytes)}</Text>
          </Row>
        ))}
      </List>
    </Section>
  );
}

function SubTitle({
  theme,
  children,
  trailing,
}: {
  theme: PluginTheme;
  children: string;
  trailing?: ReactNode;
}) {
  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 }}
    >
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.foregroundMuted, fontSize: 13, fontWeight: "600" }}
      >
        {children}
      </Text>
      {trailing}
    </View>
  );
}

/** "120 MB written" once container sizes were calculated; a few bytes aren't worth a mention. */
const written = (x: Container) =>
  x.sizeBytes !== null && x.sizeBytes >= 1e6 ? `${bytes(x.sizeBytes)} written` : null;

/** "1.2% · 350 MB" for a running container; stats can be missing when `docker stats` timed out. */
const containerUsage = (x: Container) =>
  [x.cpuPct === null ? null : pct(x.cpuPct), x.memBytes === null ? null : memory(x.memBytes), written(x)]
    .filter(Boolean)
    .join(" · ");

function DockerSection({
  theme,
  hostId,
  d,
  ask,
  openWorkspace,
}: {
  theme: PluginTheme;
  hostId: string;
  d: Docker;
  ask: Ask;
  openWorkspace: OpenWorkspace;
}) {
  const action = useRpc(dockerActionRpc);
  const runAction = useRunAction(hostId);
  const c = theme.colors;
  const running = d.containerList.filter((x) => x.state === "running");
  const stopped = d.containerList.length - running.length;
  const buildCache = d.buildCache?.sizeBytes ?? 0;
  const prune = (title: string, message: string, target: PruneTarget) =>
    ask?.({
      title,
      message,
      actions: [{ label: "Delete", danger: true, run: () => action({ kind: "prune", target }) }],
    });
  const cleanups = [
    stopped > 0 && {
      label: `Delete ${count(stopped, "stopped container")}`,
      open: () =>
        prune(
          "Delete stopped containers",
          `Deletes ${count(stopped, "stopped container")}. Volumes and the data in them stay.`,
          "containers",
        ),
    },
    d.danglingImages > 0 && {
      label: `Delete ${count(d.danglingImages, "untagged image")}`,
      open: () =>
        prune(
          "Delete untagged images",
          "Deletes dangling images: old builds that no tag or container uses.",
          "images",
        ),
    },
    d.anonymousVolumes > 0 && {
      label: `Delete ${count(d.anonymousVolumes, "unused anonymous volume")}`,
      open: () =>
        prune(
          "Delete unused anonymous volumes",
          `Deletes ${count(d.anonymousVolumes, "unnamed volume")} that no container uses, with their data. Named volumes stay.`,
          "volumes",
        ),
    },
    buildCache > 0 && {
      label: `Clear build cache · ${bytes(buildCache)}`,
      open: () =>
        prune(
          "Clear build cache",
          "Deletes Docker's build cache. The next image builds start from scratch.",
          "build-cache",
        ),
    },
    {
      label: "Delete unused networks",
      open: () =>
        prune("Delete unused networks", "Deletes networks no container is attached to.", "networks"),
    },
  ].filter((x): x is { label: string; open(): void } => Boolean(x));
  // disk usage comes every few minutes and container sizes only on request: show what's there
  const parts = [
    { label: "Images", usage: d.images, color: c.accent },
    { label: "Volumes", usage: d.volumes, color: c.statusWarning },
    { label: "Build cache", usage: d.buildCache, color: c.foregroundMuted },
    { label: "Containers", usage: d.containers, color: c.statusDanger },
  ].flatMap(({ usage, ...part }) =>
    usage
      ? [{ ...part, value: usage.sizeBytes, detail: bytes(usage.sizeBytes), unused: usage.reclaimableBytes }]
      : [],
  );
  const unused = parts.reduce((sum, part) => sum + part.unused, 0);
  const disk = d.queries.find((q) => q.id === "disk");

  const byProject = new Map<string, Container[]>();
  for (const x of d.containerList)
    if (x.project) byProject.set(x.project, [...(byProject.get(x.project) ?? []), x]);
  const loose = d.containerList.filter((x) => !x.project && x.state !== "running");
  const stopAll = () =>
    ask?.({
      title: `Stop ${count(running.length, "running container")}`,
      message:
        "Stops every running container on this host. Nothing is deleted; start them again from their project.",
      actions: [
        {
          label: "Stop all",
          danger: true,
          run: () => action({ kind: "containers", action: "stop", names: running.map((x) => x.name) }),
        },
      ],
    });

  return (
    <Section theme={theme} title={`Docker ${d.version}`}>
      {d.images ? (
        <>
          <StackedBar theme={theme} parts={parts} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {bytes(unused)} of this is not used by any container.
          </Text>
        </>
      ) : (
        <Text style={{ color: c.foregroundMuted }}>
          {disk?.error ? "No disk usage from Docker yet." : "Asking Docker for disk usage…"}
        </Text>
      )}
      <ContainerSizes
        theme={theme}
        hostId={hostId}
        q={d.queries.find((q) => q.id === "sizes")}
        canCalculate={ask !== null}
      />

      {ask ? (
        <>
          <SubTitle theme={theme}>Free up space</SubTitle>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {cleanups.map((x) => (
              <Button key={x.label} theme={theme} icon="Trash2" danger label={x.label} onPress={x.open} />
            ))}
          </View>
        </>
      ) : null}

      <SubTitle
        theme={theme}
        trailing={
          ask && running.length > 1 ? (
            <Button theme={theme} icon="CircleStop" label="Stop all" onPress={stopAll} />
          ) : undefined
        }
      >
        {`Running containers (${running.length})`}
      </SubTitle>
      {running.length ? (
        <List theme={theme}>
          {running.map((x) => (
            <Row key={x.id} theme={theme}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.statusSuccess }} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.foreground }} numberOfLines={1}>
                  {x.service ?? x.name}
                  {x.project ? <Text style={{ color: c.foregroundMuted }}> · {x.project}</Text> : null}
                </Text>
                {x.ports ? (
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
                    {x.ports}
                  </Text>
                ) : null}
              </View>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{containerUsage(x)}</Text>
              {ask ? (
                <StopButton
                  theme={theme}
                  label={x.name}
                  onStop={() =>
                    void runAction(() => action({ kind: "containers", action: "stop", names: [x.name] }))
                  }
                />
              ) : null}
            </Row>
          ))}
        </List>
      ) : (
        <Text style={{ color: c.foregroundMuted }}>Nothing running.</Text>
      )}

      {d.projects.length ? (
        <>
          <SubTitle theme={theme}>Compose projects</SubTitle>
          <List theme={theme}>
            {d.projects.map((p) => (
              <ProjectRow
                key={p.name}
                theme={theme}
                hostId={hostId}
                p={p}
                containers={byProject.get(p.name) ?? []}
                ask={ask}
                openWorkspace={openWorkspace}
              />
            ))}
          </List>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            A project is stale when its containers were started from a folder that no longer exists, such as a
            deleted worktree.
          </Text>
        </>
      ) : null}
      {loose.length ? (
        <>
          <SubTitle theme={theme}>Other stopped containers</SubTitle>
          <List theme={theme}>
            {loose.map((x) => (
              <ContainerRow key={x.id} theme={theme} x={x} ask={ask} />
            ))}
          </List>
        </>
      ) : null}
      <Queries theme={theme} queries={d.queries} />
    </Section>
  );
}

/**
 * Container sizes on request: on storage drivers without a cheap diff size, such as btrfs, Docker
 * reads every container's writable layer for them, which can keep it busy for minutes.
 */
function ContainerSizes({
  theme,
  hostId,
  q,
  canCalculate,
}: {
  theme: PluginTheme;
  hostId: string;
  q?: DockerQuery;
  canCalculate: boolean;
}) {
  const calculate = useRpc(containerSizesRpc);
  const runAction = useRunAction(hostId);
  const [asking, setAsking] = useState(false);
  const c = theme.colors;
  if (!q) return null;
  const busy = asking || q.running;
  const known = q.ageMs !== null;
  const text = busy
    ? "Calculating container sizes…"
    : q.error
      ? `Couldn't calculate container sizes: ${q.error}`
      : known
        ? `Container sizes from ${span(q.ageMs ?? 0)} ago, which took Docker ${seconds(q.durationMs ?? 0)}.`
        : "Container sizes are left out: on some storage drivers they keep Docker busy for a while.";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      {busy ? <ActivityIndicator size="small" color={c.foregroundMuted} /> : null}
      <Text
        style={{
          color: q.error && !busy ? c.statusDanger : c.foregroundMuted,
          fontSize: 12,
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 220,
        }}
      >
        {text}
      </Text>
      {canCalculate && !busy && q.nextInMs === 0 ? (
        <Button
          theme={theme}
          icon="HardDrive"
          label={known ? "Recalculate" : "Calculate container sizes"}
          onPress={async () => {
            setAsking(true);
            await runAction(() => calculate({}));
            setAsking(false);
          }}
        />
      ) : null}
    </View>
  );
}

/** "Disk usage" to "disk usage" within a sentence; "CPU and memory" stays. */
const lower = (label: string) =>
  /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;

/** What the screen has the host ask Docker and how often, so a busy dockerd can be traced back to it. */
function Queries({ theme, queries }: { theme: PluginTheme; queries: DockerQuery[] }) {
  const c = theme.colors;
  const summary = queries
    .filter((q) => q.everyMs !== null || q.durationMs !== null)
    .map((q) => {
      const every = q.everyMs === null ? "on request" : `every ${span(q.everyMs)}`;
      const took = q.running ? "running now" : q.durationMs === null ? null : `took ${seconds(q.durationMs)}`;
      return `${lower(q.label)} ${every}${took ? ` (${took})` : ""}`;
    });
  return (
    <View style={{ gap: 2, marginTop: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
        While this screen is open, the host asks Docker for {summary.join(", ")}.
      </Text>
      {queries
        .filter((q) => q.error && q.id !== "sizes")
        .map((q) => (
          <Text key={q.id} style={{ color: c.statusDanger, fontSize: 12 }}>
            {q.label} failed: {q.error?.replace(/\.$/, "")}. Trying again in {span(q.nextInMs)}.
          </Text>
        ))}
    </View>
  );
}

/**
 * The workspace a Compose project was started from, which a tap opens. With nested ones it's the
 * innermost, and with several on the same folder the one last used.
 */
function ProjectWorkspace({
  theme,
  hostId,
  project,
  open,
}: {
  theme: PluginTheme;
  hostId: string;
  project: DockerProject;
  open(ref: WorkspaceRef): void;
}) {
  const [ref] = useWorkspaces({
    hosts: [hostId],
    where: (w) => !w.background && !w.archivingAt && startedInside(w.directory, project),
    orderBy: (a, b) =>
      b.directory.length - a.directory.length || (b.lastPromptAt ?? "").localeCompare(a.lastPromptAt ?? ""),
  });
  return ref ? <WorkspaceLink theme={theme} workspace={ref} onPress={() => open(ref)} /> : null;
}

function WorkspaceLink({
  theme,
  workspace,
  onPress,
}: {
  theme: PluginTheme;
  workspace: WorkspaceRef;
  onPress(): void;
}) {
  const name = useWorkspace(workspace, (w) => w.name);
  if (name === null) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open workspace ${name}`}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 4,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon name="FolderOpen" size={12} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  );
}

function ProjectRow({
  theme,
  hostId,
  p,
  containers,
  ask,
  openWorkspace,
}: {
  theme: PluginTheme;
  hostId: string;
  p: DockerProject;
  containers: Container[];
  ask: Ask;
  openWorkspace: OpenWorkspace;
}) {
  const [open, setOpen] = useState(p.stale);
  const action = useRpc(dockerActionRpc);
  const c = theme.colors;
  const running = containers.filter((x) => x.state === "running");
  const mem = running.reduce((sum, x) => sum + (x.memBytes ?? 0), 0);
  const summary = containers.length ? `${running.length}/${containers.length} up` : "volumes only";
  const contents = `${count(containers.length, "container")} and ${count(p.volumes, "volume")}`;
  const remove: Confirmation = {
    title: `Delete ${p.name} and its data?`,
    message: `Deletes its ${contents}, with the data in those volumes, and its networks. This can't be undone.`,
    actions: [
      {
        label: "Delete with data",
        danger: true,
        run: () => action({ kind: "project", action: "remove", project: p.name }),
      },
    ],
  };
  const menu = () =>
    ask?.({
      title: p.name,
      message: `${contents}${p.workingDir ? `, started from ${p.workingDir}` : ""}.`,
      actions: [
        ...(running.length
          ? [{ label: "Stop", run: () => action({ kind: "project", action: "stop", project: p.name }) }]
          : []),
        { label: "Delete with data…", danger: true, next: remove },
      ],
    });
  return (
    <View>
      <Row
        theme={theme}
        onPress={() => setOpen(!open)}
        expanded={open}
        accessibilityLabel={`${p.name}${p.stale ? ", stale" : ""}, ${summary}`}
      >
        <Text
          style={{ color: c.foregroundMuted, width: 12 }}
          importantForAccessibility="no"
          accessibilityElementsHidden
        >
          {open ? "▾" : "▸"}
        </Text>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c.foreground }} numberOfLines={1}>
            {p.name}
            {p.stale ? <Text style={{ color: c.statusDanger }}> stale</Text> : null}
          </Text>
          {openWorkspace && p.workingDir && !p.stale ? (
            <ProjectWorkspace theme={theme} hostId={hostId} project={p} open={openWorkspace} />
          ) : null}
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {summary}
          {mem ? ` · ${memory(mem)}` : ""}
        </Text>
        {ask ? <IconButton theme={theme} icon="Ellipsis" label={`${p.name} actions`} onPress={menu} /> : null}
      </Row>
      {open ? containers.map((x) => <ContainerRow key={x.id} theme={theme} x={x} ask={ask} indent />) : null}
    </View>
  );
}

function ContainerRow({
  theme,
  x,
  ask,
  indent,
}: {
  theme: PluginTheme;
  x: Container;
  ask: Ask;
  indent?: boolean;
}) {
  const action = useRpc(dockerActionRpc);
  const c = theme.colors;
  const up = x.state === "running";
  const run = (a: "start" | "stop" | "restart" | "remove") => () =>
    action({ kind: "containers", action: a, names: [x.name] });
  const menu = () =>
    ask?.({
      title: x.name,
      message: `${x.image} · ${x.status}${x.ports ? `\n${x.ports}` : ""}`,
      actions: up
        ? [
            { label: "Restart", run: run("restart") },
            { label: "Stop", run: run("stop") },
            { label: "Delete", danger: true, run: run("remove") },
          ]
        : [
            { label: "Start", run: run("start") },
            { label: "Delete", danger: true, run: run("remove") },
          ],
    });
  return (
    <Row theme={theme} onPress={ask ? menu : undefined}>
      {indent ? <View style={{ width: 22 }} /> : null}
      <View
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          backgroundColor: up ? c.statusSuccess : c.foregroundMuted,
        }}
      />
      <Text style={{ color: c.foreground, flex: 1 }} numberOfLines={1}>
        {x.service ?? x.name}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
        {up ? containerUsage(x) : [x.status, written(x)].filter(Boolean).join(" · ")}
      </Text>
      {ask ? <IconButton theme={theme} icon="Ellipsis" label={`${x.name} actions`} onPress={menu} /> : null}
    </Row>
  );
}
