import {
  getPaseoClient,
  useHosts,
  type PluginButtonContentProps,
  type PluginButtonIconProps,
  type PluginButtonRegistration,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { findChatsWorkspace } from "./chats-workspace";
import { fastestRequest, hostRows, STATUS_TONE, type HostRow, type Probe, type Tone } from "./host-rows";
import { OPEN_WORKSPACE_SCREEN } from "./screens";
import { describe, type Theme } from "./ui";

export interface HostSwitcher {
  /** Shows the switcher in the header of this host's Quick chats workspace. */
  attach(workspaceId: string): void;
  remove(): void;
}

function toneColor(theme: Theme, tone: Tone): string {
  const { colors } = theme;
  if (tone === "success") return colors.statusSuccess;
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  return colors.foregroundMuted;
}

/**
 * A host's Quick chats workspace when `findWorkspace` is set, and its latency. Paseo keeps its own
 * ping from plugins, so the latency is the fastest of a few small requests, sent once the lookup
 * is done and the list has been drawn.
 */
async function probeHost(serverId: string, findWorkspace: boolean): Promise<Probe> {
  const paseo = getPaseoClient(serverId);
  const workspaceId = findWorkspace ? await findChatsWorkspace(paseo) : null;
  const latencyMs = await fastestRequest(() => paseo.workspaces.list({ page: { limit: 1 } }));
  return { latencyMs, workspaceId };
}

/**
 * A dropdown at the top right of the Quick chats workspace, drawn like Paseo's own host picker,
 * that opens the Quick chats of another host. Each host's installation adds it to its own workspace.
 */
export function hostSwitcher(client: PluginClientContext): HostSwitcher {
  let attached: { workspaceId: string; button: PluginButtonRegistration } | null = null;
  let label: string | null = null;
  let stopped = false;

  // The host's icon with its status dot. Only what Paseo renders is told its host, so the icon also
  // passes the host's name on to the label.
  function HostIcon({ theme, host, size, color }: PluginButtonIconProps) {
    const status = useHosts().find((entry) => entry.serverId === host.id)?.status ?? "online";
    useEffect(() => {
      if (!host.label || host.label === label) return;
      label = host.label;
      attached?.button.update({ label: host.label });
    }, [host.label]);
    const dot = Math.max(6, Math.round(size * 0.45));
    return (
      <View style={{ width: size, height: size }}>
        <Icon name="Server" size={size} color={color} />
        <View
          style={{
            position: "absolute",
            left: -2,
            bottom: -2,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            borderWidth: 1.5,
            borderColor: theme.colors.surface0,
            backgroundColor: toneColor(theme, STATUS_TONE[status]),
          }}
        />
      </View>
    );
  }

  function Content(props: PluginButtonContentProps) {
    return (
      <HostList
        {...props}
        onPick={(serverId, workspaceId) => {
          props.close();
          // Popovers can't navigate; a screen can, to a workspace on any host.
          client.openScreen({ screenId: OPEN_WORKSPACE_SCREEN, params: { serverId, workspaceId } });
        }}
      />
    );
  }

  return {
    attach(workspaceId) {
      if (stopped || attached?.workspaceId === workspaceId) return;
      attached?.button.remove();
      attached = null;
      try {
        const button = client.addHeaderButton({
          id: "host",
          workspaceId,
          button: {
            title: "Switch host",
            label: label ?? "Host",
            icon: HostIcon,
            behavior: { kind: "popover", Content },
          },
        });
        attached = { workspaceId, button };
      } catch (error) {
        console.warn("[Quick Chat] could not add the host switcher", error);
      }
    },
    remove() {
      stopped = true;
      attached?.button.remove();
      attached = null;
    },
  };
}

function HostList({
  theme,
  host,
  layout,
  close,
  onPick,
}: PluginButtonContentProps & { onPick(serverId: string, workspaceId: string): void }) {
  const hosts = useHosts();
  const online = hosts.filter((entry) => entry.status === "online");
  // Probed each time the list opens, so the latency is fresh and a host that installed Quick Chat
  // since shows up.
  const probes = useQueries({
    queries: online.map((entry) => ({
      queryKey: ["quick-chat", "host-probe", entry.serverId],
      queryFn: () => probeHost(entry.serverId, entry.serverId !== host.id),
      staleTime: 0,
    })),
  });
  const rows = hostRows(hosts, host, (serverId) => {
    const probe = probes[online.findIndex((entry) => entry.serverId === serverId)];
    if (!probe || probe.isPending) return { status: "pending" };
    if (probe.isError) return { status: "error", error: describe(probe.error) };
    return { status: "done", probe: probe.data };
  });

  return (
    <View style={{ flex: 1, minHeight: 0, ...(layout.compact ? {} : { width: 320 }) }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 2 }}>
        {rows.map((row) => (
          <HostRowView
            key={row.serverId}
            theme={theme}
            row={row}
            onPress={() => (row.workspaceId ? onPick(row.serverId, row.workspaceId) : close())}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function HostRowView({ theme, row, onPress }: { theme: Theme; row: HostRow; onPress(): void }) {
  const { colors } = theme;
  const enabled = row.current || row.workspaceId !== null;
  const muted = colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.current ? `${row.label}, open now` : `Open Quick chats on ${row.label}`}
      accessibilityHint={row.detail}
      accessibilityState={{ disabled: !enabled, selected: row.current }}
      disabled={!enabled}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: 5,
        borderRadius: 8,
        backgroundColor: row.current || (enabled && (pressed || hovered)) ? colors.surface2 : "transparent",
        opacity: enabled ? 1 : 0.6,
      })}
    >
      <View style={{ height: 20, justifyContent: "center" }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: toneColor(theme, row.tone) }} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 20 }}>
          <Icon name="Server" size={16} color={muted} />
          <Text style={{ color: colors.foreground, fontSize: 14, flexShrink: 1 }} numberOfLines={1}>
            {row.label}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 18 }}>
          <View style={{ width: 16, alignItems: "center" }}>
            <Icon name={row.detailIcon} size={12} color={muted} />
          </View>
          <Text style={{ color: muted, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
            {row.detail}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 20 }}>
        {row.latency ? <Text style={{ color: muted, fontSize: 12 }}>{row.latency}</Text> : null}
        {row.current ? <Icon name="Check" size={14} color={muted} /> : null}
      </View>
    </Pressable>
  );
}
